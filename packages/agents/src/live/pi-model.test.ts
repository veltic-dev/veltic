import { describe, expect, it } from "vitest";
import { PI_AGENT_MODELS } from "@veltic/shared";
import { getModels } from "@earendil-works/pi-ai/compat";
import { workspacePiModel } from "./pi-model.ts";

describe("workspace model routing", () => {
  for (const [source, models] of Object.entries(PI_AGENT_MODELS)) {
    it(`serves every ${source} choice from pi's installed catalog`, () => {
      for (const [name, selected] of Object.entries(models)) {
        const base = getModels(selected.provider).find((model) => model.id === selected.id);
        expect(base, `${source}: ${name}`).toBeDefined();
        expect(base?.api).toBe(selected.api);
        expect(base?.cost).toEqual(selected.cost);
        const model = workspacePiModel(source, name, "http://gateway/gateway/");
        expect(model.id).toBe(selected.id);
        expect(model.provider).toBe(selected.provider);
        expect(model.baseUrl).toContain(`http://gateway/gateway/${selected.provider}`);
        expect(model.thinkingLevelMap).toEqual(base?.thinkingLevelMap);
      }
    });
  }

  it.each([
    ["anthropic", "Claude Sonnet 5.5", "/anthropic"],
    ["openai", "GPT-6.1 Sol", "/openai/v1"],
    ["google", "Gemini 3.1 Pro", "/google/v1beta"],
    ["openrouter", "Claude Sonnet 5.5", "/openrouter"],
    ["openrouter", "GPT-6.1 Sol", "/openrouter/v1"],
    ["veltic", "GLM-5.3", "/fireworks/v1"],
  ])("rewrites %s's native API base URL", (source, name, suffix) => {
    expect(workspacePiModel(source, name, "http://gateway/gateway").baseUrl).toBe(`http://gateway/gateway${suffix}`);
  });

  it("refuses unavailable model/source pairs without substituting a model", () => {
    expect(() => workspacePiModel("veltic", "Claude Sonnet 5.5", "http://gateway/gateway")).toThrow("not available");
    expect(() => workspacePiModel("openai", "Claude Sonnet 5.5", "http://gateway/gateway")).toThrow("not available");
  });
});
