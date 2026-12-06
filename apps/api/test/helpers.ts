import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { SEED_PASSWORD, SEED_USERS } from "@veltic/db/seed";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/env.ts";
import { cloneDatabase } from "./database.ts";

export const WEB = "http://localhost:5180";

export async function startApp() {
  const { db, drop } = await cloneDatabase();
  const config = loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB });
  const app = await buildApp({ db, config });
  return { app, db, stop: async () => (await app.close(), await drop()) };
}

export interface Session {
  cookie: string;
  token: string;
}
export async function signIn(app: FastifyInstance, who: keyof typeof SEED_USERS): Promise<Session> {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { "content-type": "application/json", origin: WEB },
    payload: { email: SEED_USERS[who].email, password: SEED_PASSWORD },
  });
  expect(res.statusCode, res.body).toBe(200);
  return {
    cookie: res.cookies.map((c) => `${c.name}=${c.value}`).join("; "),
    token: String(res.headers["set-auth-token"]),
  };
}

/* tRPC over plain HTTP: GET with ?input= for queries, POST with a JSON body for mutations. */
export async function trpc(
  app: FastifyInstance,
  session: Session | null,
  kind: "query" | "mutation",
  path: string,
  input: unknown,
) {
  const res = await app.inject({
    method: kind === "query" ? "GET" : "POST",
    url: kind === "query" ? `/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input))}` : `/trpc/${path}`,
    headers: {
      ...(session ? { cookie: session.cookie } : {}),
      ...(kind === "mutation" ? { "content-type": "application/json" } : {}),
    },
    ...(kind === "mutation" ? { payload: JSON.stringify(input) } : {}),
  });
  const body = res.json();
  return {
    status: res.statusCode,
    data: body.result?.data,
    code: body.error?.data?.code as string | undefined,
    message: body.error?.message as string | undefined,
  };
}

export async function v1(
  app: FastifyInstance,
  auth: { cookie?: string; token?: string } | null,
  method: "GET" | "POST",
  url: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
) {
  const res = await app.inject({
    method,
    url,
    headers: {
      ...(auth?.cookie ? { cookie: auth.cookie } : {}),
      ...(auth?.token ? { authorization: `Bearer ${auth.token}` } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json() : null, headers: res.headers };
}

export const key = () => `test-${randomUUID()}`;
