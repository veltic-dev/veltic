import type { Db } from "@veltic/db";
import type { WorkspaceBody } from "@veltic/shared";
import { describe, expect, it, vi } from "vitest";
import type { Row } from "../store.ts";
import { velticNotes } from "./cli/specs.ts";
import { REQUEST_HANDLING_INSTRUCTIONS, systemPrompt, velticPrompt } from "./prompt.ts";

vi.mock("../store.ts", () => ({ projectRepos: async () => [] }));
vi.mock("./app-setup.ts", () => ({ appSetupInstructions: async () => "" }));
vi.mock("./secrets.ts", () => ({
  secretInstructions: () => "",
  workspaceSecretInstructions: async () => "",
}));

const body: WorkspaceBody = {
  repos: [],
  branch: "private",
  collaborators: [],
  progress: "",
  files: {},
  terminals: [],
  usage: { limit: 10, model: 0, compute: 0 },
};

describe("inferred request handling", () => {
  it("gives pi, the legacy loop and official CLIs the same approval and read-only rules", async () => {
    const db = {
      select: () => ({ from: () => ({ where: async () => [{ name: "App" }] }) }),
    } as unknown as Db;
    const prompts = [
      await velticPrompt(db, { name: "Builder", body } as Row),
      systemPrompt({ agentName: "Builder", projectName: "App", repos: [], body }),
      velticNotes(),
    ];
    for (const prompt of prompts) {
      expect(prompt).toContain(REQUEST_HANDLING_INSTRUCTIONS);
      expect(prompt).toContain("For a question or explanation, answer from what you can read");
      expect(prompt).toContain("without changing files or starting apps");
      expect(prompt).toContain("For a clear, small change, do it");
      expect(prompt).toContain("about five or more steps");
      expect(prompt).toContain("first write the plan with the plan tool");
      expect(prompt).toContain('ask_user: "Ready to go ahead?", with options ["Go ahead", "Change the plan"]');
      expect(prompt).toContain("change nothing until the owner answers with approval");
      expect(prompt).toContain('"just plan", "don\'t change anything" or "only discuss"');
      expect(prompt).not.toContain("for any request with three or more steps");
    }
  });
});
