import { AsyncLocalStorage } from "node:async_hooks";
import type { AnyTextAdapter, TextOptions } from "@tanstack/ai";
import { GatewayRequestError, type ChatResult, type GatewayProgress, type MeteredUsage } from "@veltic/gateway";
import { traceModelCall } from "./telemetry.ts";

type StreamIterator = ReturnType<ReturnType<AnyTextAdapter["chatStream"]>[typeof Symbol.asyncIterator]>;

export function tanstackTelemetry(input: { usage: () => MeteredUsage | undefined; budgetUsd: () => number }) {
  let progress: ((event: GatewayProgress) => void | Promise<void>) | undefined;
  const request = (options: TextOptions, previousUsage?: MeteredUsage) => ({
    messages: [
      ...(options.systemPrompts ?? []).map((prompt) => ({
        role: "system",
        content: typeof prompt === "string" ? prompt : prompt.content,
      })),
      ...options.messages,
    ],
    maxTokens: Number(options.modelOptions?.max_tokens ?? 8192),
    maxCostUsd: input.budgetUsd(),
    onProgress: undefined as ((event: GatewayProgress) => void | Promise<void>) | undefined,
    recordedUsage: () => (input.usage() === previousUsage ? undefined : input.usage()),
  });
  const response = (text: string, model: string, previousUsage?: MeteredUsage, finishReason = "stop"): ChatResult => {
    const usage = input.usage() === previousUsage ? undefined : input.usage();
    return {
      message: { role: "assistant", content: text },
      usage: {
        prompt: (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0),
        completion: usage?.output ?? 0,
        cacheRead: usage?.cacheRead ?? 0,
      },
      costUsd: usage?.costUsd ?? 0,
      served: usage?.served ?? model,
      deployment: usage?.deployment ?? "",
      finishReason,
    };
  };
  return {
    onProgress: (event: GatewayProgress) => progress?.(event),
    wrap: (adapter: AnyTextAdapter) => {
      const structured = adapter.structuredOutput.bind(adapter);
      adapter.structuredOutput = async (options) => {
        const previousUsage = input.usage();
        const result = await traceModelCall(request(options.chatOptions, previousUsage), async (patched) => {
          progress = patched.onProgress;
          try {
            const value = await structured(options);
            return { ...response(value.rawText, options.chatOptions.model, previousUsage), data: value };
          } finally {
            progress = undefined;
          }
        });
        return result.data!;
      };
      // Structured finalization must use the instrumented method above too.
      adapter.structuredOutputStream = undefined;
      const stream = adapter.chatStream.bind(adapter);
      adapter.chatStream = async function* (options) {
        const previousUsage = input.usage();
        const ready = Promise.withResolvers<ReturnType<typeof AsyncLocalStorage.snapshot>>();
        const finished = Promise.withResolvers<ChatResult>();
        const traced = traceModelCall(request(options, previousUsage), (patched) => {
          progress = patched.onProgress;
          ready.resolve(AsyncLocalStorage.snapshot());
          return finished.promise;
        });
        void traced.catch(ready.reject);
        const resume = await ready.promise;
        let iterator: StreamIterator | undefined;
        let text = "";
        let finishReason = "stop";
        let completed = false;
        let failure: unknown;
        try {
          iterator = resume(() => stream(options)[Symbol.asyncIterator]());
          for (;;) {
            const next = await resume(() => iterator!.next());
            if (next.done) break;
            const chunk = next.value;
            if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta;
            if (chunk.type === "RUN_FINISHED") {
              finishReason = chunk.finishReason ?? "stop";
              completed = true;
              finished.resolve(response(text, options.model, previousUsage, finishReason));
              await traced;
            }
            if (chunk.type === "RUN_ERROR") {
              failure = new GatewayRequestError("Model stream failed.", Boolean(text));
            }
            yield chunk;
          }
          if (!completed)
            throw failure ?? new GatewayRequestError("Model stream ended without a result.", Boolean(text));
          await traced;
        } catch (error) {
          failure = error;
          throw error;
        } finally {
          try {
            await resume(() => iterator?.return?.());
          } finally {
            if (!completed)
              finished.reject(failure ?? new GatewayRequestError("Model stream interrupted.", Boolean(text)));
            await traced.catch(() => {});
            progress = undefined;
          }
        }
      };
      return adapter;
    },
  };
}
