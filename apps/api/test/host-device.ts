import {
  HOST_FRAME_MAX,
  HOST_STREAM_CREDIT,
  HOST_PROTOCOL,
  decodeHostFrame,
  encodeHostFrame,
  serverMessage,
  type HostCapabilities,
  type HostEnrollResult,
  type HostRequest,
  type HostWorkspace,
  type ServerMessage,
} from "@veltic/shared";
import net from "node:net";
import { WebSocket } from "ws";

export const fakeCapabilities: HostCapabilities = {
  node: { version: "24.0.0", path: "/usr/bin/node" },
  git: "2.50.0",
  xcode: { version: "27.0", build: "test", path: "/Applications/Xcode.app", licenseAccepted: true },
  simulators: [{ udid: "test-simulator", name: "iPhone", runtime: "iOS 27.0", state: "shutdown" }],
  android: null,
  clis: { claude: null, codex: null, grok: null },
  isolation: "none",
};
interface Tunnel {
  socket: net.Socket;
  credit: number;
  incoming: number;
}
export interface FakeDeviceOptions {
  connectPath?: string;
  port?: number;
  paused?: boolean;
  version?: string;
  clockOffsetMs?: number;
  ignoreRequests?: boolean;
  autoPong?: boolean;
  request?: (request: HostRequest) => Promise<unknown>;
}

/* Reusable for manual tunnel tests too: it can only open a stream to this test agentd port. */
export class FakeHostDevice {
  readonly ws: WebSocket;
  readonly requests: Extract<ServerMessage, { type: "request" }>[] = [];
  readonly messages: ServerMessage[] = [];
  readonly workspaces = new Map<string, HostWorkspace>();
  readonly streams = new Map<number, Tunnel>();
  readonly ready: Promise<void>;
  bytesSent = 0;
  paused: boolean;
  private readonly options: FakeDeviceOptions;
  private readonly device: HostEnrollResult;

  constructor(origin: string, device: HostEnrollResult, options: FakeDeviceOptions = {}) {
    this.device = device;
    this.options = options;
    this.paused = options.paused ?? false;
    this.ws = new WebSocket(`${origin.replace(/^http/, "ws")}${options.connectPath ?? "/host/v1/connect"}`, {
      headers: { authorization: `Bearer ${device.token}` },
      autoPong: options.autoPong ?? true,
    });
    this.ready = new Promise((resolve, reject) => {
      this.ws.once("error", reject);
      this.ws.once("close", (code) => reject(new Error(`Host closed before welcome: ${code}`)));
      this.ws.on("message", (data, binary) => {
        if (binary) {
          this.receiveBytes(Buffer.from(data as Buffer));
          return;
        }
        const m = serverMessage.parse(JSON.parse(data.toString()));
        this.messages.push(m);
        if (m.type === "welcome") resolve();
        else void this.receive(m);
      });
    });
    this.ws.on("open", () =>
      this.send({
        type: "hello",
        protocol: HOST_PROTOCOL,
        hostId: device.hostId,
        name: "Test Mac",
        os: "macos",
        arch: "arm64",
        osVersion: "27.0",
        version: options.version ?? "0.1.0",
        paused: this.paused,
        capabilities: fakeCapabilities,
        workspaces: [],
      }),
    );
    this.ws.on("close", () => {
      for (const s of this.streams.values()) s.socket.destroy();
      this.streams.clear();
    });
  }
  send(value: object) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(value));
  }
  private async receive(m: ServerMessage) {
    switch (m.type) {
      case "request": {
        this.requests.push(m);
        if (this.options.ignoreRequests) return;
        if (Date.parse(m.expiresAt) <= Date.now() + (this.options.clockOffsetMs ?? 0)) {
          this.send({ type: "response", id: m.id, ok: false, error: { code: "expired", message: "Request expired." } });
          return;
        }
        try {
          const result = this.options.request ? await this.options.request(m.request) : this.answer(m.request);
          this.send({ type: "response", id: m.id, ok: true, result });
        } catch (error) {
          this.send({
            type: "response",
            id: m.id,
            ok: false,
            error: { code: "failed", message: error instanceof Error ? error.message : String(error) },
          });
        }
        return;
      }
      case "open": {
        if (!this.options.port) {
          this.send({ type: "refused", stream: m.stream, reason: "Workspace missing." });
          return;
        }
        const socket = net.connect(this.options.port, "127.0.0.1");
        const s = { socket, credit: HOST_STREAM_CREDIT, incoming: HOST_STREAM_CREDIT };
        this.streams.set(m.stream, s);
        socket.once("connect", () => this.send({ type: "opened", stream: m.stream }));
        socket.on("data", (chunk: Buffer) => {
          let offset = 0;
          while (offset < chunk.length && s.credit) {
            const size = Math.min(HOST_FRAME_MAX, s.credit, chunk.length - offset);
            this.ws.send(encodeHostFrame(m.stream, chunk.subarray(offset, offset + size)), { binary: true });
            offset += size;
            s.credit -= size;
            this.bytesSent += size;
          }
          if (!s.credit) socket.pause();
          if (offset < chunk.length) socket.unshift(chunk.subarray(offset));
        });
        socket.on("error", () => this.send({ type: "refused", stream: m.stream, reason: "Agentd unavailable." }));
        socket.on("close", () => {
          this.send({ type: "close", stream: m.stream });
          this.streams.delete(m.stream);
        });
        return;
      }
      case "credit": {
        const s = this.streams.get(m.stream);
        if (s) {
          s.credit += m.bytes;
          if (s.credit > HOST_STREAM_CREDIT) throw new Error("Invalid server credit.");
          s.socket.resume();
        }
        return;
      }
      case "close":
        this.streams.get(m.stream)?.socket.destroy();
        return;
      case "welcome":
        return;
    }
  }
  private receiveBytes(data: Buffer) {
    const { stream, payload } = decodeHostFrame(data);
    const s = this.streams.get(stream);
    if (!s) return;
    if (payload.length > s.incoming || payload.length > HOST_FRAME_MAX) throw new Error("Server exceeded credit.");
    s.incoming -= payload.length;
    s.socket.write(payload, () => {
      s.incoming += payload.length;
      this.send({ type: "credit", stream, bytes: payload.length });
    });
  }
  private answer(request: HostRequest) {
    if (request.method === "host.pause" || request.method === "host.resume") {
      this.paused = request.method === "host.pause";
      this.send({ type: "state", paused: this.paused });
      return { paused: this.paused };
    }
    if (request.method === "capabilities.refresh") return fakeCapabilities;
    const workspaceId = request.params.workspaceId;
    if (request.method === "workspace.destroy") {
      this.workspaces.delete(workspaceId);
      return { ok: true };
    }
    if (request.method === "workspace.status") return this.workspaces.get(workspaceId) ?? null;
    const workspace: HostWorkspace = {
      workspaceId,
      state: request.method === "workspace.start" ? "running" : "stopped",
      path: `/tmp/${workspaceId}`,
      agentdVersion: request.method === "workspace.start" ? request.params.agentd.version : null,
      startedAt: new Date().toISOString(),
      error: null,
    };
    this.workspaces.set(workspaceId, workspace);
    return workspace;
  }
  close() {
    this.ws.terminate();
    for (const s of this.streams.values()) s.socket.destroy();
  }
}

export async function enrollFakeDevice(origin: string, code: string) {
  const response = await fetch(`${origin}/host/v1/enroll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name: "Test Mac", os: "macos", arch: "arm64", osVersion: "27.0", version: "0.1.0" }),
  });
  if (!response.ok) throw new Error(`Enrollment refused: ${response.status}`);
  return (await response.json()) as HostEnrollResult;
}
