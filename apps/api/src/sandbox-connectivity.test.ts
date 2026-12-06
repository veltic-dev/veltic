import { expect, it } from "vitest";
import { sandboxConnectivity } from "./sandbox-connectivity.ts";

it("defaults Docker to a dedicated scoped listener, including a host-side broker origin", () => {
  expect(sandboxConnectivity({ API_PORT: "9391", SANDBOX_DRIVER: "docker" })).toEqual({
    gitOrigin: "http://host.docker.internal:9403",
    brokerOrigin: "http://host.docker.internal:9403",
    hostGitOrigin: null,
    hostBrokerOrigin: null,
    brokerControlPlaneOrigin: "http://127.0.0.1:9403",
    listen: { host: "0.0.0.0", port: 9403 },
  });
  expect(sandboxConnectivity({ SANDBOX_LISTEN: "172.17.0.1:19000" })).toMatchObject({
    gitOrigin: "http://host.docker.internal:19000",
    brokerControlPlaneOrigin: "http://172.17.0.1:19000",
    listen: { host: "172.17.0.1", port: 19000 },
  });
});

it("preserves explicit origins and rejects credentials, paths and malformed listeners", () => {
  const origins = { VELTIC_GIT_ORIGIN: "https://git.test/", INTEGRATION_BROKER_ORIGIN: "https://broker.test" };
  expect(sandboxConnectivity(origins)).toMatchObject({
    gitOrigin: "https://git.test",
    brokerOrigin: "https://broker.test",
    brokerControlPlaneOrigin: "https://broker.test",
    hostGitOrigin: "https://git.test",
    hostBrokerOrigin: "https://broker.test",
  });
  for (const value of ["ftp://git.test", "https://secret@git.test", "https://git.test/path", "https://git.test/?a=1"])
    expect(() => sandboxConnectivity({ VELTIC_GIT_ORIGIN: value })).toThrow("must be an HTTP origin");
  for (const value of ["0.0.0.0:65536", "0.0.0.0:0", "user@host:5000", "host:5000/path"])
    expect(() => sandboxConnectivity({ SANDBOX_LISTEN: value })).toThrow(/Invalid URL|SANDBOX_LISTEN/);
});

it("never substitutes a laptop origin for Fly, and turns hosted Git and the broker off there without public origins", () => {
  const off = { gitOrigin: null, brokerOrigin: null, brokerControlPlaneOrigin: null, listen: null };
  expect(sandboxConnectivity({ SANDBOX_DRIVER: "fly" })).toMatchObject(off);
  for (const host of ["localhost", "host.docker.internal", "127.0.0.1", "10.1.2.3", "172.17.0.1", "[::1]"])
    expect(
      sandboxConnectivity({
        SANDBOX_DRIVER: "fly",
        VELTIC_GIT_ORIGIN: `http://${host}:5000`,
        INTEGRATION_BROKER_ORIGIN: "https://broker.test",
      }),
    ).toMatchObject(off);
  expect(
    sandboxConnectivity({
      SANDBOX_DRIVER: "fly",
      VELTIC_GIT_ORIGIN: "https://git.test",
      INTEGRATION_BROKER_ORIGIN: "https://broker.test",
    }),
  ).toMatchObject({ gitOrigin: "https://git.test", brokerOrigin: "https://broker.test", listen: null });
});

it("sends self-hosted runner workspaces to the private control origin and keeps public origins for Hosts", () => {
  expect(
    sandboxConnectivity({
      SANDBOX_DRIVER: "runner",
      RUNNER_CONTROL_ORIGIN: "http://veltic:8787",
      VELTIC_GIT_ORIGIN: "https://veltic.example.test",
      INTEGRATION_BROKER_ORIGIN: "https://veltic.example.test",
    }),
  ).toMatchObject({
    gitOrigin: "http://veltic:8787",
    brokerOrigin: "http://veltic:8787",
    hostGitOrigin: "https://veltic.example.test",
    hostBrokerOrigin: "https://veltic.example.test",
    listen: null,
  });
  expect(
    sandboxConnectivity({ SANDBOX_DRIVER: "fly", RUNNER_CONTROL_ORIGIN: "http://veltic:8787" }),
  ).toMatchObject({ gitOrigin: null });
});
