import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fakeProviderFailure, fakeProviderResponse } from "../src/domains/integrations/credential/fake.ts";

/* The built-in test provider served over HTTP, so tests reach Linear, Jira, Notion,
   Slack and Teams through the real clients and egress code. Requests arrive as
   /<provider>/<original host><original path> (INTEGRATIONS_FAKE_ORIGIN). */

export interface SeenRequest {
  provider: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

const read = (request: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });

export async function startProviderFake() {
  const requests: SeenRequest[] = [];
  const failures = new Map<string, number[]>();
  const holds = new Map<string, { skip: number; until: Promise<void> }>();
  const server = createServer((request, response) => {
    void (async () => {
      const [, provider = "", host = "", ...rest] = (request.url ?? "/").split("/");
      const url = `https://${host}/${rest.join("/")}`;
      const raw = await read(request);
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers))
        if (typeof value === "string") headers[name.toLowerCase()] = value;
      let body: unknown;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      requests.push({ provider, method: request.method ?? "GET", url, headers, body });
      const hold = holds.get(provider);
      if (hold && hold.skip-- <= 0) await hold.until;
      const forced = failures.get(provider)?.shift();
      const method = request.method === "POST" || request.method === "DELETE" ? request.method : "GET";
      const result = forced
        ? fakeProviderFailure(provider as never, forced)
        : fakeProviderResponse({ provider: provider as never, url, method, headers, body });
      response.statusCode = result.status;
      for (const [name, value] of Object.entries(result.headers ?? {})) response.setHeader(name, value);
      response.setHeader("content-type", typeof result.body === "string" ? "text/plain" : "application/json");
      response.end(typeof result.body === "string" ? result.body : JSON.stringify(result.body));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    /* The next requests to this provider answer with these statuses, in order. */
    fail: (provider: string, ...statuses: number[]) => failures.set(provider, statuses),
    /* After `skip` more requests, requests to this provider wait until the returned release is called. */
    hold: (provider: string, skip = 0) => {
      let release = () => {};
      holds.set(provider, { skip, until: new Promise<void>((resolve) => (release = resolve)) });
      return () => {
        holds.delete(provider);
        release();
      };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
