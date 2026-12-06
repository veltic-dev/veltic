import { schema, type Db } from "@veltic/db";
import { hostEnrollInput, type HostEnrollResult } from "@veltic/shared";
import { and, eq, gt, isNull } from "drizzle-orm";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage } from "node:http";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { HostHub } from "./hub.ts";

export const hostHash = (value: string) => createHash("sha256").update(value).digest("hex");
const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

export async function enrollHost(db: Db, value: unknown): Promise<HostEnrollResult | null> {
  const input = hostEnrollInput.parse(value);
  const codeHash = hostHash(input.code);
  const token = `vh_${randomBytes(32).toString("base64url")}`;
  return db.transaction(async (tx) => {
    const { hostPairings, hosts, user, accounts } = schema;
    const [pairing] = await tx
      .update(hostPairings)
      .set({ usedAt: new Date() })
      .where(
        and(eq(hostPairings.codeHash, codeHash), isNull(hostPairings.usedAt), gt(hostPairings.expiresAt, new Date())),
      )
      .returning();
    if (!pairing || !sameHash(pairing.codeHash, codeHash)) return null;
    const [host] = await tx
      .insert(hosts)
      .values({
        accountId: pairing.accountId,
        ownerUserId: pairing.ownerUserId,
        name: input.name,
        os: input.os,
        arch: input.arch,
        osVersion: input.osVersion,
        version: input.version,
        tokenHash: hostHash(token),
      })
      .returning();
    await tx.update(hostPairings).set({ hostId: host!.id }).where(eq(hostPairings.id, pairing.id));
    const [owner] = await tx.select({ name: user.name }).from(user).where(eq(user.id, pairing.ownerUserId));
    const [account] = await tx.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, pairing.accountId));
    return { hostId: host!.id, token, owner: owner!, account: account! };
  });
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += (chunk as Buffer).length;
    if (bytes > 16_384) throw new Error("Enrollment body too large.");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

/* A bounded per-IP budget shared by the main origin and the optional LAN listener. */
function budgetAddress(ip: string) {
  const address = ip.split("%")[0]!;
  if (isIP(address) !== 6) return address;
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [left = "", right] = canonical.split("::");
  const start = left ? left.split(":") : [];
  const end = right ? right.split(":") : [];
  const groups =
    right === undefined ? start : [...start, ...Array<string>(8 - start.length - end.length).fill("0"), ...end];
  if (groups.slice(0, 5).every((group) => parseInt(group, 16) === 0) && parseInt(groups[5]!, 16) === 65535) {
    const tail = groups.slice(6).flatMap((group) => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255]);
    return tail.join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.padStart(4, "0"))
    .join(":")}::/64`;
}
export function hostAttemptBudget(limit: number) {
  const attempts = new Map<string, { at: number; count: number }>();
  return (ip: string) => {
    ip = budgetAddress(ip);
    const now = Date.now();
    for (const [address, attempt] of attempts) if (now - attempt.at >= 60_000) attempts.delete(address);
    let attempt = attempts.get(ip);
    if (!attempt) {
      if (attempts.size >= 4096) attempts.delete(attempts.keys().next().value!);
      attempt = { at: now, count: 0 };
      attempts.set(ip, attempt);
    }
    attempts.delete(ip);
    attempts.set(ip, attempt);
    return ++attempt.count <= limit;
  };
}

const rejectUpgrade = (socket: Duplex, status: number, reason: string) => {
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n${status === 429 ? "Retry-After: 60\r\n" : ""}\r\n`,
  );
};

/* Both listeners use this exact authentication and connection path. Cookies and query
   parameters are never device credentials, and native devices send no Origin header. */
export function createHostTransport(db: Db, hub: HostHub) {
  const pairAttempt = hostAttemptBudget(20);
  const connectAttempt = hostAttemptBudget(60);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const pending = new Set<Duplex>();
  let closed = false;
  return {
    pairAttempt,
    upgrade: async (req: IncomingMessage, socket: Duplex, head: Buffer, ip: string) => {
      socket.on("error", () => socket.destroy());
      if (closed) return rejectUpgrade(socket, 503, "Service Unavailable");
      if (!connectAttempt(ip)) return rejectUpgrade(socket, 429, "Too Many Requests");
      if (req.headers.origin !== undefined) return rejectUpgrade(socket, 403, "Forbidden");
      const runnerToken = /^Bearer (vr_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
      if (runnerToken) {
        pending.add(socket);
        const deadline = setTimeout(() => socket.destroy(), 10_000);
        try {
          if (!(await hub.runnerEnrollment?.authenticate(runnerToken)))
            return rejectUpgrade(socket, 401, "Unauthorized");
          if (closed || socket.destroyed) return;
          sockets.handleUpgrade(req, socket, head, (ws) => hub.attachRunner(ws, runnerToken));
        } catch {
          if (!socket.destroyed) rejectUpgrade(socket, 503, "Service Unavailable");
        } finally {
          clearTimeout(deadline);
          pending.delete(socket);
        }
        return;
      }
      const token = /^Bearer (vh_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
      if (!token) return rejectUpgrade(socket, 401, "Unauthorized");
      pending.add(socket);
      const deadline = setTimeout(() => socket.destroy(), 10_000);
      try {
        const hash = hostHash(token);
        const { hosts, user, accounts, accountMembers } = schema;
        const [identity] = await db
          .select({ row: hosts, owner: { name: user.name }, account: { name: accounts.name } })
          .from(hosts)
          .innerJoin(user, eq(user.id, hosts.ownerUserId))
          .innerJoin(accounts, eq(accounts.id, hosts.accountId))
          .innerJoin(
            accountMembers,
            and(eq(accountMembers.accountId, hosts.accountId), eq(accountMembers.userId, hosts.ownerUserId)),
          )
          .where(and(eq(hosts.tokenHash, hash), isNull(hosts.revokedAt)));
        if (socket.destroyed || closed) return;
        if (!identity?.row.tokenHash || !sameHash(identity.row.tokenHash, hash))
          return rejectUpgrade(socket, 401, "Unauthorized");
        sockets.handleUpgrade(req, socket, head, (ws) => hub.attach(identity.row, ws, identity));
      } catch {
        if (!socket.destroyed) rejectUpgrade(socket, 503, "Service Unavailable");
      } finally {
        clearTimeout(deadline);
        pending.delete(socket);
      }
    },
    close: async () => {
      closed = true;
      for (const socket of pending) socket.destroy();
      for (const ws of sockets.clients) ws.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
    },
  };
}
export type HostTransport = ReturnType<typeof createHostTransport>;

/* Only device enrollment and the device socket are reachable on this listener. */
export function createHostListener(db: Db, hub: HostHub, shared?: HostTransport) {
  const transport = shared ?? createHostTransport(db, hub);
  const server = http.createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    const send = (status: number, value: object) => {
      res.writeHead(status);
      res.end(JSON.stringify(value));
    };
    if (req.url !== "/host/v1/enroll" || req.method !== "POST") return send(404, { error: "Not found." });
    if (!transport.pairAttempt(req.socket.remoteAddress ?? "unknown")) {
      res.setHeader("retry-after", "60");
      return send(429, { error: "Too many pairing attempts. Try again in a minute." });
    }
    if (req.headers.origin !== undefined) return send(403, { error: "Use the Veltic Host app to pair a device." });
    try {
      const result = await enrollHost(db, await body(req));
      return result
        ? send(200, result)
        : send(401, { error: "This pairing code expired or was already used. Generate a new one in Veltic." });
    } catch {
      return send(400, { error: "Invalid enrollment request." });
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/host/v1/connect" && req.url !== "/hosts/connect") {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    void transport.upgrade(req, socket, head, req.socket.remoteAddress ?? "unknown");
  });
  return {
    server,
    listen: (address = "127.0.0.1:8790") =>
      new Promise<void>((resolve, reject) => {
        const colon = address.lastIndexOf(":");
        if (colon < 0) return reject(new Error("HOST_LISTEN must be host:port."));
        const host = address.slice(0, colon).replace(/^\[|\]$/g, "");
        const port = Number(address.slice(colon + 1));
        if (!host || !Number.isInteger(port) || port < 0 || port > 65535)
          return reject(new Error("Invalid HOST_LISTEN."));
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          resolve();
        });
      }),
    close: async () => {
      if (!shared) await transport.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
