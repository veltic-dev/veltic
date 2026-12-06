import { afterEach, expect, it } from "vitest";
import type { Me } from "@veltic/shared";
import { queryClient, trpc } from "../../../lib/api.ts";
import { connection, costRows, defaultChoice, pickerItems, via } from "./choices.ts";

const runtime = {
  mode: "live" as const,
  codingTools: ["claude", "codex", "grok", "muse"],
  model: "DeepSeek V4.1 Flash",
  inputPrice: 0.3,
  outputPrice: 1.2,
  managedModels: true,
};
afterEach(() => queryClient.clear());

it("ignores simulated connections when choosing a live default and offers Codex without connecting settings", () => {
  queryClient.setQueryData(trpc.account.me.queryKey({}), { runtime } as Me);
  const prefs = {
    aiConnections: { claude: { status: "connected", label: "Sample connection" } },
  };
  expect(defaultChoice(prefs).source).toBe("veltic");
  expect(connection(prefs, "codex").status).toBe("workspace");
  const items = pickerItems(prefs, "Codex", "all");
  expect(items.groups.flatMap((group) => group.options).some((option) => option.source === "codex")).toBe(true);
  expect(items.connect).toEqual([]);
});

it("honors an explicitly saved coding tool default with workspace sign-in", () => {
  queryClient.setQueryData(trpc.account.me.queryKey({}), { runtime } as Me);
  const choice = { source: "codex", model: "GPT-6 Astra" };
  expect(defaultChoice({ aiDefault: choice })).toEqual(choice);
  expect(via({}, choice)).toBe("Codex · sign in inside the workspace");
});

it("shows the selected model price and explains unsupported managed choices", () => {
  queryClient.setQueryData(trpc.account.me.queryKey({}), { runtime } as Me);
  const choice = { source: "veltic", model: "GPT-6 Astra" };
  expect(via({}, choice)).toBe("Veltic AI · $10 · $50 per M tokens");
  expect(costRows(choice, 10)[0]).toEqual(["Model", "$10 · $50 per M tokens", "Veltic AI, input · output"]);
  const options = pickerItems({}, "GPT-6 Astra", "all", true).groups.flatMap((group) => group.options);
  expect(options.find((option) => option.source === "veltic")?.unavailable).toBe("Not available through Veltic AI");
  expect(options.find((option) => option.source === "openai")?.unavailable).toBeUndefined();
  expect(via({}, { source: "codex", model: "GPT-6 Astra" })).toBe("Codex · sign in inside the workspace");
});

it("defaults to the provider key chosen at setup and lists only models it can run", () => {
  queryClient.setQueryData(trpc.account.me.queryKey({}), { runtime: { ...runtime, managedModels: false } } as Me);
  queryClient.setQueryData(trpc.settings.providerKeys.queryKey({}), {
    personal: [],
    organization: [],
    canManageOrganization: true,
    availableProviders: ["anthropic"],
  });
  expect(defaultChoice({})).toEqual({ source: "anthropic", model: "Claude Sonnet 5.5" });
  expect(connection({}, "veltic").status).toBe("disconnected");
  const options = pickerItems({}, "", "all", true).groups.flatMap((group) => group.options);
  expect(options.some((option) => option.source === "veltic" || option.source === "openai")).toBe(false);
  expect(options.some((option) => option.unavailable)).toBe(false);
  expect(options.filter((option) => option.source === "anthropic").map((option) => option.model)).toContain(
    "Claude Haiku 5.5",
  );
  expect(options.some((option) => option.source === "claude")).toBe(true);
});

it("defaults an official-CLIs-only server to Claude Code once its keys have loaded", () => {
  queryClient.setQueryData(trpc.account.me.queryKey({}), { runtime: { ...runtime, managedModels: false } } as Me);
  expect(defaultChoice({})).toEqual({ source: "", model: "" });
  queryClient.setQueryData(trpc.settings.providerKeys.queryKey({}), {
    personal: [],
    organization: [],
    canManageOrganization: true,
    availableProviders: [],
  });
  expect(defaultChoice({})).toEqual({ source: "claude", model: "Claude Sonnet 5.5" });
});
