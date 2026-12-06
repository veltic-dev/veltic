import { expect, it } from "vitest";
import { contracts } from "../contracts/index.ts";
import { newProjectInput, npRepositoryProjectName } from "./projects.ts";

it("suggests a project name from a shared repository prefix or the shortest repository", () => {
  expect(npRepositoryProjectName(["Larkspur/siftly", "Larkspur/siftly-web"])).toBe("Siftly");
  expect(npRepositoryProjectName(["org/my-app-api", "org/my-app-web"])).toBe("My App");
  expect(npRepositoryProjectName(["org/car", "org/cart"])).toBe("Car");
  expect(npRepositoryProjectName(["org/web-client", "org/api"])).toBe("Api");
  expect(npRepositoryProjectName(["org/one_repository"])).toBe("One Repository");
  expect(npRepositoryProjectName([])).toBe("");
});

const project = { name: "Siftly", prompt: "", preset: "repo", source: "veltic", model: "GPT-6 Astra" };
it("accepts several GitHub repositories and the legacy single remote", () => {
  expect(
    newProjectInput.parse({ ...project, remotes: ["Larkspur/siftly", "Larkspur/siftly-web"] }).remotes,
  ).toHaveLength(2);
  expect(newProjectInput.parse({ ...project, remote: "Larkspur/siftly" }).remote).toBe("Larkspur/siftly");
  expect(newProjectInput.parse({ ...project, prompt: "https://github.com/Larkspur/siftly" }).remotes).toEqual([]);
});
it("rejects duplicate, missing, invalid or more than ten repositories", () => {
  for (const remotes of [
    [],
    ["invalid"],
    ["org/app", "ORG/APP"],
    Array.from({ length: 11 }, (_, n) => `org/repo-${n}`),
  ]) {
    expect(newProjectInput.safeParse({ ...project, remotes }).success).toBe(false);
  }
  const input = { projectId: "00000000-0000-4000-8000-000000000000", idempotencyKey: "test-import" };
  expect(contracts.importRepos.input.safeParse({ ...input, remotes: ["org/app", "ORG/APP"] }).success).toBe(false);
  expect(contracts.importRepos.input.safeParse({ ...input, remotes: [] }).success).toBe(false);
});
