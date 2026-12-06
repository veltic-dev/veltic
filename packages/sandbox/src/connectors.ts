import http, { type RequestOptions } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { SandboxRef } from "./types.ts";

type Connector = (ref: SandboxRef) => Promise<Duplex>;
const connectors = new Map<string, Connector>();
export function registerSandboxConnector(driver: string, connector: Connector) {
  connectors.set(driver, connector);
  return () => {
    if (connectors.get(driver) === connector) connectors.delete(driver);
  };
}

/* A separate agent keeps a tunnel scoped to this exact workspace, including upgrades. */
export function sandboxConnection(ref: SandboxRef): Pick<RequestOptions, "agent"> {
  const connector = connectors.get(ref.driver);
  if (!connector) {
    if (["host", "runner"].includes(ref.driver)) throw new Error("The Veltic Host tunnel isn't connected.");
    return {};
  }
  const agent = new http.Agent({ keepAlive: false });
  agent.createConnection = (_options, callback) => {
    void connector(ref).then(
      (stream) => callback?.(null, stream as Socket),
      (error: unknown) =>
        callback?.(error instanceof Error ? error : new Error(String(error)), undefined as unknown as Duplex),
    );
    return undefined as unknown as Socket;
  };
  return { agent };
}
