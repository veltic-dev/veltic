import { z } from "zod";
import { me, prefsUpdate } from "../domain/account.ts";
import { revision } from "../domain/common.ts";
import { prefs } from "../domain/prefs.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const accountContracts = {
  me: query({
    name: "account.me",
    path: "/me",
    summary: "The signed-in developer, their account, preferences and the people in it",
    scope: "account",
    input: z.object({}),
    output: me,
  }),
  updatePrefs: mutation({
    name: "account.updatePrefs",
    path: "/me/prefs",
    summary: "Replace top-level keys of your personal preferences",
    scope: "account",
    input: z.object({ patch: prefs, expectedRevision: revision, idempotencyKey }),
    output: prefsUpdate,
  }),
};
