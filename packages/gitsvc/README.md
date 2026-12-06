# Local Veltic Git

The system `git` binary stores authoritative published commits and isolated private workspace commits. No Git library or external service is required.

`VELTIC_GIT_DIR` defaults to the checkout's gitignored `data/git`. It contains:

- `published/<repositoryId>.git`: the protected published branch and its objects, with no private alternates.
- `private/<workspaceId>/<repositoryId>.git`: private work refs, server-owned immutable review refs, and an alternate pointing only to published objects.

Keep this directory on durable storage alongside Postgres. Automatic backups, quotas, retention and a hosted restore drill are still pending.

## Backfill and seed

The API backfills before accepting requests. Run it explicitly with:

```sh
VELTIC_GIT_DIR=/absolute/path/to/git pnpm -F @veltic/api git:backfill
```

Backfill uses current database content, retained published history and each workspace's cached private files at its recorded base. Cached text edits are applied onto the original Git tree, preserving uncached binaries and file modes. Missing cache entries do not establish deletion. A server-owned import marker prevents a later run from replacing newer private checkpoints. It does not call GitHub, delete rows, rewrite rows or replace existing disk heads. Run it twice safely. Initial GitHub imports in live mode retain the actual default branch commits, including binary files and modes. Existing database imports can only restore the content and history that the previous implementation retained.

The seed uses the database-independent storage module to create real published commits without network access. API test databases each copy the seeded Git store into their own temporary directory. Browser tests use a checkout-specific directory under `/tmp`.

`repositories.files`, `repositories.sha`, `settings.mainHistory`, workspace file maps and review change JSON remain compatibility caches for existing flows. Published viewers, exports, inspection, review diffs and exact-head merge checks use Git. Project agents hydrate published Git for route discovery, walkthrough files and code search. `settings.gitAliases` maps simulated revisions to retained commits. Legacy reviews with a missing historical base retain an archival selected snapshot and cannot merge until reconciled.

## Transport and credentials

Published fetch: `/git/<repositoryId>.git`. Private fetch/push: `/git/<repositoryId>/w/<workspaceId>.git`.

Members fetch published Git with their session bearer header. Workspace credentials can fetch their own private Git and that repository's published Git, and push only private `refs/heads/work/*`. Sessions cannot push. Raw object/dumb HTTP paths are unavailable.

Use the registered `git.issueToken` operation with `repoId`, `workspaceId`, `expectedRevision` and an idempotency key. It returns `token`, `expiresAt` and the real published `head`. Tokens expire after one hour; `git.revokeTokens` revokes that workspace/repository scope. Every request also rechecks current membership, owner and repository binding. Token hashes live in `git_tokens`; the owner-private operation ledger retains the idempotent issuance response.

Cloning outside Veltic uses a separate clone credential. `git.issueCloneToken`, with the same `repoId`, `workspaceId`, `expectedRevision` and idempotency key on one of your own workspaces for the repository, returns a one-hour, read-only `vgc_` token and `expiresAt`; it requires project read access. A clone credential only fetches (upload-pack) the repository's published branch at `/git/<repositoryId>.git`: other refs are hidden, the private workspace path returns 404 and receive-pack is refused. Its hash is stored in `git_tokens` with a `clone:` prefix, so it can never match a workspace credential lookup. `git.revokeCloneTokens` revokes that scope's clone credentials without touching the workspace's own Git access. The Clone dialog's command carries no secret (`git clone https://veltic@<origin>/git/<repositoryId>.git`); Git prompts for the password and the credential is pasted there, keeping it out of shell history, process lists and `.git/config`.

The shared role policy applies to direct and team grants. Viewers and Guests can fetch published code and retain authorized reads of their own workspace. Token issuance and every receive-pack request require workspace write permission, including credentials issued before a role downgrade.

The `/v1` equivalents are POST `/v1/repositories/<repoId>/workspaces/<workspaceId>/git-token` and `/clone-token`, and the same paths ending in `/revoke`, with a session bearer token, `Idempotency-Key` and `If-Match` workspace revision. Git clients can send a scoped token with `git -c http.extraHeader='Authorization: Bearer <token>' clone <url>`.

`git.inspect` reads published-only file, diff and blame data. Both optional revision arguments must be full commit SHAs in published history. It never resolves a private object, even if its hash is known.

## Reviews and recovery

Sharing selected files builds a new commit whose sole parent is the recorded published base. It does not publish the agent's private work commit or ancestry. The review retains the exact snapshot SHA and ref per repository alongside its existing candidate identifier.

The control plane verifies selected content, immutable ref, exact base, checks and current head before importing only the selected commit closure and compare-and-swapping the published ref. A moved base retains the existing reconciliation message. Repeating the same snapshot publication after a database rollback recognizes the already-written commit. Multi-repository merges retain their existing durable per-repository results and partial recovery.

Completing every repository in a review schedules the product loop's impact check. A partial merge waits for successful recovery before scheduling it; retries deduplicate the resulting check.

Mock checks remain scripted and candidate-bound. In `MODEL_MODE=live`, the existing `board.runChecks` operation creates disposable managed compute through `SandboxDriver`. The runner transfers only a Git bundle for the selected immutable review commit and its public ancestry. It receives no private workspace mounts, environment, scoped Git credentials or model keys. Default-deny egress includes the organization's explicit host allowances and the author's source-workspace allowances where organization policy permits them. Every result records the exact snapshot SHAs, and the merge operation and job reject stale results.

The runner uses the owner's saved app setup, then the explicitly shared project setup, then detection from hosted Git. Detection defaults to install plus declared `typecheck`, `lint` and `test` scripts. The existing `repos.saveStartupCommands` operation accepts `installCommand`, `processes`, `envFile`, `checks`, `installTimeoutSeconds` (900 default), `checkTimeoutSeconds` (600 default), `shareWithProject` and Admin-only `requiredChecks` (null means all; identifiers are command strings and `dependencies`). Sharing/policy edits also require `expectedRepositoryRevision`. It stores commands and an env filename, never environment values. Review output is shared with reviewers. Review sandboxes receive no app secrets, databases or model credentials. A private cache of dependency archives is keyed by lockfiles, manifests and install command, scoped to the account, owner and repository, and retains three generations. Warm runs restore dependencies without reinstalling. Both merge approval and execution reread Admin policy; optional failed checks remain visible, while required checks and exact snapshot SHAs always gate merge.

Checks have a ten minute total budget, a two minute limit per command and an 8 KB output limit per result. Git bundles are limited to 32 MB. Driver CPU and memory caps apply. The sandbox's root init also enforces the deadline, so check compute stops if the control plane crashes. The sandbox is destroyed after success, failure or timeout; a failed deletion requests compute stop and reports a failed cleanup check. No model call is made. Reclaiming stopped provider resources after an abrupt control-plane crash remains a hosted reliability gate.

Run `SANDBOX_IT=1 pnpm -F @veltic/gitsvc test` to exercise a real disposable sandbox with an exact selected snapshot. It is opt-in and requires a working Docker or Fly driver. Normal tests exercise this path through injected deterministic driver/client stubs and need no provider credentials.

## Live sandboxes

Set `VELTIC_GIT_ORIGIN` to an API origin reachable from the runner. Set `API_HOST` when the API needs to listen beyond loopback. Docker and Fly cannot use the API host's loopback address. Configure routing and egress for the chosen origin; no provider credentials enter the sandbox.

With this setting, agentd clones published Git, fetches its private work branch, keeps the recorded published base, and refreshes scoped credentials on reconnect. The runner periodically commits and pushes private work. Restore fetches the private checkpoint; adopting an older retained sandbox preserves its working files and backs up its old Git database. Without this optional setting the existing file-seeding path remains available.

Local daemon clone, checkpoint push, restore and adoption are covered without Docker. Docker/Fly network reachability and hosted durability still need provider integration tests. GitHub sync continues to source content from published Git only.

No UI was added. The existing repository and review surfaces use their existing data operations. Optional credential management can use `trpc.git.issueToken.mutationOptions()` and `trpc.git.revokeTokens.mutationOptions()`; published file history can use `trpc.git.inspect.queryOptions()`.
