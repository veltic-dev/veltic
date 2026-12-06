#!/usr/bin/env node
/* Local server for the mockups with optional live AI.
   Serves the repository like `pnpm preview:mockups` and adds three endpoints so API keys
   stay on this machine and never reach browser code:
     GET  /ai/status  which live services are configured
     POST /ai/chat    DeepSeek V4.1 Flash on Fireworks (OpenAI-compatible, optional SSE)
     POST /ai/decide  TypeSafe Jev typed decisions
   Keys come from FIREWORKS_API_KEY and TYPESAFE_API_KEY, or a gitignored .env.local at the
   repository root. Without keys the suite stays fully scripted. */
import http from "node:http";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const port = Number(process.env.PORT || 4180);
const env = { ...parseEnv(await readFile(path.join(root, ".env.local"), "utf8").catch(() => "")), ...process.env };
const keys = { fireworks: env.FIREWORKS_API_KEY?.trim(), typesafe: env.TYPESAFE_API_KEY?.trim() };
const CHAT_MODEL = env.VELTIC_CHAT_MODEL || "accounts/fireworks/models/deepseek-v4p1-flash";
const DECIDE_MODEL = env.VELTIC_DECIDE_MODEL || "jev-latest";
const MAX_BODY = 512 * 1024;
const MAX_TOKENS = 8000;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function parseEnv(text) {
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
      .filter(Boolean)
      .map(([, key, value]) => [key, value.replace(/^(['"])(.*)\1$/, "$2")]),
  );
}

/* file:// pages send Origin: null; the suite may also be served from localhost. */
function allowOrigin(origin) {
  return origin === "null" || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin || "");
}
function cors(req, res) {
  const origin = req.headers.origin;
  if (!allowOrigin(origin)) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  res.setHeader("Vary", "Origin");
}
function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

/* A small budget guard so a runaway loop in the prototype cannot spend much. */
const recent = [];
function rateLimited() {
  const now = Date.now();
  while (recent.length && now - recent[0] > 60_000) recent.shift();
  recent.push(now);
  return recent.length > 90;
}
function log(kind, started, detail = "") {
  console.log(`${new Date().toISOString().slice(11, 19)}  ${kind.padEnd(6)} ${String(Date.now() - started).padStart(5)}ms  ${detail}`);
}

async function chat(req, res) {
  if (!keys.fireworks) return send(res, 503, { error: "Live chat is not configured" });
  const body = await readJson(req);
  const messages = Array.isArray(body.messages) ? body.messages.filter((m) => ["system", "user", "assistant"].includes(m?.role) && typeof m.content === "string") : [];
  if (!messages.length) return send(res, 400, { error: "messages required" });
  const started = Date.now();
  const upstream = await fetch("https://api.fireworks.ai/inference/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${keys.fireworks}`, "Content-Type": "application/json", Accept: body.stream ? "text/event-stream" : "application/json" },
    body: JSON.stringify({
      model: CHAT_MODEL,
      messages,
      max_tokens: Math.min(Number(body.maxTokens) || 1200, MAX_TOKENS),
      temperature: Number.isFinite(body.temperature) ? body.temperature : 0.4,
      stream: !!body.stream,
      ...(body.json ? { response_format: { type: "json_object" } } : {}),
      ...(body.reasoning === false ? { reasoning_effort: "none" } : {}),
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!upstream.ok) {
    const text = await upstream.text();
    log("chat", started, `upstream ${upstream.status}`);
    return send(res, 502, { error: `Upstream ${upstream.status}`, detail: text.slice(0, 400) });
  }
  if (body.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
    for await (const chunk of upstream.body) res.write(chunk);
    res.end();
    return log("chat", started, "stream");
  }
  const data = await upstream.json();
  const message = data.choices?.[0]?.message || {};
  log("chat", started, `${data.usage?.prompt_tokens ?? "?"} in / ${data.usage?.completion_tokens ?? "?"} out`);
  send(res, 200, { content: message.content || "", reasoning: message.reasoning_content || "", usage: data.usage || null, model: "DeepSeek V4.1 Flash" });
}

async function decide(req, res) {
  if (!keys.typesafe) return send(res, 503, { error: "Live decisions are not configured" });
  const body = await readJson(req);
  if (!body.questions || typeof body.questions !== "object") return send(res, 400, { error: "questions required" });
  const started = Date.now();
  const upstream = await fetch("https://api.typesafe.ai/v1/systemone", {
    method: "POST",
    headers: { Authorization: `Bearer ${keys.typesafe}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: DECIDE_MODEL, state: body.state ?? "", questions: body.questions }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await upstream.json().catch(() => ({}));
  log("decide", started, upstream.ok ? `${data.usage?.input_tokens ?? "?"} in · ${Object.keys(body.questions).join(", ")}` : `upstream ${upstream.status}`);
  if (!upstream.ok) return send(res, 502, { error: `Upstream ${upstream.status}`, detail: JSON.stringify(data).slice(0, 400) });
  send(res, 200, { answers: data.answers || {}, model: data.model || DECIDE_MODEL, usage: data.usage || null });
}

async function serveFile(req, res) {
  const url = new URL(req.url, "http://localhost");
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const segments = relative.split("/");
  /* Never serve dotfiles (.env.local, .git) or loose key files from the repository root. */
  if (segments.some((s) => s.startsWith(".")) || /key/i.test(path.basename(relative)) && /\.txt$/i.test(relative))
    return send(res, 404, { error: "Not found" });
  let file = path.join(root, relative);
  if (!file.startsWith(root)) return send(res, 403, { error: "Forbidden" });
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    if (!url.pathname.endsWith("/")) {
      res.writeHead(301, { Location: url.pathname + "/" + url.search });
      return res.end();
    }
    file = path.join(file, "index.html");
    info = await stat(file).catch(() => null);
  }
  if (!info?.isFile()) return send(res, 404, { error: "Not found" });
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
  createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url.startsWith("/ai/")) {
      cors(req, res);
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      if (!allowOrigin(req.headers.origin) && req.headers.origin) return send(res, 403, { error: "Origin not allowed" });
      if (req.url === "/ai/status") return send(res, 200, { chat: !!keys.fireworks, decide: !!keys.typesafe, chatModel: "DeepSeek V4.1 Flash", decideModel: "Jev" });
      if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
      if (rateLimited()) return send(res, 429, { error: "Too many AI requests in the last minute" });
      if (req.url === "/ai/chat") return await chat(req, res);
      if (req.url === "/ai/decide") return await decide(req, res);
      return send(res, 404, { error: "Unknown AI endpoint" });
    }
    if (!["GET", "HEAD"].includes(req.method)) return send(res, 405, { error: "Method not allowed" });
    await serveFile(req, res);
  } catch (error) {
    if (!res.headersSent) send(res, error.status || 500, { error: error.message || "Server error" });
    else res.end();
  }
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Veltic mockups on http://127.0.0.1:${port}/mockups-mvp/`);
  console.log(`Live chat (DeepSeek V4.1 Flash): ${keys.fireworks ? "on" : "off, set FIREWORKS_API_KEY"}`);
  console.log(`Live decisions (Jev): ${keys.typesafe ? "on" : "off, set TYPESAFE_API_KEY"}`);
});
