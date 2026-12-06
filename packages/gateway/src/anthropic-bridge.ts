/* Veltic's own callers speak OpenAI Chat Completions. For an Anthropic key the gateway sends
   the native Messages API and returns the answer in the caller's wire format. Metering reads
   the provider's own response before translation. */
type Json = Record<string, unknown>;
type Block = Json & { type: string };
type Message = { role: "user" | "assistant"; content: Block[] };

const UNSUPPORTED_SCHEMA_KEYS = new Set([
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "pattern",
]);
/* Structured outputs reject numeric, string and array bounds; the caller still validates
   the answer against its full schema. */
export function anthropicSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(anthropicSchema);
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(
    Object.entries(node as Json)
      .filter(([key]) => !UNSUPPORTED_SCHEMA_KEYS.has(key))
      .map(([key, value]) => [
        key,
        key === "properties" || key === "$defs" || key === "definitions"
          ? Object.fromEntries(Object.entries(value as Json).map(([name, child]) => [name, anthropicSchema(child)]))
          : anthropicSchema(value),
      ]),
  );
}

const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part) => (part && typeof part === "object" && (part as Json).type === "text" ? (part as Json).text : ""))
          .join("")
      : "";

function userBlocks(content: unknown): Block[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part): Block[] => {
    const value = part as Json;
    if (value?.type === "text" && typeof value.text === "string" && value.text) return [{ type: "text", text: value.text }];
    if (value?.type !== "image_url") return [];
    const url = String((value.image_url as Json | undefined)?.url ?? "");
    const inline = /^data:([^;,]+);base64,(.*)$/s.exec(url);
    return [
      {
        type: "image",
        source: inline
          ? { type: "base64", media_type: inline[1], data: inline[2] }
          : { type: "url", url },
      },
    ];
  });
}

function parseArguments(value: unknown) {
  try {
    const parsed = JSON.parse(String(value ?? "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function toAnthropicMessages(messages: unknown) {
  const system: string[] = [];
  const out: Message[] = [];
  const push = (role: Message["role"], content: Block[]) => {
    if (!content.length) return;
    const last = out.at(-1);
    if (last?.role === role) {
      // Tool results lead the user turn that answers a tool call.
      const results = [...last.content, ...content].sort(
        (a, b) => Number(b.type === "tool_result") - Number(a.type === "tool_result"),
      );
      last.content = role === "user" ? results : [...last.content, ...content];
    } else out.push({ role, content });
  };
  for (const entry of Array.isArray(messages) ? (messages as Json[]) : []) {
    if (entry.role === "system" || entry.role === "developer") {
      const value = text(entry.content);
      if (value) system.push(value);
    } else if (entry.role === "user") push("user", userBlocks(entry.content));
    else if (entry.role === "assistant") {
      const said = text(entry.content);
      const calls = Array.isArray(entry.tool_calls) ? (entry.tool_calls as Json[]) : [];
      push("assistant", [
        ...(said ? [{ type: "text", text: said }] : []),
        ...calls.map((call) => {
          const fn = (call.function ?? {}) as Json;
          return { type: "tool_use", id: String(call.id), name: String(fn.name), input: parseArguments(fn.arguments) };
        }),
      ]);
    } else if (entry.role === "tool")
      push("user", [{ type: "tool_result", tool_use_id: String(entry.tool_call_id), content: text(entry.content) }]);
  }
  return { system: system.join("\n\n"), messages: out };
}

export function toAnthropicRequest(body: Json, options: { thinking?: "disabled"; cache?: boolean } = {}): Json {
  const { system, messages } = toAnthropicMessages(body.messages);
  const tools = Array.isArray(body.tools)
    ? (body.tools as Json[]).map((tool) => {
        const fn = (tool.function ?? {}) as Json;
        return {
          name: String(fn.name),
          ...(fn.description ? { description: String(fn.description) } : {}),
          input_schema: (fn.parameters as Json | undefined) ?? { type: "object", properties: {} },
        };
      })
    : [];
  const format = body.response_format as { type?: string; json_schema?: { schema?: unknown } } | undefined;
  const stop = body.stop === undefined ? [] : Array.isArray(body.stop) ? body.stop : [body.stop];
  return {
    ...(system ? { system } : {}),
    messages,
    max_tokens: Number(body.max_completion_tokens ?? body.max_tokens ?? 8192),
    ...(body.stream ? { stream: true } : {}),
    ...(tools.length
      ? {
          tools,
          tool_choice:
            body.tool_choice === "none"
              ? { type: "none" }
              : { type: "auto", ...(body.parallel_tool_calls === false ? { disable_parallel_tool_use: true } : {}) },
        }
      : {}),
    ...(format?.type === "json_schema" && format.json_schema?.schema
      ? { output_config: { format: { type: "json_schema", schema: anthropicSchema(format.json_schema.schema) } } }
      : {}),
    ...(stop.length ? { stop_sequences: stop.map(String) } : {}),
    ...(options.thinking ? { thinking: { type: options.thinking } } : {}),
    ...(options.cache ? { cache_control: { type: "ephemeral" } } : {}),
  };
}

const FINISH: Record<string, string> = {
  end_turn: "stop",
  stop_sequence: "stop",
  pause_turn: "stop",
  max_tokens: "length",
  tool_use: "tool_calls",
  refusal: "content_filter",
};
const finishReason = (reason: unknown) => FINISH[String(reason)] ?? "stop";
interface Counts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
const openaiUsage = (u: Counts) => ({
  prompt_tokens: u.input + u.cacheRead + u.cacheWrite,
  completion_tokens: u.output,
  total_tokens: u.input + u.cacheRead + u.cacheWrite + u.output,
  ...(u.cacheRead ? { prompt_tokens_details: { cached_tokens: u.cacheRead } } : {}),
});
const readCounts = (usage: unknown, into: Counts) => {
  const u = (usage ?? {}) as Record<string, unknown>;
  const n = (key: string) => (typeof u[key] === "number" && Number.isFinite(u[key]) ? (u[key] as number) : undefined);
  into.input = n("input_tokens") ?? into.input;
  into.output = n("output_tokens") ?? into.output;
  into.cacheRead = n("cache_read_input_tokens") ?? into.cacheRead;
  into.cacheWrite = n("cache_creation_input_tokens") ?? into.cacheWrite;
};

export function fromAnthropicMessage(data: Json, model: string): Json {
  const blocks = Array.isArray(data.content) ? (data.content as Block[]) : [];
  const said = blocks
    .filter((block) => block.type === "text")
    .map((block) => String(block.text ?? ""))
    .join("");
  const calls = blocks
    .filter((block) => block.type === "tool_use")
    .map((block) => ({
      id: String(block.id),
      type: "function",
      function: { name: String(block.name), arguments: JSON.stringify(block.input ?? {}) },
    }));
  const counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  readCounts(data.usage, counts);
  return {
    id: data.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: said || null, ...(calls.length ? { tool_calls: calls } : {}) },
        finish_reason: finishReason(data.stop_reason),
      },
    ],
    usage: openaiUsage(counts),
  };
}

/* Anthropic server-sent events to Chat Completions chunks; a JSON answer to one completion. */
export function fromAnthropicStream(model: string, streamed: boolean): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const created = Math.floor(Date.now() / 1000);
  const counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const tools = new Map<number, number>();
  let id = "";
  let buffered = "";
  const chunk = (payload: Json) => encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
  const delta = (value: Json, finish: string | null = null) =>
    chunk({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: value, finish_reason: finish }],
    });
  const event = (data: Json, out: TransformStreamDefaultController<Uint8Array>) => {
    const block = (data.content_block ?? {}) as Block;
    const change = (data.delta ?? {}) as Json;
    if (data.type === "message_start") {
      const message = (data.message ?? {}) as Json;
      id = String(message.id ?? "");
      readCounts(message.usage, counts);
      out.enqueue(delta({ role: "assistant", content: "" }));
    } else if (data.type === "content_block_start" && block.type === "tool_use") {
      const index = tools.size;
      tools.set(Number(data.index), index);
      out.enqueue(
        delta({
          tool_calls: [{ index, id: String(block.id), type: "function", function: { name: String(block.name), arguments: "" } }],
        }),
      );
    } else if (data.type === "content_block_start" && block.type === "text" && block.text)
      out.enqueue(delta({ content: String(block.text) }));
    else if (data.type === "content_block_delta" && change.type === "text_delta" && change.text)
      out.enqueue(delta({ content: String(change.text) }));
    else if (data.type === "content_block_delta" && change.type === "input_json_delta") {
      const index = tools.get(Number(data.index));
      if (index !== undefined && change.partial_json)
        out.enqueue(delta({ tool_calls: [{ index, function: { arguments: String(change.partial_json) } }] }));
    } else if (data.type === "message_delta") {
      readCounts(data.usage, counts);
      if (change.stop_reason) out.enqueue(delta({}, finishReason(change.stop_reason)));
    } else if (data.type === "message_stop") {
      out.enqueue(chunk({ id, object: "chat.completion.chunk", created, model, choices: [], usage: openaiUsage(counts) }));
      out.enqueue(encoder.encode("data: [DONE]\n\n"));
    } else if (data.type === "error") out.enqueue(chunk({ error: data.error ?? { message: "The model request failed." } }));
  };
  const lines = (out: TransformStreamDefaultController<Uint8Array>, final: boolean) => {
    const parts = buffered.split("\n");
    buffered = final ? "" : (parts.pop() ?? "");
    for (const line of parts) {
      if (!line.startsWith("data:")) continue;
      try {
        event(JSON.parse(line.slice(5).trim()) as Json, out);
      } catch {
        /* not JSON: ignore */
      }
    }
  };
  return new TransformStream({
    transform(bytes, out) {
      buffered += decoder.decode(bytes, { stream: true });
      if (streamed) lines(out, false);
    },
    flush(out) {
      buffered += decoder.decode();
      if (streamed) return lines(out, true);
      try {
        out.enqueue(encoder.encode(JSON.stringify(fromAnthropicMessage(JSON.parse(buffered) as Json, model))));
      } catch {
        out.enqueue(encoder.encode(buffered));
      }
    },
  });
}
