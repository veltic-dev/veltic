import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import { review } from "../domain/board.ts";
import { idempotencyKey, mutation } from "./helpers.ts";

export const rubricContracts = {
  regradeRubric: mutation({
    name: "rubrics.regrade",
    path: "/shared-changes/:shareId/rubric/regrade",
    summary: "Grade the published snapshot's Done when criteria again",
    scope: "project",
    input: z.object({ shareId: id, expectedRevision: revision, idempotencyKey }),
    output: review,
  }),
};
