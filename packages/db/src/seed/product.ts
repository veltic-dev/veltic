import { randomUUID } from "node:crypto";
import { automationNext, productAgentSettings } from "@veltic/shared";
import type { Executor } from "../client.ts";
import * as s from "../schema/index.ts";
import type { World } from "./world.ts";

export async function seedProduct(db: Executor, world: World) {
  const projectId = world.project("lumen");
  const accountId = world.accountId;
  const now = Date.now();
  const nextRunAt = automationNext(
    { kind: "schedule", every: "monday", time: "09:00", tz: "Europe/Warsaw" },
    new Date(now),
  );
  const serviceUserId = "product-lumen-walkthrough";
  await db
    .insert(s.user)
    .values({ id: serviceUserId, name: "Preview Walkthrough", email: "lumen-walkthrough@service.veltic.invalid" });
  const settings = productAgentSettings.parse({
    cadence: "weekly",
    dayOfWeek: 1,
    time: "09:00",
    timezone: "Europe/Warsaw",
    perRun: 1,
    monthlyCap: 10,
    journeys: [
      { name: "Sign up", path: "/", steps: ["Open sign up", "Enter an email address", "Continue to the dashboard"] },
    ],
    personas: ["Phone 390 px", "Keyboard only"],
  });
  const [agent] = await db
    .insert(s.productAgents)
    .values({
      accountId,
      projectId,
      serviceUserId,
      name: "Preview Walkthrough",
      kind: "walkthrough",
      settings,
      nextRunAt,
    })
    .returning();
  const [run] = await db
    .insert(s.productAgentRuns)
    .values({
      accountId,
      projectId,
      agentId: agent!.id,
      scheduledFor: new Date(now - 2 * 3600_000),
      settings,
      status: "succeeded",
      costUsd: 0.42,
      summary: "4 suggestions from a scripted walkthrough. Screenshots are placeholders.",
      completedAt: new Date(now - 110 * 60_000),
    })
    .returning();
  const shotIds = ["lumen-walkthrough-phone", "lumen-walkthrough-desktop"];
  for (const [i, width] of [390, 1280].entries()) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="800" viewBox="0 0 ${width} 800"><rect width="100%" height="100%" fill="Canvas"/><g font-family="sans-serif" fill="CanvasText"><text x="24" y="48" font-size="18">Lumen · Sign up</text><text x="24" y="84" font-size="14">Scripted walkthrough fixture</text><rect x="24" y="126" width="${Math.min(320, width - 48)}" height="52" rx="6" fill="none" stroke="CanvasText"/><text x="40" y="158" font-size="14">Your email</text><rect x="24" y="196" width="${Math.min(320, width - 48)}" height="44" rx="6" fill="none" stroke="CanvasText"/><text x="40" y="224" font-size="14">Continue</text><text x="24" y="310" font-size="14">${width} px · step 3</text><text x="24" y="342" font-size="12">Mock screenshot placeholder</text></g></svg>`;
    await db
      .insert(s.productShots)
      .values({
        id: shotIds[i]!,
        accountId,
        projectId,
        runId: run!.id,
        path: "/",
        viewport: width,
        mimeType: "image/svg+xml",
        data: Buffer.from(svg).toString("base64"),
      });
  }
  const common = {
    accountId,
    projectId,
    agentId: agent!.id,
    confidence: 0.94,
    checkDate: new Date(now + 7 * 86400_000),
    createdAt: new Date(now - 2 * 3600_000),
  };
  const suggestions = [
    {
      fingerprint: "seed:signup-submit",
      title: "Sign up stops after submitting an email",
      problem: "The Continue button leaves people on the sign-up form with no confirmation or next step.",
      severity: "p0" as const,
      evidence: [
        {
          kind: "screenshot" as const,
          shotId: shotIds[0],
          path: "/",
          note: "Sign up · step 3 · Mock screenshot placeholder",
        },
        {
          kind: "code" as const,
          path: "src/app.tsx:24",
          note: "Scripted fixture: the submit action does not complete the journey.",
        },
      ],
      proposedChange: "Show a clear confirmation and continue to the dashboard after sign up.",
      predictedMetric: "Sign-up journey completes on phone and desktop",
    },
    {
      fingerprint: "seed:phone-primary",
      title: "The primary action clips on phones",
      problem: "At 390 px the primary action extends beyond the screen, clipping its label and focus ring.",
      severity: "p1" as const,
      evidence: [
        {
          kind: "screenshot" as const,
          shotId: shotIds[0],
          path: "/",
          note: "Sign up · step 3 · Mock screenshot placeholder",
        },
        {
          kind: "screenshot" as const,
          shotId: shotIds[1],
          path: "/",
          note: "Sign up · step 3 · Mock screenshot placeholder",
        },
        { kind: "metric" as const, note: "Horizontal overflow: 28 px → 0 px (predicted, scripted fixture)" },
      ],
      proposedChange: "Let the action row wrap and keep its button inside the available width.",
      predictedMetric: "Horizontal overflow: 28 px → 0 px at 390 px",
    },
    {
      fingerprint: "seed:keyboard-return",
      title: "Return focus after closing a dialog",
      problem: "Keyboard users lose their place after dismissing a dashboard dialog.",
      severity: "p2" as const,
      evidence: [
        {
          kind: "code" as const,
          path: "src/app.tsx:48",
          note: "Scripted fixture: focus moves to the document after the dialog closes.",
        },
      ],
      proposedChange: "Restore focus to the control that opened the dialog.",
      predictedMetric: "Keyboard-only journey completes without losing focus",
    },
    {
      fingerprint: "seed:empty-dashboard",
      title: "Make the first dashboard action clearer",
      problem: "A new workspace shows an empty dashboard without explaining how to add its first event.",
      severity: "p2" as const,
      confidence: 0.68,
      evidence: [{ kind: "metric" as const, note: "First event: 0 → 1 (predicted, scripted fixture)" }],
      proposedChange: "Add a short empty state with a link to the first event setup.",
      predictedMetric: "A first-time user can add an event without help",
    },
  ];
  await db.insert(s.productSuggestions).values(suggestions.map((finding) => ({ ...common, ...finding })));
  const [fixed] = await db
    .insert(s.productSuggestions)
    .values({
      ...common,
      fingerprint: "seed:workspace-switcher",
      title: "Keep the workspace switcher reachable",
      problem: "The workspace switcher was hard to reach from the dashboard.",
      severity: "p2",
      evidence: [
        {
          kind: "code",
          path: "src/app.tsx:12",
          note: "Scripted fixture: the workspace switcher is now available from the header.",
        },
      ],
      proposedChange: "Keep the switcher in the header.",
      predictedMetric: "Workspace switch completes with the keyboard",
      status: "accepted",
      taskId: world.taskIds.get("LUM-18"),
    })
    .returning();
  await db
    .insert(s.productImpactChecks)
    .values({
      accountId,
      projectId,
      suggestionId: fixed!.id,
      taskId: world.taskIds.get("LUM-18")!,
      shareId: randomUUID(),
      scheduledFor: new Date(now - 86400_000),
      verdict: "fixed",
    });
  await db
    .insert(s.productSuggestions)
    .values({
      ...common,
      fingerprint: "seed:welcome-tour",
      title: "Add a welcome tour",
      problem: "A first visit could explain every dashboard control.",
      severity: "p3",
      evidence: [{ kind: "code", path: "src/app.tsx:1", note: "Scripted fixture: first visit to the dashboard." }],
      proposedChange: "Add a guided tour.",
      predictedMetric: "New users understand the dashboard",
      status: "rejected",
      rejectReason: "Keep the first visit focused on adding an event.",
      revisitCondition: "Three more people ask for a tour",
    });
  await db.insert(s.productAgentMemory).values([
    {
      accountId,
      projectId,
      agentId: agent!.id,
      key: `run:${run!.id}`,
      value: {
        complete: true,
        fingerprints: suggestions.map((finding) => finding.fingerprint),
        suggestionFingerprints: suggestions.map((finding) => finding.fingerprint),
      },
    },
    {
      accountId,
      projectId,
      agentId: agent!.id,
      key: "rejected:seed:welcome-tour",
      value: {
        title: "Add a welcome tour",
        reason: "Keep the first visit focused on adding an event.",
        revisitCondition: "Three more people ask for a tour",
        evidence: [],
      },
    },
  ]);
}
