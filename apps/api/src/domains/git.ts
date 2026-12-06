import { inspectGit, issueCloneToken, issueGitToken, revokeCloneTokens, revokeGitTokens } from "@veltic/gitsvc";
import { contracts } from "@veltic/shared";
import { op } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

const cloneToken = op(contracts.issueCloneToken, issueCloneToken);
export const gitOps = {
  issueToken: op(contracts.issueGitToken, issueGitToken),
  revokeTokens: op(contracts.revokeGitTokens, revokeGitTokens),
  issueCloneToken: {
    ...cloneToken,
    /* A retry gets the expiry only; the ledger never keeps the credential. */
    ledgerResult: (result: Awaited<ReturnType<typeof cloneToken.run>>) => ({ ...result, token: "" }),
  },
  revokeCloneTokens: op(contracts.revokeCloneTokens, revokeCloneTokens),
  inspect: op(contracts.inspectGit, inspectGit),
};
export const gitRouter = t.router({
  issueToken: asMutation(gitOps.issueToken),
  revokeTokens: asMutation(gitOps.revokeTokens),
  issueCloneToken: asMutation(gitOps.issueCloneToken),
  revokeCloneTokens: asMutation(gitOps.revokeCloneTokens),
  inspect: asQuery(gitOps.inspect),
});
