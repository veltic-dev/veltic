import { requireOwnWorkspace, type Db, type Executor } from "@veltic/db";
import { VelticError, type AuthContext, type WorkspaceBody } from "@veltic/shared";
import { signInCode } from "../runner.ts";

/* The owner pastes the code Anthropic's sign-in page showed them; it's typed into Claude
   Code's sign-in in their sandbox and kept nowhere. */
export async function cliSignIn(
  { db, ...ctx }: AuthContext & { db: Executor },
  input: { workspaceId: string; code: string },
) {
  const workspace = await requireOwnWorkspace(db, ctx, input.workspaceId);
  if (!(workspace.body as WorkspaceBody).live?.cli?.signin?.paste)
    throw new VelticError("BAD_REQUEST", "This agent isn't waiting for a sign-in code.");
  if (!(await signInCode(db as Db, input.workspaceId, input.code)))
    throw new VelticError("BAD_REQUEST", "That sign-in has ended. Send a message to start a new one.");
  return { ok: true };
}
