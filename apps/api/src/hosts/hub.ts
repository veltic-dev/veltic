import { projectAccessCondition, schema, type Db } from "@veltic/db";
import {
  HOST_CLOSE,
  HOST_FRAME_MAX,
  hostMessage,
  hostResults,
  decodeHostFrame,
  type HostCapabilities,
  type HostReadings,
  type HostRequest,
  type HostWorkspace,
} from "@veltic/shared";
import { and, eq, isNull, sql, type SQLWrapper } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { WebSocket, type RawData } from "ws";
import { HostStream } from "./stream.ts";
import { INSTANCE_RUNNER_ID, SandboxCapacityError, type SandboxScope } from "@veltic/sandbox";
import type { RunnerEnrollment } from "../runner/enrollment.ts";

/* cleanup area: placed on this device by the one compute-target reference (legacy hostId
   counts until the backfill has rewritten it). */
const placedOnHost = (body: SQLWrapper, hostId: string) =>
  sql`(${body}->'computeTarget'->>'id' = ${hostId} and ${body}->'computeTarget'->>'kind' = 'host' or ${body}->>'hostId' = ${hostId})`;
export const HOST_MIN_VERSION = "0.1.0";
type HostRow = typeof schema.hosts.$inferSelect;
type Result<M extends HostRequest["method"]> = z.infer<(typeof hostResults)[M]>;
interface Pending {
  method: HostRequest["method"];
  workspaceId?: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
interface Connection {
  kind: "host" | "runner";
  credential?: string;
  row: HostRow;
  ws: WebSocket;
  hello: boolean;
  seen: number;
  dirty: boolean;
  flushed: number;
  flushing: boolean;
  sending: boolean;
  lastStream: number;
  pinged: number;
  deleting: boolean;
  nextDelete: number;
  capabilities: HostCapabilities | null;
  readings: HostReadings | null;
  workspaces: Map<string, HostWorkspace>;
  pending: Map<string, Pending>;
  streams: Map<number, HostStream>;
  closedStreams: Set<number>;
  streamWorkspaces: Map<number, string>;
  checkedStreams: number;
}

export class HostUnavailable extends Error {}
export class HostHub {
  readonly db: Db;
  readonly connection: { enabled: boolean; serverAddress: string };
  private readonly log: (error: unknown) => void;
  private readonly connections = new Map<string, Connection>();
  private lastRunnerStatus?: {
    lastSeenAt: string;
    isolation: HostCapabilities["isolation"] | null;
    sandboxImageDigest: string | null;
    workspaceCount: number;
  };
  private readonly timer: ReturnType<typeof setInterval>;
  private checking = false;
  runnerEnrollment?: RunnerEnrollment;
  private readonly reviewScopes = new Map<string, SandboxScope>();
  constructor(
    db: Db,
    log: (error: unknown) => void = () => undefined,
    connection = { enabled: true, serverAddress: "127.0.0.1:8790" },
  ) {
    this.db = db;
    this.connection = connection;
    this.log = log;
    this.timer = setInterval(() => void this.maintain(), 500);
  }
  online(hostId: string) {
    const c = this.connections.get(hostId);
    return Boolean(c?.hello && c.ws.readyState === WebSocket.OPEN && Date.now() - c.seen < 45_000);
  }
  state(hostId: string) {
    const c = this.connections.get(hostId);
    return c && this.online(hostId)
      ? { kind: c.kind, paused: c.row.paused, capabilities: c.capabilities, readings: c.readings }
      : null;
  }
  runnerStatus() {
    const c = this.connections.get(INSTANCE_RUNNER_ID);
    if (c?.hello) this.rememberRunner(c);
    return this.lastRunnerStatus;
  }
  private rememberRunner(c: Connection) {
    if (c.kind !== "runner" || !c.hello) return;
    this.lastRunnerStatus = {
      lastSeenAt: new Date(c.seen).toISOString(),
      isolation: c.capabilities?.isolation ?? null,
      sandboxImageDigest: c.capabilities?.sandboxImageDigest ?? null,
      workspaceCount: c.workspaces.size,
    };
  }
  workspace(hostId: string, workspaceId: string) {
    return this.connections.get(hostId)?.workspaces.get(workspaceId);
  }

  attach(
    row: HostRow,
    ws: WebSocket,
    names: { owner: { name: string }; account: { name: string } },
    kind: "host" | "runner" = "host",
    credential?: string,
  ) {
    this.revoke(row.id, HOST_CLOSE.replaced);
    const c: Connection = {
      kind,
      credential,
      row,
      ws,
      hello: false,
      seen: Date.now(),
      dirty: true,
      flushed: 0,
      flushing: false,
      sending: false,
      lastStream: 0,
      pinged: Date.now(),
      deleting: false,
      nextDelete: 0,
      capabilities: row.capabilities,
      readings: row.readings,
      workspaces: new Map(),
      pending: new Map(),
      streams: new Map(),
      closedStreams: new Set(),
      streamWorkspaces: new Map(),
      checkedStreams: 0,
    };
    this.connections.set(row.id, c);
    ws.on("message", (data, binary) => {
      try {
        this.receive(c, data, binary, names);
      } catch {
        ws.close(1008, "Invalid host message.");
        this.disconnect(c);
      }
    });
    ws.on("pong", () => {
      c.seen = Date.now();
      c.dirty = true;
    });
    ws.on("ping", () => {
      c.seen = Date.now();
      c.dirty = true;
    });
    ws.on("close", () => this.disconnect(c));
    ws.on("error", () => this.disconnect(c));
  }
  private send(c: Connection, value: object) {
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(value));
  }
  private receive(
    c: Connection,
    raw: RawData,
    binary: boolean,
    names: { owner: { name: string }; account: { name: string } },
  ) {
    if (this.connections.get(c.row.id) !== c) return;
    c.seen = Date.now();
    c.dirty = true;
    const data = Buffer.isBuffer(raw) ? raw : raw instanceof ArrayBuffer ? Buffer.from(raw) : Buffer.concat(raw);
    if (binary) {
      if (!c.hello || data.length < 4 || data.length > HOST_FRAME_MAX + 4) throw new Error("Invalid frame.");
      const frame = decodeHostFrame(data);
      const stream = c.streams.get(frame.stream);
      if (!stream && c.closedStreams.has(frame.stream)) return;
      if (!stream) throw new Error("Unknown stream.");
      stream.receive(Buffer.from(frame.payload.buffer, frame.payload.byteOffset, frame.payload.length));
      return;
    }
    const m = hostMessage.parse(JSON.parse(data.toString("utf8")));
    if (!c.hello && m.type !== "hello") throw new Error("Hello required.");
    switch (m.type) {
      case "hello": {
        if (c.hello || m.hostId !== c.row.id) throw new Error("Invalid hello.");
        if (c.kind === "runner" && !["container", "gvisor"].includes(m.capabilities.isolation))
          throw new Error("The instance runner must provide container isolation.");
        const version = m.version
          .match(/^(\d+)\.(\d+)\.(\d+)$/)
          ?.slice(1)
          .map(Number);
        if (!version || (version[0] === 0 && version[1] === 0)) {
          this.revoke(c.row.id, HOST_CLOSE.tooOld);
          return;
        }
        c.hello = true;
        c.row = { ...c.row, os: m.os, arch: m.arch, osVersion: m.osVersion, version: m.version, paused: m.paused };
        c.capabilities = m.capabilities;
        c.workspaces = new Map(m.workspaces.map((w) => [w.workspaceId, w]));
        this.send(c, {
          type: "welcome",
          hostId: c.row.id,
          ...names,
          serverTime: new Date().toISOString(),
          minVersion: HOST_MIN_VERSION,
        });
        if (c.kind === "host") void this.retryDeletes(c);
        break;
      }
      case "readings":
        c.readings = m.readings;
        break;
      case "capabilities":
        c.capabilities = m.capabilities;
        break;
      case "state":
        c.row.paused = m.paused;
        break;
      case "workspace":
        c.workspaces.set(m.workspace.workspaceId, m.workspace);
        break;
      case "response": {
        const p = c.pending.get(m.id);
        if (!p) return;
        if (m.ok ? m.error !== undefined || m.result === undefined : !m.error || m.result !== undefined)
          throw new Error("Invalid response.");
        const result = m.ok ? hostResults[p.method].parse(m.result) : null;
        if (m.ok && (p.method === "host.pause" || p.method === "host.resume"))
          c.row.paused = (result as { paused: boolean }).paused;
        if (m.ok && p.method === "capabilities.refresh") c.capabilities = result as HostCapabilities;
        if (m.ok && p.method === "workspace.destroy" && p.workspaceId) c.workspaces.delete(p.workspaceId);
        if (m.ok && result && p.method.startsWith("workspace.") && p.method !== "workspace.destroy") {
          const workspace = result as HostWorkspace;
          c.workspaces.set(workspace.workspaceId, workspace);
        }
        c.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(result);
        else
          p.reject(
            m.error?.code === "paused"
              ? new HostUnavailable(m.error.message)
              : m.error?.code === "capacity"
                ? new SandboxCapacityError(m.error.message)
                : new Error(`${m.error!.code}: ${m.error!.message}`),
          );
        break;
      }
      case "opened": {
        const s = c.streams.get(m.stream);
        if (!s && c.closedStreams.has(m.stream)) break;
        if (!s) throw new Error("Unknown stream.");
        s.accept();
        break;
      }
      case "refused":
        c.streams.get(m.stream)?.destroy(new Error(m.reason));
        break;
      case "credit":
        c.streams.get(m.stream)?.addCredit(m.bytes);
        break;
      case "close":
        c.streams.get(m.stream)?.remoteEnd();
        break;
    }
  }
  request<R extends HostRequest>(hostId: string, request: R, timeoutMs = 30_000): Promise<Result<R["method"]>> {
    const c = this.connections.get(hostId);
    if (!c || !this.online(hostId))
      return Promise.reject(new HostUnavailable("The device is offline. Open Veltic Host on it to continue."));
    if (c.pending.size >= 256) return Promise.reject(new Error("Too many device requests."));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        c.pending.delete(id);
        reject(new Error("The device request timed out."));
      }, timeoutMs);
      c.pending.set(id, {
        method: request.method,
        workspaceId: "workspaceId" in request.params ? request.params.workspaceId : undefined,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      this.send(c, { type: "request", id, expiresAt: new Date(Date.now() + timeoutMs).toISOString(), request });
    });
  }
  async openStream(hostId: string, workspaceId: string) {
    await this.authorizeWorkspace(hostId, workspaceId);
    const c = this.connections.get(hostId);
    if (!c || !this.online(hostId) || c.row.paused)
      throw new HostUnavailable("The device is offline or hosting is paused.");
    if (c.streams.size >= 128) throw new Error("Too many workspace streams.");
    do {
      c.lastStream = (c.lastStream % 0xffffffff) + 1;
    } while (c.streams.has(c.lastStream));
    const id = c.lastStream;
    const stream = new HostStream(
      id,
      (m) => this.send(c, m),
      () => this.pump(c),
      () => {
        c.streams.delete(id);
        c.streamWorkspaces.delete(id);
        c.closedStreams.add(id);
        if (c.closedStreams.size > 1024) c.closedStreams.delete(c.closedStreams.values().next().value!);
      },
    );
    c.streams.set(id, stream);
    c.streamWorkspaces.set(id, workspaceId);
    this.send(c, { type: "open", stream: id, workspaceId });
    return stream;
  }
  private pump(c: Connection) {
    if (c.sending || c.ws.readyState !== WebSocket.OPEN) return;
    for (const [id, stream] of c.streams) {
      c.sending = true;
      if (
        stream.sendFrame(c.ws, () => {
          c.sending = false;
          this.pump(c);
        })
      ) {
        c.streams.delete(id);
        c.streams.set(id, stream);
        return;
      }
      c.sending = false;
    }
  }
  async authorizeWorkspace(hostId: string, workspaceId: string) {
    if (hostId === INSTANCE_RUNNER_ID) {
      const c = this.connections.get(hostId);
      if (!c?.credential || !(await this.runnerEnrollment?.authenticate(c.credential)))
        throw new HostUnavailable("The instance runner is revoked or disconnected.");
      await this.scopeFor(workspaceId);
      return;
    }
    const { hosts, agentWorkspaces } = schema;
    const [bound] = await this.db
      .select({ id: hosts.id })
      .from(hosts)
      .innerJoin(
        agentWorkspaces,
        and(
          eq(agentWorkspaces.accountId, hosts.accountId),
          eq(agentWorkspaces.ownerUserId, hosts.ownerUserId),
          eq(agentWorkspaces.id, workspaceId),
          placedOnHost(agentWorkspaces.body, hostId),
        ),
      )
      .where(
        and(
          eq(hosts.id, hostId),
          isNull(hosts.revokedAt),
          projectAccessCondition({ accountId: hosts.accountId, userId: hosts.ownerUserId }, agentWorkspaces.projectId),
        ),
      );
    if (!bound) throw new Error("This workspace is not placed on this device.");
  }
  async grantReview(scope: SandboxScope) {
    if (
      scope.purpose !== "review" ||
      !scope.projectId ||
      !scope.expiresAt ||
      scope.expiresAt <= Date.now() ||
      scope.expiresAt > Date.now() + 86_400_000
    )
      throw new Error("Review capacity requires an expiring project-scoped grant.");
    const { projects } = schema;
    const [project] = await this.db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.id, scope.projectId),
          eq(projects.accountId, scope.accountId),
          projectAccessCondition({ accountId: scope.accountId, userId: scope.ownerUserId }, projects.id),
          sql`not (${projects.settings} ? 'deletion')`,
        ),
      );
    if (!project) throw new Error("The review project is unavailable.");
    for (const [id, grant] of this.reviewScopes) if ((grant.expiresAt ?? 0) <= Date.now()) this.reviewScopes.delete(id);
    if (this.reviewScopes.size >= 256) throw new Error("Too many review sandboxes.");
    this.reviewScopes.set(scope.workspaceId, scope);
  }
  async authorizeDestroy(workspaceId: string) {
    if (this.reviewScopes.has(workspaceId)) return;
    const externalId = `${INSTANCE_RUNNER_ID}/${workspaceId}`;
    for (const table of [schema.sandboxes, schema.reviewSandboxes]) {
      const [row] = await this.db
        .select({ id: table.workspaceId })
        .from(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.driver, "runner"), eq(table.externalId, externalId)));
      if (row) return;
    }
    await this.authorizeWorkspace(INSTANCE_RUNNER_ID, workspaceId);
  }
  async scopeFor(workspaceId: string): Promise<SandboxScope> {
    const review = this.reviewScopes.get(workspaceId);
    if (review && (review.expiresAt ?? 0) > Date.now()) {
      const { projects } = schema;
      const [project] = await this.db
        .select({ id: projects.id })
        .from(projects)
        .where(
          and(
            eq(projects.id, review.projectId!),
            eq(projects.accountId, review.accountId),
            projectAccessCondition({ accountId: review.accountId, userId: review.ownerUserId }, projects.id),
            sql`not (${projects.settings} ? 'deletion')`,
          ),
        );
      if (project) return review;
    }
    const { agentWorkspaces, accountMembers } = schema;
    const [row] = await this.db
      .select({
        workspaceId: agentWorkspaces.id,
        accountId: agentWorkspaces.accountId,
        ownerUserId: agentWorkspaces.ownerUserId,
      })
      .from(agentWorkspaces)
      .innerJoin(
        accountMembers,
        and(
          eq(accountMembers.accountId, agentWorkspaces.accountId),
          eq(accountMembers.userId, agentWorkspaces.ownerUserId),
        ),
      )
      .where(
        and(
          eq(agentWorkspaces.id, workspaceId),
          sql`${agentWorkspaces.body}->'computeTarget'->>'kind' = 'managed'`,
          projectAccessCondition(
            { accountId: agentWorkspaces.accountId, userId: agentWorkspaces.ownerUserId },
            agentWorkspaces.projectId,
          ),
        ),
      );
    if (!row) throw new Error("This workspace is not placed on instance capacity.");
    return row;
  }
  attachRunner(ws: WebSocket, credential: string) {
    this.attach(
      {
        id: INSTANCE_RUNNER_ID,
        accountId: "",
        ownerUserId: "",
        name: "Instance runner",
        os: "linux",
        arch: "x64",
        osVersion: "",
        version: "0.1.0",
        tokenHash: null,
        capabilities: null,
        readings: null,
        paused: false,
        lastSeenAt: null,
        createdAt: new Date(),
        revokedAt: null,
        revision: 0,
      },
      ws,
      { owner: { name: "Instance" }, account: { name: "Instance capacity" } },
      "runner",
      credential,
    );
  }
  async labelFor(workspaceId: string) {
    const { agentWorkspaces, projects } = schema;
    const [row] = await this.db
      .select({ name: agentWorkspaces.name, project: projects.name })
      .from(agentWorkspaces)
      .innerJoin(projects, eq(projects.id, agentWorkspaces.projectId))
      .where(eq(agentWorkspaces.id, workspaceId));
    return row;
  }
  private disconnect(c: Connection) {
    this.rememberRunner(c);
    if (this.connections.get(c.row.id) === c) this.connections.delete(c.row.id);
    for (const p of c.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new HostUnavailable("The device disconnected."));
    }
    c.pending.clear();
    for (const stream of c.streams.values()) stream.destroy(new HostUnavailable("The device disconnected."));
    c.streams.clear();
  }
  revoke(hostId: string, code: number = HOST_CLOSE.unauthorized) {
    const c = this.connections.get(hostId);
    if (!c) return;
    c.ws.close(code);
    this.disconnect(c);
    const timer = setTimeout(() => c.ws.terminate(), 500);
    timer.unref();
  }
  async revokeUnauthorizedRunner() {
    const c = this.connections.get(INSTANCE_RUNNER_ID);
    if (
      c &&
      (!c.credential || !(await this.runnerEnrollment?.authenticate(c.credential))) &&
      this.connections.get(INSTANCE_RUNNER_ID) === c
    )
      this.revoke(INSTANCE_RUNNER_ID);
  }
  private async maintain() {
    if (this.checking || !this.connections.size) return;
    this.checking = true;
    try {
      const deviceIds = [...this.connections.values()].filter((c) => c.kind === "host").map((c) => c.row.id);
      const rows = deviceIds.length
        ? await this.db
            .select()
            .from(schema.hosts)
            .where(
              sql`${schema.hosts.id} in (${sql.join(
                deviceIds.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})`,
            )
        : [];
      for (const c of this.connections.values()) {
        const row = rows.find((r) => r.id === c.row.id);
        if (
          c.kind === "runner"
            ? !c.credential || !(await this.runnerEnrollment?.authenticate(c.credential))
            : !row || row.revokedAt || !row.tokenHash
        ) {
          this.revoke(c.row.id);
          continue;
        }
        if (Date.now() - c.seen >= 45_000 || (!c.hello && Date.now() - c.seen > 10_000)) {
          c.ws.terminate();
          this.disconnect(c);
          continue;
        }
        if (c.kind === "runner" && Date.now() - c.checkedStreams >= 5_000) {
          c.checkedStreams = Date.now();
          for (const [id, workspaceId] of c.streamWorkspaces) {
            try {
              await this.authorizeWorkspace(c.row.id, workspaceId);
            } catch {
              c.streams.get(id)?.destroy(new Error("Workspace placement was revoked."));
            }
          }
        }
        if (Date.now() - c.pinged >= 25_000) {
          c.ws.ping();
          c.pinged = Date.now();
        }
        if (c.kind === "host" && c.hello && c.dirty && !c.flushing && Date.now() - c.flushed >= 5_000) {
          c.flushing = true;
          c.dirty = false;
          void this.db
            .update(schema.hosts)
            .set({
              paused: c.row.paused,
              version: c.row.version,
              os: c.row.os,
              arch: c.row.arch,
              osVersion: c.row.osVersion,
              capabilities: c.capabilities,
              readings: c.readings,
              lastSeenAt: new Date(c.seen),
              revision: sql`${schema.hosts.revision} + case when ${schema.hosts.paused} is distinct from ${c.row.paused} then 1 else 0 end`,
            })
            .where(and(eq(schema.hosts.id, c.row.id), isNull(schema.hosts.revokedAt)))
            .then(() => {
              c.flushed = Date.now();
            }, this.log)
            .finally(() => {
              c.flushing = false;
            });
        }
        if (c.kind === "host" && c.hello) void this.retryDeletes(c);
      }
    } catch (error) {
      this.log(error);
    } finally {
      this.checking = false;
    }
  }
  async queueDestroy(hostId: string, workspaceId: string) {
    const [host] = await this.db.select().from(schema.hosts).where(eq(schema.hosts.id, hostId));
    if (!host || host.revokedAt) return;
    const [workspace] = await this.db
      .select()
      .from(schema.agentWorkspaces)
      .where(
        and(
          eq(schema.agentWorkspaces.id, workspaceId),
          eq(schema.agentWorkspaces.accountId, host.accountId),
          eq(schema.agentWorkspaces.ownerUserId, host.ownerUserId),
          placedOnHost(schema.agentWorkspaces.body, hostId),
        ),
      );
    const [box] = await this.db
      .select()
      .from(schema.sandboxes)
      .where(
        and(
          eq(schema.sandboxes.workspaceId, workspaceId),
          eq(schema.sandboxes.accountId, host.accountId),
          eq(schema.sandboxes.ownerUserId, host.ownerUserId),
          eq(schema.sandboxes.driver, "host"),
          eq(schema.sandboxes.externalId, `${hostId}/${workspaceId}`),
        ),
      );
    if (!workspace && !box) throw new Error("This workspace is not placed on this device.");
    await this.db
      .insert(schema.hostDeletes)
      .values({ accountId: host.accountId, ownerUserId: host.ownerUserId, hostId, workspaceId })
      .onConflictDoNothing();
    const c = this.connections.get(hostId);
    if (c?.hello) {
      c.nextDelete = 0;
      void this.retryDeletes(c);
    }
  }
  private async retryDeletes(c: Connection) {
    if (c.deleting || Date.now() < c.nextDelete) return;
    c.deleting = true;
    c.nextDelete = Date.now() + 5_000;
    try {
      const rows = await this.db.select().from(schema.hostDeletes).where(eq(schema.hostDeletes.hostId, c.row.id));
      for (const row of rows) {
        if (!this.online(c.row.id)) break;
        await this.request(c.row.id, { method: "workspace.destroy", params: { workspaceId: row.workspaceId } });
        await this.db.delete(schema.hostDeletes).where(eq(schema.hostDeletes.id, row.id));
      }
    } catch (error) {
      this.log(error);
    } finally {
      c.deleting = false;
    }
  }
  close() {
    clearInterval(this.timer);
    for (const c of this.connections.values()) {
      c.ws.terminate();
      this.disconnect(c);
    }
  }
}

let active: HostHub | undefined;
export function setHostHub(hub: HostHub) {
  active = hub;
  return () => {
    if (active === hub) active = undefined;
  };
}
export const getHostHub = () => active;
