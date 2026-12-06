import { z } from "zod";
import { id } from "./common.ts";
import { organizationRole } from "./authorization.ts";
import { companionProject } from "./companion.ts";
import { prefs } from "./prefs.ts";

export const person = z.object({ id: z.string(), name: z.string(), email: z.email(), initials: z.string() });
export const me = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.email(),
  accountId: id,
  accountName: z.string(),
  accountSlug: z.string(),
  /* The organisation's identity for its mark in the breadcrumb (accounts.settings.identity). */
  accountMark: z.object({ color: z.string(), icon: z.string(), image: z.string() }),
  role: organizationRole,
  guest: z.boolean(),
  phoneOnly: z.boolean(),
  prefs,
  prefsRevision: z.number().int(),
  people: z.array(person),
  // Native companion
  projects: z.array(companionProject),
  /* Dogfood flow: the active server determines which execution choices are real. */
  runtime: z
    .object({
      mode: z.enum(["mock", "live"]),
      codingTools: z.array(z.string()),
      model: z.string(),
      inputPrice: z.number(),
      outputPrice: z.number(),
      /* The operator configured a managed Fireworks key, so Veltic AI runs without a member key. */
      managedModels: z.boolean().optional(),
    })
    .optional(),
});
export type Person = z.infer<typeof person>;
export type Me = z.infer<typeof me>;
export const prefsUpdate = z.object({ prefs, revision: z.number().int() });
