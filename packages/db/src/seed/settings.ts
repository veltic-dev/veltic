import { automationNext, type AutomationWhen } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Executor } from "../client.ts";
import { schedule } from "../jobs.ts";
import * as s from "../schema/index.ts";
import type { World } from "./world.ts";

/* Settings demo data from the mockups: organization settings and defaults, instruction layers
   with history (memory.js memSeed), Pawel's suggestions, a shared
   Lumen role and the auth-api automation with three past runs (automations.js auSeed). */
const DAY = 86_400_000;
const NAMES: Record<string, string> = { pawel: "Pawel", sarah: "Sarah" };

type Entry = [daysAgo: number, by: string, summary: string, rules: Array<[text: string, required?: boolean]>];

export async function seedSettings(db: Executor, world: World) {
  const { accountId, userId, project } = world;
  const now = Date.now();

  await db
    .update(s.accounts)
    .set({
      settings: {
        identity: { color: "slate", icon: "", image: "" },
        defaults: { model: "DeepSeek V4.1 Flash", limit: 10, mode: "build", idle: "keep" },
        models: { kindsOff: [], labsOff: [] },
        compute: {
          allowed: ["managed", "cloud", "machine"],
          // Demo fixtures contain many scripted workspaces. Production instances never seed.
          limits: {
            runningPerMember: 1000,
            runningPerOrganization: 10000,
            workspacesPerMember: 1000,
            startsPerMemberPerHour: 1000,
            startsPerOrganizationPerHour: 10000,
          },
        },
        billingEmail: "pawel@example.com",
        invitations: [],
      },
    })
    .where(eq(s.accounts.id, accountId));

  const layer = async (key: string, entries: Entry[], scope: { projectId?: string; owner?: string } = {}) => {
    const history = entries.map(([ago, by, summary, rules], i) => ({
      v: i + 1,
      at: new Date(now - ago * DAY).toISOString(),
      by: userId(by),
      byName: NAMES[by] ?? by,
      summary,
      rules: rules.map(([text, required]) => ({ text, ...(required ? { required: true } : {}) })),
    }));
    const current = history.at(-1)?.rules ?? [];
    await db.insert(s.instructionLayers).values({
      accountId,
      key,
      projectId: scope.projectId ?? null,
      ownerUserId: scope.owner ?? null,
      rules: current.map((r) => ({ id: randomUUID(), ...r })),
      history,
      revision: history.length,
    });
  };
  const org: Entry[3] = [
    ["Never commit secrets or credentials. Keep them in the workspace’s app setup.", true],
    ["Use pnpm for JavaScript projects. Do not use npm or yarn.", true],
    ["Write commit messages as conventional commits (feat:, fix:, docs:)."],
  ];
  await layer("org", [[6, "pawel", "Created with 3 rules", org]]);
  const lumen: Entry[3] = [
    ["Reuse the shared Button component in src/components/button.tsx."],
    ["Put before and after screenshots of UI changes in the review."],
  ];
  const lumenId = project("lumen");
  const ferrymanId = project("ferryman");
  await layer(
    `project:${lumenId}`,
    [
      [5, "pawel", "Created with 2 rules", lumen],
      [1, "sarah", "Added 1 rule", [...lumen, ["Use short imperative commit messages without prefixes."]]],
    ],
    { projectId: lumenId },
  );
  await layer(
    `project:${ferrymanId}`,
    [[4, "pawel", "Created with 1 rule", [["Run cargo fmt and cargo clippy before sharing changes."]]]],
    {
      projectId: ferrymanId,
    },
  );
  const pawel = userId("pawel");
  const sarah = userId("sarah");
  await layer(
    `personal:${pawel}`,
    [
      [
        3,
        "pawel",
        "Created with 2 rules",
        [
          ["Explain trade-offs in two or three sentences before large changes."],
          ["Prefer several small, reviewable changes over one large one."],
        ],
      ],
    ],
    { owner: pawel },
  );
  await layer(
    `personal:${pawel}:${lumenId}`,
    [[2, "pawel", "Created with 1 rule", [["Write UI copy in sentence case."]]]],
    {
      owner: pawel,
      projectId: lumenId,
    },
  );
  await layer(`personal:${sarah}`, [[2, "sarah", "Created with 1 rule", [["Keep webhook handlers idempotent."]]]], {
    owner: sarah,
  });

  const agent = (slug: string) => world.workspaceIds.get(slug);
  await db.insert(s.instructionSuggestions).values([
    {
      accountId,
      ownerUserId: pawel,
      projectId: lumenId,
      layer: `personal:${pawel}:${lumenId}`,
      text: "Add a test for every API change before sharing it.",
      why: "You asked for tests in 3 of your last 4 Lumen API changes.",
      evidence: [
        {
          label: "Your message to Auth API",
          quote: "add a test for the expired token case too",
          when: "Yesterday",
          agentId: agent("auth-api"),
        },
        {
          label: "Your review comment on LUM-17",
          quote: "Missing a test for the refresh route",
          when: "Tuesday",
          taskKey: "LUM-17",
          projectId: lumenId,
        },
        {
          label: "Your message to Email sign-in",
          quote: "please cover the error state with a test",
          when: "Today",
          agentId: agent("email-signin"),
        },
      ],
      createdAt: new Date(now - DAY),
    },
    {
      accountId,
      ownerUserId: pawel,
      projectId: null,
      layer: `personal:${pawel}`,
      text: "Ask before adding a new dependency.",
      why: "You removed a newly added package in 2 recent reviews.",
      evidence: [
        {
          label: "Your review of LUM-18",
          quote: "we don’t need date-fns just for this",
          when: "Last week",
          taskKey: "LUM-18",
          projectId: lumenId,
        },
        {
          label: "Your message to Replay timeline",
          quote: "drop the new charting library, use the existing one",
          when: "Monday",
          agentId: agent("bugnest-replay"),
        },
      ],
      createdAt: new Date(now - 2 * DAY),
    },
  ]);

  await db.insert(s.roles).values({
    accountId,
    ownerUserId: sarah,
    projectId: lumenId,
    body: {
      name: "Release captain",
      icon: "🚀",
      color: "amber",
      purpose: "Prepares release notes and checks what changed before a release.",
      model: { mode: "context" },
      rules: [
        { id: randomUUID(), text: "List every merged change since the last release." },
        { id: randomUUID(), text: "Group changes by what users notice." },
        { id: randomUUID(), text: "Flag anything that needs a migration note." },
      ],
      tools: ["github"],
      skills: ["release"],
      mode: "plan",
      limit: 5,
      target: "",
      from: null,
      v: 1,
      by: sarah,
    },
  });

  const authApi = agent("auth-api");
  if (authApi) {
    const when: AutomationWhen = { kind: "schedule", every: "weekdays", time: "09:00", tz: "Europe/Warsaw" };
    /* The last three weekday mornings before now. */
    const due: Date[] = [];
    for (
      let at = automationNext(when, new Date(now - 7 * DAY));
      at && at.getTime() < now;
      at = automationNext(when, at)
    )
      due.push(at);
    const past = due.slice(-3);
    const runs = [
      { outcome: "nothing", summary: "Nothing to do", cost: 0.18 },
      { outcome: "changes", summary: "1 test added for refresh-token reuse", cost: 0.42 },
      { outcome: "nothing", summary: "Nothing to do", cost: 0.16 },
    ].map((r, i) => ({
      ...r,
      id: `run-seed-${i + 1}`,
      n: 12 + i,
      at: (past[i] ?? new Date(now - (3 - i) * DAY)).toISOString(),
      kind: "schedule",
      cause: "Scheduled run",
      limit: 1,
      seen: true,
    }));
    const month = new Date(now);
    const nextRun = automationNext(when, new Date(now))?.toISOString() ?? null;
    const [row] = await db
      .insert(s.automations)
      .values({
        accountId,
        ownerUserId: pawel,
        workspaceId: authApi,
        body: {
          when,
          prompt:
            "Run the auth test suite against main and report any regression in token expiry or replay protection. Last run: {{last_run}}.",
          perRun: 1,
          cap: 20,
          report: "attention",
          status: "active",
          pauseReason: null,
          nextRun,
          spent: { [`${month.getUTCFullYear()}-${String(month.getUTCMonth() + 1).padStart(2, "0")}`]: 0.76 },
          runs,
        },
      })
      .returning();
    if (row && nextRun)
      await schedule(db, {
        accountId,
        kind: "settings.automationTick",
        payload: { automationId: row.id, due: nextRun },
        runAt: new Date(nextRun),
      });
  }
}
