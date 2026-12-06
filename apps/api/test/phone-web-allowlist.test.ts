import { contracts } from "@veltic/shared";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { phoneWebOperations } from "../src/authorization.ts";

const web = path.resolve(import.meta.dirname, "../../web/src");

/* Mixed desktop/phone modules are scanned by declaration: importing useHosts does not
   authorize host pairing, and importing useSessions does not authorize revokeOthers.
   ModelPicker's phone prop disables provider-key queries and connecting accounts;
   AskThread's phone context bypasses DesktopSuggestions and its useAttention queries. */
const sharedSources: Record<string, readonly string[] | null> = {
  "lib/session.ts": null,
  "lib/prefs.ts": null,
  "lib/ui.tsx": null,
  "lib/limit-input.tsx": null,
  "shell/account-menu.tsx": ["applyTheme", "ThemeIcon"],
  "areas/agents/hooks.ts": [
    "body",
    "useWorkspace",
    "useEvents",
    "useChanges",
    "refreshWorkspace",
    "useAgentMutation",
    "markWorkspaceEventUpdates",
  ],
  "areas/agents/diff.tsx": null,
  "areas/agents/start/choices.ts": ["agentDefaults", "defaultChoice", "hosted", "orgDefaults", "policyKey"],
  "areas/agents/start/model-picker.tsx": null,
  "areas/agents/start/prompt-field.tsx": null,
  "areas/agents/workspace/conversation-step.tsx": null,
  "areas/agents/workspace/conversation-steps.ts": null,
  "areas/agents/workspace/question-answers.tsx": null,
  "areas/agents/workspace/tool-activity.tsx": null,
  "areas/ask/panel.tsx": null,
  "areas/ask/plan.tsx": null,
  "areas/ask/open.tsx": null,
  "areas/ask/text.tsx": null,
  "areas/desks/delivery-data.ts": [
    "useDeskDeliveryPreferences",
    "useUpdateDeskDeliveryPreferences",
    "useSubscribePush",
  ],
  "areas/settings/host-compute.tsx": ["useHosts"],
  "areas/settings/push.ts": null,
  "areas/settings/sessions-data.ts": ["useSessions", "useRevokeSession"],
  "areas/secrets/question.tsx": ["isKeysQuestion"],
  "areas/secrets/redaction.tsx": null,
  "areas/realtime/data.ts": null,
};

async function companionFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((entry) => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) return companionFiles(file);
        return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [file] : [];
      }),
    )
  ).flat();
}

function declarations(file: string, source: string, names: readonly string[]) {
  const starts = [
    ...source.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function|const|let|type|interface|class)\s+(\w+)/gm),
  ];
  const found = new Map<string, string>();
  for (const [index, start] of starts.entries())
    found.set(start[1]!, source.slice(start.index, starts[index + 1]?.index ?? source.length));
  for (const name of names) expect(found.has(name), `${file} must still export/declare ${name}`).toBe(true);
  return names.map((name) => found.get(name)!).join("\n");
}

async function phoneOperations() {
  const files = await companionFiles(path.join(web, "areas/companion"));
  const direct = await Promise.all(files.map((file) => readFile(file, "utf8")));
  const shared = await Promise.all(
    Object.entries(sharedSources).map(async ([file, names]) => {
      const source = await readFile(path.join(web, file), "utf8");
      return names ? declarations(file, source, names) : source;
    }),
  );
  const used = new Set<string>();
  for (const source of [...direct, ...shared]) {
    // queryKey/pathKey and getQueryData only inspect the cache and do not call an operation.
    for (const match of source.matchAll(
      /\btrpc(?:Client)?\.([A-Za-z]+)\.([A-Za-z]+)\.(?:queryOptions|mutationOptions|query|mutate|subscribe)\b/g,
    ))
      used.add(`${match[1]}.${match[2]}`);
    for (const match of source.matchAll(/\buseAgentMutation\("([A-Za-z]+)"/g)) used.add(`agents.${match[1]}`);
  }
  // Ask's only computed procedure dispatch follows the pause/resume switch cases.
  const plan = await readFile(path.join(web, "areas/ask/plan.tsx"), "utf8");
  const dispatches = [...plan.matchAll(/((?:\s*case "\w+":\s*)+)await trpcClient\.agents\[plan\.kind\]\.mutate/g)];
  expect(dispatches).toHaveLength(1);
  for (const dispatch of dispatches)
    for (const match of dispatch[1]!.matchAll(/case "(\w+)":/g)) used.add(`agents.${match[1]}`);
  return used;
}

it("allows every operation the phone web app and its shared components call", async () => {
  const used = await phoneOperations();
  // Realtime is a separately authorized subscription, rather than a registered operation.
  expect(used.delete("realtime.events")).toBe(true);
  const byProcedure = new Map(Object.values(contracts).map((contract) => [contract.name, contract.name]));
  expect([...used].filter((procedure) => !byProcedure.has(procedure))).toEqual([]);
  expect(used.size).toBeGreaterThan(25);
  expect([...used].filter((procedure) => !phoneWebOperations.has(byProcedure.get(procedure)!))).toEqual([]);
});
