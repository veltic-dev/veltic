import { isIP } from "node:net";
import { publicAddress } from "@veltic/sandbox";

const httpOrigin = (value: string, name: string) => {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(`${name} must be an HTTP origin without credentials.`);
  return url.origin;
};

let warned = false;
/* Fly sandboxes can't reach a laptop: without public origins, live agents there start from
   their imported code and get no integrations broker, as before hosted Git. */
const unreachable = (reason: string) => {
  if (!warned) console.warn(`[live] ${reason} Fly agents start from their imported code until then.`);
  warned = true;
  return {
    gitOrigin: null,
    brokerOrigin: null,
    hostGitOrigin: null,
    hostBrokerOrigin: null,
    brokerControlPlaneOrigin: null,
    listen: null,
  };
};

export function sandboxConnectivity(env = process.env) {
  const docker = (env.SANDBOX_DRIVER ?? "docker") === "docker";
  const address = new URL(`http://${env.SANDBOX_LISTEN ?? `0.0.0.0:${Number(env.API_PORT ?? 8787) + 12}`}`);
  if (address.username || address.password || address.pathname !== "/" || address.search || address.hash)
    throw new Error("SANDBOX_LISTEN must be a host:port address.");
  const port = Number(address.port || 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SANDBOX_LISTEN must use a valid TCP port.");
  const internalOrigin = `http://host.docker.internal:${port}`;
  // Self-hosted runner workspaces reach the API over the private Compose network, so they don't
  // depend on public DNS, TLS or hairpin routing; personal Hosts keep the public origins.
  const runnerOrigin = env.SANDBOX_DRIVER === "runner" ? env.RUNNER_CONTROL_ORIGIN : undefined;
  const gitOrigin = runnerOrigin || env.VELTIC_GIT_ORIGIN || (docker ? internalOrigin : undefined);
  const brokerOrigin = runnerOrigin || env.INTEGRATION_BROKER_ORIGIN || (docker ? internalOrigin : undefined);
  if (!gitOrigin || !brokerOrigin)
    return unreachable(
      "Fly sandboxes cannot reach a laptop: set public VELTIC_GIT_ORIGIN and INTEGRATION_BROKER_ORIGIN origins to use Veltic Git and integrations there.",
    );
  const origins = {
    gitOrigin: httpOrigin(gitOrigin, "VELTIC_GIT_ORIGIN"),
    brokerOrigin: httpOrigin(brokerOrigin, "INTEGRATION_BROKER_ORIGIN"),
  };
  if (!docker) {
    for (const origin of Object.values(origins)) {
      const host = new URL(origin).hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (
        host === "localhost" ||
        host.endsWith(".localhost") ||
        host === "host.docker.internal" ||
        (isIP(host) && !publicAddress(host))
      )
        return unreachable(
          "Fly sandboxes cannot reach a laptop or private origin: use public VELTIC_GIT_ORIGIN and INTEGRATION_BROKER_ORIGIN origins.",
        );
    }
  }
  const host = address.hostname.replace(/^\[|\]$/g, "");
  const localHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : address.hostname;
  return {
    ...origins,
    hostGitOrigin: env.VELTIC_GIT_ORIGIN ? httpOrigin(env.VELTIC_GIT_ORIGIN, "VELTIC_GIT_ORIGIN") : null,
    hostBrokerOrigin: env.INTEGRATION_BROKER_ORIGIN
      ? httpOrigin(env.INTEGRATION_BROKER_ORIGIN, "INTEGRATION_BROKER_ORIGIN")
      : null,
    brokerControlPlaneOrigin:
      docker && origins.brokerOrigin === internalOrigin ? `http://${localHost}:${port}` : origins.brokerOrigin,
    listen: docker ? { host, port } : null,
  };
}
