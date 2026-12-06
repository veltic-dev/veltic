import { describe, expect, it } from "vitest";
import { defaultAgentChoice } from "./default-agent-choice.ts";
import { SOURCES } from "./catalog/models.ts";

describe("default model selection shared by web and external clients", () => {
  it("keeps a connected coding tool available as a mock fallback", () => {
    const model = SOURCES.codex!.models[0]!;
    expect(
      defaultAgentChoice({ aiConnections: { codex: { status: "connected" } } }, model, {
        kindsOff: ["managed"],
        labsOff: [],
      }),
    ).toEqual({ source: "codex", model });
  });
  it("does not silently replace an unavailable saved default", () => {
    expect(defaultAgentChoice({ aiDefault: { source: "retired-provider", model: "retired" } }, "GPT-6 Astra")).toEqual({
      source: "",
      model: "",
    });
  });
  it("keeps hosted subscription sign-in on the official coding tool", () => {
    const model = SOURCES.codex!.models[0]!;
    expect(defaultAgentChoice({ aiDefault: { source: "codex", model } }, "GPT-6 Astra", undefined, true)).toEqual({
      source: "codex",
      model,
    });
  });
  it("retains an explicit API source in live mode", () => {
    const preferred = { source: "anthropic", model: "Claude Sonnet 5.5" };
    expect(defaultAgentChoice({ aiDefault: preferred }, "GPT-6 Astra", undefined, true)).toEqual(preferred);
  });
  it("uses an actual Fireworks model for an unconfigured live default", () => {
    expect(defaultAgentChoice({}, "", undefined, true)).toEqual({ source: "veltic", model: "DeepSeek V4.1 Flash" });
  });
  it("blocks an explicit model the chosen live route cannot serve", () => {
    expect(
      defaultAgentChoice({ aiDefault: { source: "veltic", model: "GPT-6 Astra" } }, "GPT-6 Astra", undefined, true),
    ).toEqual({ source: "", model: "" });
  });
  it("keeps an unavailable project default blocked in live mode", () => {
    expect(defaultAgentChoice({}, "GPT-6 Astra", undefined, true)).toEqual({ source: "", model: "" });
  });
});

describe("live defaults follow the configured keys", () => {
  const none = { managed: false, providers: [] };
  it("keeps Veltic AI when the operator manages a Fireworks key", () => {
    expect(defaultAgentChoice({}, "DeepSeek V4.1 Flash", undefined, true, { managed: true, providers: [] })).toEqual({
      source: "veltic",
      model: "DeepSeek V4.1 Flash",
    });
  });
  it("uses the key chosen at setup instead of an unreachable Veltic AI default", () => {
    expect(
      defaultAgentChoice({}, "DeepSeek V4.1 Flash", undefined, true, { managed: false, providers: ["anthropic"] }),
    ).toEqual({ source: "anthropic", model: "Claude Sonnet 5.5" });
    expect(
      defaultAgentChoice({}, "DeepSeek V4.1 Flash", undefined, true, { managed: false, providers: ["openai"] }),
    ).toEqual({ source: "openai", model: "GPT-6.1 Sol" });
    expect(
      defaultAgentChoice({}, "DeepSeek V4.1 Flash", undefined, true, { managed: false, providers: ["openrouter"] }),
    ).toEqual({ source: "openrouter", model: "DeepSeek V4.1 Flash" });
  });
  it("serves a project's model through whichever configured provider has it", () => {
    expect(defaultAgentChoice({}, "GPT-6 Astra", undefined, true, { managed: true, providers: ["openai"] })).toEqual({
      source: "openai",
      model: "GPT-6 Astra",
    });
  });
  it("defaults an official-CLIs-only instance to Claude Code", () => {
    expect(defaultAgentChoice({}, "DeepSeek V4.1 Flash", undefined, true, none)).toEqual({
      source: "claude",
      model: "Claude Sonnet 5.5",
    });
  });
  it("respects the organization's policy and never replaces a saved default that cannot run", () => {
    expect(
      defaultAgentChoice({}, "DeepSeek V4.1 Flash", { kindsOff: ["tool"], labsOff: [] }, true, none),
    ).toEqual({ source: "", model: "" });
    expect(
      defaultAgentChoice(
        { aiDefault: { source: "veltic", model: "DeepSeek V4.1 Flash" } },
        "",
        undefined,
        true,
        { managed: false, providers: ["anthropic"] },
      ),
    ).toEqual({ source: "", model: "" });
  });
});
