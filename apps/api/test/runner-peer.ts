import { INSTANCE_RUNNER_ID } from "@veltic/sandbox";
import { HOST_PROTOCOL } from "@veltic/shared";
import { once } from "node:events";
import { WebSocket } from "ws";

/* A transport peer only; browser fixtures never start Docker or model work. */
export async function connectRunnerPeer(origin: string, token: string) {
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/hosts/connect`, {
    headers: { authorization: `Bearer ${token}` },
  });
  try {
    const welcome = once(ws, "message");
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        type: "hello",
        protocol: HOST_PROTOCOL,
        hostId: INSTANCE_RUNNER_ID,
        version: "0.1.0",
        name: "Instance runner",
        os: "linux",
        arch: "x64",
        osVersion: "test",
        paused: false,
        capabilities: {
          node: null,
          git: null,
          xcode: null,
          simulators: [],
          android: null,
          clis: { claude: null, codex: null, grok: null },
          isolation: "container",
          sandboxImageDigest: `sha256:${"b".repeat(64)}`,
        },
        workspaces: [],
      }),
    );
    await welcome;
    return ws;
  } catch (error) {
    ws.terminate();
    throw error;
  }
}
