import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createConnection } from "node:net";
import { freemem, totalmem } from "node:os";
import { HostStream, INSTANCE_RUNNER_ID, AGENTD_VERSION, type SandboxDriver, type SandboxRef } from "@veltic/sandbox";
import {
  HOST_CLOSE,
  HOST_FRAME_MAX,
  decodeHostFrame,
  runnerAdmission,
  runnerMemoryDefaults,
  serverMessage,
  type HostRequest,
  type HostWorkspace,
  type RunnerMemory,
} from "@veltic/shared";
import { WebSocket } from "ws";

type Entry = { ref: SandboxRef; workspace: HostWorkspace; image?: string };
/* A refusal the runner explains in its own words; its message is safe to return and log. */
export class RunnerRefusal extends Error {
  readonly code: "failed" | "capacity";
  constructor(message: string, code: "failed" | "capacity" = "failed") {
    super(message);
    this.code = code;
  }
}
const CAPACITY_MESSAGE = "This server doesn't have enough free memory to start another workspace";

/* Docker command failures carry their full command line, including scoped tokens: log only stderr. */
function describeFailure(error: unknown) {
  if (!(error instanceof Error)) return "unknown error";
  if (!("cmd" in error)) return error.message;
  const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
  return (stderr.trim().split("\n").at(-1) ?? "").slice(0, 300) || "Docker command failed";
}

/* The host's memory as admission sees it; tests replace it. */
export type HostMemory = () => { totalMb: number; availableMb: number };
const osMemory: HostMemory = () => ({
  totalMb: Math.floor(totalmem() / 1024 / 1024),
  availableMb: Math.floor(freemem() / 1024 / 1024),
});

export async function runnerRuntime(
  driver: SandboxDriver,
  stateFile: string,
  image = process.env.SANDBOX_IMAGE,
  env = process.env,
  hostMemory: HostMemory = osMemory,
) {
  const positive = (name: string, fallback: number) => {
    const value = Number(env[name] || fallback);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer.`);
    return value;
  };
  const limitMb = positive("SANDBOX_MEMORY_MB", 2048);
  const defaults = runnerMemoryDefaults(hostMemory().totalMb, limitMb);
  const reserveMb = positive("SANDBOX_RESERVE_MB", defaults.reserveMb);
  const headroomMb = positive("RUNNER_HEADROOM_MB", defaults.headroomMb);
  const budgetMb = positive("RUNNER_MEMORY_MB", defaults.budgetMb);
  const maxWorkspaces = positive("RUNNER_MAX_WORKSPACES", 10);
  let lastRefusal: RunnerMemory["lastRefusal"] = null;
  await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 });
  const entries = new Map<string, Entry>();
  try {
    const rows = JSON.parse(await readFile(stateFile, "utf8")) as Array<[string, Entry]>;
    for (const [id, entry] of rows) entries.set(id, entry);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const recovered of (await driver.recover?.()) ?? []) {
    if (!entries.has(recovered.workspaceId))
      entries.set(recovered.workspaceId, {
        ref: recovered.ref,
        workspace: {
          workspaceId: recovered.workspaceId,
          state: "stopped",
          path: "/workspace",
          agentdVersion: null,
          startedAt: null,
          error: null,
        },
      });
  }
  const save = async () => {
    const temp = `${stateFile}.tmp`;
    await writeFile(temp, JSON.stringify([...entries]), { mode: 0o600 });
    await rename(temp, stateFile);
  };
  let queue = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.then(
      () => {},
      () => {},
    );
    return next;
  };
  const stopAll = () =>
    serialize(async () => {
      const results = await Promise.allSettled(
        [...entries.values()].map(async (entry) => {
          if ((await driver.status(entry.ref)) === "running") await driver.stop(entry.ref);
          entry.workspace.state = "stopped";
        }),
      );
      await save();
      if (results.some((result) => result.status === "rejected"))
        throw new Error("Some runner workspaces could not be stopped.");
    });
  const checkResources = () =>
    serialize(async () => {
      if (!driver.enforceResources) return;
      let changed = false;
      for (const entry of entries.values()) {
        if (entry.workspace.state !== "running") continue;
        const notice = await driver.enforceResources(entry.ref);
        if (!notice) continue;
        entry.workspace.state = "stopped";
        entry.workspace.error = notice;
        changed = true;
        console.warn(notice);
      }
      if (changed) await save();
    });
  /* Running workspaces and what each uses now. Usage the driver cannot measure stays null and
     admission then counts that workspace at its reservation. */
  let measured: { at: number; usage: Awaited<ReturnType<NonNullable<SandboxDriver["memoryUsage"]>>> | null } | null =
    null;
  /* Admission always measures; the owner's capacity dialog polls and may reuse a reading for a few seconds. */
  const memory = async (fresh = true): Promise<RunnerMemory> => {
    if (fresh || !measured || Date.now() - measured.at > 4000)
      measured = {
        at: Date.now(),
        usage:
          (await driver.memoryUsage?.().catch((error: unknown) => {
            console.warn(`[runner] memory usage unavailable: ${describeFailure(error)}`);
            return null;
          })) ?? null,
      };
    const usage = measured.usage;
    const workspaces: RunnerMemory["workspaces"] = [];
    for (const [workspaceId, entry] of entries)
      if (entry.workspace.state === "running" && (await driver.status(entry.ref)) === "running")
        workspaces.push({ workspaceId, usedMb: usage?.workspaces.get(workspaceId) ?? null });
    const host = hostMemory();
    return {
      at: new Date().toISOString(),
      ...host,
      headroomMb,
      budgetMb,
      reserveMb,
      limitMb,
      sidecarLimitMb: 192,
      maxWorkspaces,
      servicesMb: usage?.servicesMb ?? null,
      workspaces,
      lastRefusal,
    };
  };
  const thisRuntime = {
    workspaces: () => [...entries.values()].map((entry) => entry.workspace),
    memory: () => serialize(() => memory()),
    stopAll,
    checkResources,
    request: (request: HostRequest, expiresAt?: number) =>
      serialize(async () => {
        if (expiresAt !== undefined && expiresAt <= Date.now()) throw new Error("Request expired before execution.");
        if (request.method === "runner.memory") return memory(false);
        if (!request.method.startsWith("workspace.")) throw new Error("Unsupported runner request.");
        if (!("workspaceId" in request.params)) throw new Error("Workspace is required.");
        const id = request.params.workspaceId;
        let entry = entries.get(id);
        if (request.method === "workspace.start") {
          if (!request.params.sandbox) throw new Error("Instance workspace scope is required.");
          if (request.params.agentd.version !== AGENTD_VERSION)
            throw new RunnerRefusal("Runner and server versions differ. Update the runner and sandbox images together.");
          const scope = { ...request.params.sandbox, workspaceId: id };
          const alreadyRunning =
            entry && entry.workspace.state === "running" && (await driver.status(entry.ref)) === "running";
          if (!alreadyRunning) {
            const now = await memory();
            const admission = runnerAdmission(now);
            if (!admission.admit) {
              lastRefusal = {
                at: now.at,
                reason: admission.reason!,
                running: admission.running,
                needMb: admission.needMb,
                shortMb: admission.shortMb,
                availableMb: now.availableMb,
              };
              console.warn(
                `[runner] capacity (${admission.reason}): ${admission.running} of ${maxWorkspaces} running, ${admission.committedMb} MB committed; a workspace counts ${admission.needMb} MB (hard limit ${limitMb} MB) against ${Math.min(admission.roomMb, budgetMb)} MB (room ${admission.roomMb} MB: ${now.availableMb} MB available, ${headroomMb} MB headroom; budget ${budgetMb} MB). Short by ${admission.shortMb} MB.`,
              );
              throw new RunnerRefusal(
                admission.reason === "count"
                  ? `This server already runs its maximum of ${maxWorkspaces} workspaces`
                  : CAPACITY_MESSAGE,
                "capacity",
              );
            }
          }
          const rebuild =
            entry &&
            ((await driver.status(entry.ref)) === "missing" ||
              entry.workspace.agentdVersion !== AGENTD_VERSION ||
              (image !== undefined && entry.image !== image));
          if (rebuild) await driver.destroy(entry!.ref, { retainVolume: true });
          const ref =
            entry && !rebuild ? await driver.start(entry.ref) : await driver.create(scope, request.params.token);
          entry = {
            ref,
            image,
            workspace: {
              workspaceId: id,
              state: "running",
              path: "/workspace",
              agentdVersion: AGENTD_VERSION,
              startedAt: new Date().toISOString(),
              error: null,
              connectionHeaders: ref.headers,
            },
          };
          entries.set(id, entry);
          await save();
          return entry.workspace;
        }
        if (!entry) {
          if (request.method === "workspace.status") return null;
          if (request.method === "workspace.destroy") return { ok: true };
          throw new Error("Unknown workspace.");
        }
        if (request.method === "workspace.destroy") {
          await driver.destroy(entry.ref);
          entries.delete(id);
          await save();
          return { ok: true };
        }
        if (request.method === "workspace.stop") await driver.stop(entry.ref);
        const state = await driver.status(entry.ref);
        entry.workspace.state = state === "running" ? "running" : "stopped";
        await save();
        return state === "missing" ? null : entry.workspace;
      }),
    connect: (ws: WebSocket) => {
      const streams = new Map<number, HostStream>();
      const closedStreams = new Set<number>();
      let sending = false;
      const send = (message: object) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
      };
      const pump = () => {
        if (sending || ws.readyState !== WebSocket.OPEN) return;
        for (const [id, stream] of streams) {
          sending = true;
          if (
            stream.sendFrame(ws, () => {
              sending = false;
              pump();
            })
          ) {
            streams.delete(id);
            streams.set(id, stream);
            return;
          }
          sending = false;
        }
      };
      let welcomed = false;
      const heartbeat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, 25_000);
      ws.on("message", (raw, binary) => {
        void (async () => {
          const bytes = Buffer.isBuffer(raw) ? raw : raw instanceof ArrayBuffer ? Buffer.from(raw) : Buffer.concat(raw);
          if (binary) {
            if (!welcomed || bytes.length < 4 || bytes.length > HOST_FRAME_MAX + 4)
              throw new Error("Invalid runner frame.");
            const frame = decodeHostFrame(bytes);
            const stream = streams.get(frame.stream);
            if (!stream && closedStreams.has(frame.stream)) return;
            if (!stream) throw new Error("Unknown workspace stream.");
            stream.receive(Buffer.from(frame.payload));
            return;
          }
          const message = serverMessage.parse(JSON.parse(bytes.toString()));
          if (message.type === "welcome") {
            welcomed = true;
            console.warn(`Instance runner connected (${driver.isolation ?? "container"}).`);
            return;
          }
          if (!welcomed) throw new Error("Runner welcome required.");
          if (message.type === "request") {
            if (Date.parse(message.expiresAt) <= Date.now()) {
              send({
                type: "response",
                id: message.id,
                ok: false,
                error: { code: "expired", message: "Request expired." },
              });
              return;
            }
            try {
              const result = await thisRuntime.request(message.request, Date.parse(message.expiresAt));
              send({ type: "response", id: message.id, ok: true, result });
            } catch (error) {
              console.warn(`[runner] ${message.request.method} failed: ${describeFailure(error)}`);
              send({
                type: "response",
                id: message.id,
                ok: false,
                error: {
                  code: error instanceof RunnerRefusal ? error.code : "failed",
                  message:
                    error instanceof RunnerRefusal
                      ? error.message
                      : "Runner operation failed. Check runner logs and resource limits.",
                },
              });
            }
            return;
          }
          if (message.type === "open") {
            const entry = entries.get(message.workspaceId);
            if (!entry || entry.workspace.state !== "running" || streams.size >= 128 || streams.has(message.stream)) {
              send({ type: "refused", stream: message.stream, reason: "Workspace is unavailable." });
              return;
            }
            const url = new URL(entry.ref.url);
            const stream = new HostStream(message.stream, send, pump, () => {
              streams.delete(message.stream);
              closedStreams.add(message.stream);
              if (closedStreams.size > 1024) closedStreams.delete(closedStreams.values().next().value!);
            });
            streams.set(message.stream, stream);
            const socket = createConnection({ host: url.hostname, port: Number(url.port || 80) });
            socket.setTimeout(10_000, () => socket.destroy(new Error("Workspace connection timed out.")));
            socket.once("connect", () => {
              socket.setTimeout(0);
              send({ type: "opened", stream: message.stream });
              stream.accept();
              socket.pipe(stream).pipe(socket);
            });
            socket.on("error", () => stream.destroy());
            stream.on("close", () => socket.destroy());
            return;
          }
          const stream = streams.get(message.stream);
          if (message.type === "credit") stream?.addCredit(message.bytes);
          else stream?.remoteEnd();
        })().catch(() => ws.close(1008, "Invalid runner message."));
      });
      ws.on("close", () => {
        clearInterval(heartbeat);
        for (const stream of streams.values()) stream.destroy();
        void stopAll().catch(() => console.error("Runner could not stop every workspace after disconnect."));
      });
      ws.on("error", () => ws.terminate());
      return { send, identity: INSTANCE_RUNNER_ID, revokedCode: HOST_CLOSE.unauthorized };
    },
  };
  return thisRuntime;
}
