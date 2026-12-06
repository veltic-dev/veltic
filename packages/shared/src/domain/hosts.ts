import { z } from "zod";
import { runnerMemory } from "./capacity.ts";
import { id, timestamp } from "./common.ts";

/* Veltic Host v0 (IMPLEMENTATION_PLAN §7.2): the protocol between `veltic-hostd` on the
   developer's own device and the control plane. This file is the contract. apps/host mirrors it
   in Rust with serde, and both sides test against packages/shared/fixtures/host-protocol/.

   1. Enrollment. The owner creates a single-use pairing code in the web app (valid 10 minutes).
      The host POSTs it with its name and platform to /host/v1/enroll and receives its host id
      and a device token, returned once. The control plane stores only the token's SHA-256; the
      host keeps the token in the OS keychain.
   2. Connection. The host dials one WebSocket, GET /hosts/connect on the API origin
      (or /host/v1/connect on the optional local listener), with
      `authorization: Bearer <token>`. The device opens no inbound port. Text frames carry the
      JSON messages below; binary frames carry stream bytes. Either side pings every 25 s; the
      control plane counts a host offline after 45 s of silence. Close codes: 4401 token unknown
      or revoked, 4409 replaced by a newer connection from the same host, 4426 the host is older
      than `minVersion`.
   3. Workspaces. Each Veltic workspace placed on the device is a folder with its own agentd,
      started by hostd on a loopback port with the per-workspace token from the control plane.
      The folder is `~/Library/Developer/Veltic/workspaces/<workspaceId>` on macOS (excluded from
      Time Machine) and `~/.local/share/veltic-host/workspaces/<workspaceId>` on Linux. The
      agent's commands run natively as the device owner, so on a Mac they have Xcode,
      `xcrun simctl` and the simulators. There is no outer Seatbelt profile: macOS refuses nested
      sandboxes and SwiftUI builds need Apple's own macro sandbox (docs/research/
      2026-10-13-veltic-host-xcode.md). agentd gets:
        VELTIC_ROOT            the workspace folder (repositories and .veltic/ live inside)
        VELTIC_AGENTD_HOST     127.0.0.1
        VELTIC_AGENTD_PORT     a free loopback port chosen by hostd
        VELTIC_AGENTD_TOKEN    the token from workspace.start
        VELTIC_AGENTD_SOCKET   a path under 100 bytes outside the folder, such as
                               <data>/run/<first 12 hex of the id>.sock (macOS caps it at 104)
        VELTIC_AGENTD_DIR      the folder holding agentd.mjs, mcp.mjs and browser.mjs
        VELTIC_HOST            "1", so agentd and mcp.mjs use host paths and the host's PTY
        VELTIC_TOOLS_DIR       hostd's pinned tools (AXe, serve-sim), whose bin/ is on PATH
        PATH                   Homebrew, the system, Xcode's tools, Node and the tools' bin/
      The environment is otherwise the owner's minus credentials: hostd drops variables such as
      *_TOKEN, *_KEY, *_SECRET, AWS_*, GITHUB_*, SSH_AUTH_SOCK and the like before starting agentd.
   4. Streams. To reach a workspace's agentd, the control plane sends `open` with a new stream
      id; hostd connects to that agentd's loopback port and answers `opened`, or `refused`.
      Bytes travel as binary frames: a 4-byte big-endian stream id, then up to 64 KiB of
      payload. Each direction of each stream starts with 1 MiB of credit; a sender stops when
      its credit runs out, and the receiver returns `credit` after writing bytes out. `close`
      ends a stream from either side. A stream can reach nothing but an agentd that hostd
      started for that workspace; app previews and their WebSockets ride inside it, because
      agentd proxies them itself (the x-veltic-port header).
   5. Requests. The control plane sends `request` (with an expiry) and the host answers one
      `response` with the same id. A request past `expiresAt` is answered with code "expired"
      and not run.
   6. Revocation. Revoking deletes the token's hash and closes the socket with 4401; hostd then
      stops its workspaces' agentds, keeps their folders, and shows that it was removed.

   Only the owner's own workspaces are ever placed on their devices (enforced by the control
   plane), and the device owner can read everything in those folders. */

export const HOST_PROTOCOL = 1;
export const HOST_STREAM_CREDIT = 1024 * 1024;
export const HOST_FRAME_MAX = 64 * 1024;
export const HOST_CLOSE = { unauthorized: 4401, replaced: 4409, tooOld: 4426 } as const;

export const hostOs = z.enum(["macos", "linux", "windows"]);
export const hostArch = z.enum(["arm64", "x64"]);
export type HostOs = z.infer<typeof hostOs>;

const short = z.string().max(120);
const count = z.number().int().nonnegative();

export const hostSimulator = z.object({
  udid: z.string().max(64),
  name: short,
  /* "iOS 27.0", "watchOS 13.0", "visionOS 4.0" */
  runtime: short,
  state: z.enum(["booted", "shutdown", "other"]),
});
export const hostCapabilities = z.object({
  node: z.object({ version: short, path: z.string().max(400) }).nullable(),
  git: short.nullable(),
  xcode: z
    .object({ version: short, build: short, path: z.string().max(400), licenseAccepted: z.boolean() })
    .nullable(),
  simulators: z.array(hostSimulator).max(300),
  /* android: the SDK plus what an emulator preview needs (Java, KVM, system images). */
  android: z
    .object({
      sdkPath: z.string().max(400),
      emulators: z.array(short).max(50),
      java: short.nullable().optional(),
      kvm: z.boolean().nullable().optional(),
      systemImages: z.array(short).max(50).optional(),
    })
    .nullable(),
  /* Versions of the official CLIs found on the device, or null. */
  clis: z.object({
    claude: short.nullable(),
    codex: short.nullable(),
    grok: short.nullable(),
    muse: short.nullable().optional(),
  }),
  /* What wraps each workspace's processes on this device: "none" runs them as the device
     owner (host v0); "vm" is a later strict mode. Instance runners report container/gvisor. */
  isolation: z.enum(["none", "vm", "container", "gvisor"]),
  sandboxImageDigest: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .optional(),
  /* Pinned helper tools hostd provides, by name, with their versions (axe, serve-sim). */
  tools: z.record(z.string().max(40), short).optional(),
});
export type HostCapabilities = z.infer<typeof hostCapabilities>;

export const hostReadings = z.object({
  at: timestamp,
  cpu: z.object({ cores: count, usedPercent: z.number().min(0).max(100), velticPercent: z.number().min(0).max(100) }),
  memory: z.object({ totalMb: count, usedMb: count, velticMb: count }),
  disk: z.object({ totalGb: z.number().nonnegative(), freeGb: z.number().nonnegative(), velticGb: z.number().nonnegative() }),
  battery: z.object({ percent: z.number().min(0).max(100), charging: z.boolean() }).nullable(),
  thermal: z.enum(["nominal", "fair", "serious", "critical"]).nullable(),
});
export type HostReadings = z.infer<typeof hostReadings>;

export const hostWorkspaceState = z.enum(["starting", "running", "stopped", "failed"]);
/* What the device shows for a workspace: its name and project, never its content. */
export const hostWorkspaceLabel = z.object({ name: z.string().max(70), project: z.string().max(120) });
export const hostWorkspace = z.object({
  /* Instance runner proxy credentials; operator status never includes them. */
  connectionHeaders: z.record(z.string(), z.string()).optional(),
  workspaceId: id,
  label: hostWorkspaceLabel.nullable().optional(),
  state: hostWorkspaceState,
  path: z.string().max(400),
  agentdVersion: short.nullable(),
  startedAt: timestamp.nullable(),
  error: z.string().max(2000).nullable(),
});
export type HostWorkspace = z.infer<typeof hostWorkspace>;

/* ---------- Enrollment (HTTP) ---------- */

export const hostPairingCode = z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
export const hostEnrollInput = z.object({
  code: hostPairingCode,
  name: z.string().trim().min(1).max(60),
  os: hostOs,
  arch: hostArch,
  osVersion: short,
  version: short,
});
export const hostEnrollResult = z.object({
  hostId: id,
  token: z.string().min(32).max(200),
  owner: z.object({ name: short }),
  account: z.object({ name: short }),
});
export type HostEnrollInput = z.infer<typeof hostEnrollInput>;
export type HostEnrollResult = z.infer<typeof hostEnrollResult>;

/* ---------- Requests from the control plane ---------- */

/* agentd's files for one version, sent with every start so a device never runs a stale one. */
const agentdBundle = z.object({
  version: short,
  files: z.record(z.string().regex(/^[a-z]+\.mjs$/), z.string()),
});
export const hostRequest = z.discriminatedUnion("method", [
  /* Creates the folder if needed and (re)starts its agentd. Idempotent. */
  z.object({
    method: z.literal("workspace.start"),
    params: z.object({
      workspaceId: id,
      token: z.string().min(16).max(200),
      agentd: agentdBundle,
      label: hostWorkspaceLabel.optional(),
      /* Instance capacity carries an authorized scope; personal Host starts omit this. */
      sandbox: z
        .object({
          accountId: id,
          ownerUserId: z.string().min(1).max(200),
          expiresAt: z.number().int().positive().optional(),
          egress: z
            .object({
              allowedHosts: z.array(z.string()).max(256),
              controlPlaneOrigins: z.array(z.string()).max(20),
              organizationAllowedHosts: z.array(z.string()).max(256).optional(),
            })
            .optional(),
        })
        .optional(),
    }),
  }),
  /* Stops agentd and every process it started; files stay. */
  z.object({ method: z.literal("workspace.stop"), params: z.object({ workspaceId: id }) }),
  /* Deletes the folder. Only for discarding or deleting the workspace. */
  z.object({ method: z.literal("workspace.destroy"), params: z.object({ workspaceId: id }) }),
  z.object({ method: z.literal("workspace.status"), params: z.object({ workspaceId: id }) }),
  /* Pause or resume hosting from the web app (the tray's own button sends `state`). */
  z.object({ method: z.literal("host.pause"), params: z.object({}) }),
  z.object({ method: z.literal("host.resume"), params: z.object({}) }),
  z.object({ method: z.literal("capabilities.refresh"), params: z.object({}) }),
  /* Instance runner only: memory now and what admission counts (capacity.ts). */
  z.object({ method: z.literal("runner.memory"), params: z.object({}) }),
]);
export type HostRequest = z.infer<typeof hostRequest>;
export type HostMethod = HostRequest["method"];

/* What each method answers with. workspace.status answers null when the folder is missing. */
export const hostResults = {
  "workspace.start": hostWorkspace,
  "workspace.stop": hostWorkspace,
  "workspace.destroy": z.object({ ok: z.literal(true) }),
  "workspace.status": hostWorkspace.nullable(),
  "host.pause": z.object({ paused: z.boolean() }),
  "host.resume": z.object({ paused: z.boolean() }),
  "capabilities.refresh": hostCapabilities,
  "runner.memory": runnerMemory,
} satisfies Record<HostMethod, z.ZodType>;

/* "capacity": the instance runner refused a start for lack of memory or workspace slots. */
export const hostErrorCode = z.enum(["expired", "paused", "missing", "unsupported", "failed", "capacity"]);

/* ---------- Messages ---------- */

const stream = z.number().int().positive().max(0xffffffff);

export const hostMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    protocol: z.literal(HOST_PROTOCOL),
    hostId: id,
    version: short,
    name: z.string().max(60),
    os: hostOs,
    arch: hostArch,
    osVersion: short,
    paused: z.boolean(),
    capabilities: hostCapabilities,
    workspaces: z.array(hostWorkspace).max(200),
  }),
  z.object({ type: z.literal("readings"), readings: hostReadings }),
  z.object({ type: z.literal("capabilities"), capabilities: hostCapabilities }),
  /* The owner paused or resumed from the device. */
  z.object({ type: z.literal("state"), paused: z.boolean() }),
  /* A workspace changed on its own, such as agentd exiting. */
  z.object({ type: z.literal("workspace"), workspace: hostWorkspace }),
  /* `result` when ok (shaped by hostResults), `error` when not. */
  z.object({
    type: z.literal("response"),
    id: z.string().max(64),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z.object({ code: hostErrorCode, message: z.string().max(2000) }).optional(),
  }),
  z.object({ type: z.literal("opened"), stream }),
  z.object({ type: z.literal("refused"), stream, reason: z.string().max(400) }),
  z.object({ type: z.literal("credit"), stream, bytes: count }),
  z.object({ type: z.literal("close"), stream }),
]);

export const serverMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    hostId: id,
    owner: z.object({ name: short }),
    account: z.object({ name: short }),
    serverTime: timestamp,
    minVersion: short,
  }),
  z.object({ type: z.literal("request"), id: z.string().max(64), expiresAt: timestamp, request: hostRequest }),
  z.object({ type: z.literal("open"), stream, workspaceId: id }),
  z.object({ type: z.literal("credit"), stream, bytes: count }),
  z.object({ type: z.literal("close"), stream }),
]);
export type HostMessage = z.infer<typeof hostMessage>;
export type ServerMessage = z.infer<typeof serverMessage>;

/* A binary frame: the stream id as 4 big-endian bytes, then the payload. */
export function encodeHostFrame(streamId: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(4 + payload.length);
  new DataView(frame.buffer).setUint32(0, streamId);
  frame.set(payload, 4);
  return frame;
}
export function decodeHostFrame(frame: Uint8Array): { stream: number; payload: Uint8Array } {
  return { stream: new DataView(frame.buffer, frame.byteOffset, 4).getUint32(0), payload: frame.subarray(4) };
}
