/* Optional live AI for the prototype. With `pnpm preview:mockups:live` running and keys in
   .env.local, a few surfaces call DeepSeek V4.1 Flash (text) and Jev (typed decisions)
   through the local dev server. Otherwise, and always under browser automation unless
   explicitly opted in, every caller falls back to its scripted, deterministic path. */
const AI_MODE_KEY = "veltic.ai.mode";
const AI_BASE = location.protocol === "file:" ? "http://127.0.0.1:4180" : location.port === "4180" ? "" : "http://127.0.0.1:4180";
let aiProbe = null;

function aiPreference() {
  return localStorage.getItem(AI_MODE_KEY) || "auto";
}
function aiAllowed() {
  const pref = aiPreference();
  return pref === "live" || (pref === "auto" && !navigator.webdriver);
}
function aiStatus() {
  if (!aiAllowed()) return Promise.resolve({ live: false, chat: false, decide: false });
  aiProbe ||= fetch(`${AI_BASE}/ai/status`, { signal: AbortSignal.timeout(1500) })
    .then((r) => (r.ok ? r.json() : {}))
    .then((s) => ({ ...s, live: !!(s.chat || s.decide) }))
    .catch(() => ({ live: false, chat: false, decide: false }));
  return aiProbe;
}
function aiSetPreference(mode) {
  if (mode === "auto") localStorage.removeItem(AI_MODE_KEY);
  else localStorage.setItem(AI_MODE_KEY, mode);
  aiProbe = null;
}
async function aiPost(path, body, signal) {
  const response = await fetch(`${AI_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: signal || AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`AI ${path} ${response.status}`);
  return response;
}
/* Returns the reply text, or null when live chat is unavailable or fails. */
async function aiChat({ system, messages = [], json = false, maxTokens = 1200, temperature = 0.4, signal } = {}) {
  if (!(await aiStatus()).chat) return null;
  try {
    const response = await aiPost("/ai/chat", { messages: [...(system ? [{ role: "system", content: system }] : []), ...messages], json, maxTokens, temperature, reasoning: false }, signal);
    return (await response.json()).content || null;
  } catch {
    return null;
  }
}
/* JSON replies sometimes arrive fenced; accept either. */
async function aiJSON(options) {
  const text = await aiChat({ ...options, json: true });
  if (!text) return null;
  try {
    return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
}
/* Streams reply text to onDelta and resolves with the full text, or null. */
async function aiStream({ system, messages = [], maxTokens = 1200, temperature = 0.5, signal, onDelta } = {}) {
  if (!(await aiStatus()).chat) return null;
  try {
    const response = await aiPost("/ai/chat", { messages: [...(system ? [{ role: "system", content: system }] : []), ...messages], maxTokens, temperature, stream: true, reasoning: false }, signal);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const data = line.replace(/^data:\s*/, "").trim();
        if (!data || data === "[DONE]" || !line.startsWith("data:")) continue;
        try {
          const delta = JSON.parse(data).choices?.[0]?.delta?.content;
          if (delta) {
            text += delta;
            onDelta?.(delta, text);
          }
        } catch {}
      }
    }
    return text || null;
  } catch {
    return null;
  }
}
/* Typed decisions from Jev: { id: { type: "choice", instructions, criteria } }.
   Returns the answers object, or null so callers use their scripted rule. */
async function aiDecide(stateInput, questions, { signal } = {}) {
  if (!(await aiStatus()).decide) return null;
  try {
    const response = await aiPost("/ai/decide", { state: stateInput, questions }, signal || AbortSignal.timeout(6000));
    return (await response.json()).answers || null;
  } catch {
    return null;
  }
}
