# Live verification, 2026-10-16

Measured against the local evaluation API and database supplied for the run, using Docker and the seeded Pawel session. No API environment or keys were read, and unrelated services and resources were left alone. This records local live-path evidence on 2026-10-16, not a hosted durability gate or a current test-suite status report. To reproduce, use a disposable instance and database with fresh seeded data and ports assigned to that checkout; do not reuse the original evaluation resources.

## Round 2 results

All four round 2 re-runs passed after the fixes below. Android was verified separately, as recorded in its section below. The API retained its fixed environment and restarted through its existing watcher; no operator origin or pricing configuration was added.

| Scenario | Result | Evidence | Timing | Model/search USD |
| --- | --- | --- | --- | ---: |
| 1. Veltic Git clone and private checkpoints | Fixed, pass | Fresh Docker workspace cloned published Git from the scoped listener at `host.docker.internal:9395`. Its `origin` points to its private Veltic repository. The agent installed dependencies, built the notes app and checked its preview. On-disk private `work/main` contains `round2-checkpoint.txt` with the exact code sentinel. | Agent completed in 36.55 s | 0.0068000 |
| 6. Market Scout with Brave | Fixed, pass | Two Brave requests used the default $0.005 request price. Four suggestions were produced. Independent refetches returned HTTP 200 for all four cited pages, and all four stored quotes matched the extracted page text. The scorecard recorded no remaining reservation. | Run 20.53 s | 0.0118480 |
| 7. Backup, destroy and restore | Fixed, pass | Declared a local SQLite sample, backed it up with the current private Git SHA, stopped compute, then removed both workspace containers, its network and volume. Verified all four were absent. Restore created a different container and recovered the exact SHA, code sentinel and SQLite row `round2 durable data sentinel`. | Backup 0.12 s; successful restore 6.11 s | 0 |
| 8. Live agent and Linear MCP broker | Fixed, pass | A uniquely identified, signed simulated Linear issue created LIV-4 and an owner-private live agent. The model invoked `integration_linear_list_issues` and received ENG-1042. A second call from inside its sandbox crossed the egress proxy to the internal listener and returned HTTP 200. The inspection found no upstream credential variables or token markers in two process environments and 34 workspace/home files, with zero unreadable files. The manual probe token was revoked. | First agent turn 8.62 s; follow-up 26.19 s including an intentional 20 s wait | 0.0036000 |

Round 2 measured total: **$0.0222480**. The Git and integration agents each had a $0.30 cap; Market Scout had a $0.25 per-run reservation and $0.50 monthly cap. Search contributed $0.0100000 and its model judgment $0.0018480. Compute and storage are not priced here.

The independently verified citations are [Anarlog](https://anarlog.so/blog/markdown-note-taking-apps/), [Tool Finder](https://toolfinder.com/best/markdown-note-taking-apps), [Obsidian plugin search](https://community.obsidian.md/plugins/standard-notes-import) and [Obsidian Importer](https://obsidian.md/import). Several excerpts include page titles or navigation, so this proves URL/quote integrity and bounded cost, not that the proposed product opportunities have strong evidence.

### Round 2 fixes and transport boundary

Code fixes and regression coverage are committed as `07304cb` (`fix: unblock local Docker Git, MCP and live search`).

- Market Scout defaults to Brave's published [$5 per 1,000 requests](https://brave.com/blog/most-powerful-search-api-for-ai/). `BRAVE_SEARCH_REQUEST_USD` still overrides it, including zero; invalid or blank explicit overrides stop paid work.
- Live Docker maps `host.docker.internal:host-gateway` in the egress sidecar and workspace. A separate minimal Fastify listener uses `SANDBOX_LISTEN`, defaulting to `0.0.0.0:<API_PORT + 4>`. Only workspace-token Git, bearer-authorized MCP and health are registered. It accepts no Git session/cookie authentication. Unexpected errors are sanitized.
- Unset Git and broker origins resolve to that dedicated origin for Docker workspaces. Pi uses its host-side broker address, while CLI configuration retains the container address. Runtime metadata records the actual broker entries. Egress permits the exact scheme, hostname and port. A sandbox probe returned health 200, full API 404 on the internal port, and egress 403 for the main API's port. The main API remained bound to `127.0.0.1:9391`.
- Fly starts no internal listener and requires explicit public Git and broker origins, with an error explaining that a Fly sandbox cannot reach a laptop. Connected Host workspaces preserve file seeding and disabled brokerage without explicit device-reachable origins; they do not inherit Docker-only addresses.
- The destructive restore drill first exposed Docker's `network <name> not found` response. Cleanup now treats that as an already absent network, while other provider failures still propagate. The first restore retained a failed row; retry succeeded after the fix. Tests cover complete resource loss as well as removal failures.

No tables, operations, jobs, dependencies or UI surfaces were added. Existing Git, broker, backup and restore operations remain authoritative and owner-scoped. The plan and `.env.example` document the defaults.

### Round 2 reproduction, limits and cleanup

On the disposable instance, use `MODEL_MODE=live` with `SANDBOX_DRIVER=docker` and explicitly configured test model/search credentials. Leave `VELTIC_GIT_ORIGIN`, `INTEGRATION_BROKER_ORIGIN` and `BRAVE_SEARCH_REQUEST_USD` unset to exercise the defaults. Start a fresh workspace in the notes project through `POST /v1/projects/:projectId/workspaces`; pre-existing Docker sidecars need replacement to acquire the host mapping. Back up through the existing sandbox operations, stop compute, remove only that workspace's Docker resources, and request restore with the backup id and current revision.

Record the newly created workspace id, its private checkpoint SHA, backup id and restore intent id for each run. Also record the integration workspace and Market Scout definition ids; these are generated test resources, not stable reproduction inputs. The original probe restored its recorded checkpoint successfully and retained a completed, paused Market Scout run with four suggestions.

Deleted both round 2 private workspaces through the API. Exact workspace labels and generated volume names confirmed no remaining containers, egress sidecars, networks or volumes. No unrelated Docker resources were removed. The detailed private measurements remain outside Git in `/tmp/veltic-deleg/live-round2.json`.

No requested round 2 scenario remains blocked. Fly connectivity and hosted durability remain separate unverified gates; provider tools still return simulated upstream data. The restore drill checked the current private checkpoint without subsequent edits, not historical code selection after newer pushes. No new UI is required. The integrator still owns the pre-existing backup/error surface backed by `trpc.sandboxes.backups` and `trpc.sandboxes.restores`, and the product-agent surfaces described under round 1.

Validation: `pnpm typecheck` and `pnpm lint` passed; `MODEL_MODE=mock pnpm test` passed 495 tests, with nine opt-in tests skipped (336 API tests across 41 files). `pnpm test:app` was not required because no web or e2e files changed. Regression coverage includes real agentd clone/push/restore through the minimal listener, Git capability and session rejection, MCP authorization/revocation, Docker defaults, explicit Fly origins, Host isolation, error sanitization and full Docker resource loss.

## Android on Veltic Host (scenario 10, completed)

The Android probe used `/dev/kvm` and the evaluation API/database supplied for that run. Reproduction requires a disposable evaluation instance and a separately paired test device. `veltic-hostd` and the CLI were rebuilt in release mode (incremental, under a second; the round 1 full build took 15.07 s), paired as a new device ("Android Verify Host") through `hosts.createPairing` with the server at `http://127.0.0.1:8797`, and run with its data and workspaces under `/tmp/veltic-deleg/host` and no D-Bus session bus. The device reported the Android SDK at `~/.local/opt/android-sdk`, Java 21.0.12.1, `kvm: true` and the `android-36;google_apis;x86_64` system image.

A new project ("Android Verify") was created, its auto-started managed workspace deleted, and a live agent (Veltic's own, $0.0071 of model spend) started on the paired device with the sample from `packages/sandbox/fixtures/android-sample` copied into its repository. The agent built and ran the app through its `android_build_run` tool, screenshotted "Hello from Veltic", tapped "Tap me" and reported "Button tapped" with a clean logcat. The cold build segment (AVD creation, emulator boot, Gradle distribution download, build, install) took about 83 s of the agent's 126 s run.

The native operations were then driven directly, as the web Preview does: `agents.nativeState` (0.09 s) showed the workspace AVD `veltic_26b0834e02dd` booted and the Gradle project with module `app`; after terminating the app, `agents.nativeBuild` rebuilt and relaunched it (5.1 s poll bound, incremental); `agents.nativeScreenshot` (0.08 s) and the `describe` UI tree (1.95 s) both showed "Hello from Veltic"; a coordinate `tap` on the button (0.05 s) changed the tree and the next screenshot to "Button tapped". Screenshots were inspected as images, not only as API payloads.

One defect found and fixed: the agent's first build screenshot showed the launcher, because agentd screenshotted immediately after `am start` returned. The Android build now waits, bounded at 20 s and best effort, for `dumpsys window` to report the app focused before taking the build screenshot. Unit tests cover the focus parser (against output sampled from the real emulator) and the fake-adb build path. The fix could not be re-proven live because the running eval API serves the agentd bundle it loaded at startup; a restarted workspace still received the previous bundle hash.

Cleanup: the workspace was deleted through the product, which stopped the emulator and destroyed the AVD (only an empty Gradle skeleton remains in the retained host folder). The device was revoked through `hosts.remove` and the hostd process was stopped by its PID. Validation: `pnpm typecheck` and `pnpm lint` pass; the sandbox package tests pass (59 passed, 8 skipped). Two API tests in `sandbox-connectivity.test.ts` fail identically on the untouched tree: the latest integrator commit changed the sandbox listener offset and Fly startup behavior without updating that test, so `pnpm test` is red for a pre-existing reason outside this scenario.

## Round 1 results

Costs below are recorded model/search dollars. Local Docker and Host compute are not priced by this run. Times are server timestamps unless marked as observation bounds.

| Scenario | Result | Evidence | Timing | Model/search USD |
| --- | --- | --- | --- | ---: |
| 1. Import, Git, live agent, preview | Blocked in part | Private GitHub import created authoritative Git on disk. Agent installed npm dependencies, added word counts, built and served the notes app; isolated preview returned HTTP 200. Sandbox had no `origin`: the API used legacy file seeding without a configured hosted Git origin. Sandbox clone remains unverified. | Import 1.65 s; first agent finished in 62.94 s | 0.0060000 |
| 2. Egress | Pass | `curl https://example.com` failed with CONNECT 403. A private `blocked: example.com` event appeared. `sandboxes.allow` with the settings revision made the identical curl return HTTP 200. | Blocked event appeared within 2 s of the denied request | 0 |
| 3. Share, check, merge | Pass | Published three selected files, including the generated lockfile. A disposable review sandbox installed dependencies and ran `npm run build` against the recorded snapshot SHA. Merge moved published Git to that SHA. | Checks passed within 11.5 s; merge observed within 10.1 s | 0 |
| 4. Preview Walkthrough | Pass | Proposed First visit with two Tab steps, ran at 390 and 1280 px, stored JPEG screenshots, ran pinned axe, produced three suggestions with screenshot/selector or exact console evidence. Accept created a task; Prototype started Pawel's own live agent, which fixed contrast. | Walkthrough 19.46 s; prototype 61.19 s | 0.0114234 |
| 5. Competitor Watch | Fixed | Initial Linear fetch exceeded the 1 MB limit. After the bounded-fetch fix, Linear and Cursor established a baseline, then an unchanged second run reported no material new evidence. A further SSE probe rerun also reported no change. | Baseline 1.82 s; unchanged run 1.33 s | 0 |
| 6. Market Scout | Blocked | Detected the search key, then stopped with `Needs search pricing` before searching or model work. No citations were produced, so URL and quote verification could not be performed. | 1.01 s | 0 |
| 7. Backup and restore | Fixed, restore blocked | Notes uses browser localStorage, so declared a SQLite sample containing `live restore sentinel`. The stored SQLite dump contained that row. Initial backup incorrectly marked an unpushed local code SHA successful. The fix now persists failure before claiming a durable checkpoint. Restore is rejected until hosted Git is configured; no volume-loss restore was claimed. | Original dump 0.34 s; corrected failure 0.40 s | 0 |
| 8. Simulated Linear with live agent | Blocked in part | Connect, personal link and signed delegated issue created LIV-3 and a real owner-private agent. It correctly asked for clarification because the sample issue describes an overview/export feature absent from the notes app. MCP listing used `https://veltic.example`; live tools were absent because broker transport was not configured. No upstream simulated-provider token was injected, but successful live brokerage remains unverified. | Agent reached its question in 34.10 s | 0.0063000 |
| 9. Realtime | Pass | Project SSE delivered review, task, repository, suggestion, screenshot and project-agent updates. A separate owner stream delivered workspace updates. Sarah, a same-account non-member of this new project, and Olga, in another account, each received 404 for the project agents, project SSE and private workspace. | Observed during the live runs; no latency benchmark | 0 |
| 10. Android Host | Blocked | Built hostd/CLI, paired an isolated daemon, started a live device agent, copied the Android sample and queued a native build. Emulator exited: x86_64 requires hardware acceleration and `/dev/kvm` is absent. Build/run, screenshot and tap remain unverified. | Rust release build 15.07 s; emulator failure diagnosed within 118.46 s | 0.0047000 |

Recorded total: **$0.0284234**. The failed pre-fix competitor run retained a $0.50 uncertain reservation; that is reserved budget, not measured spend.

## Fixes

- `1ee4828`: accept complete research pages up to 4 MB instead of 1 MB. Linear's changelog measured 1,526,590 bytes and Cursor's 215,046 bytes. Text sent to evidence/model handling remains capped at 60,000 characters. Regression tests prove complete extraction from a large script-heavy page and rejection beyond the new bound; oversized responses never become truncated baselines.
- `84fc9e4`: require a repository's hosted-Git marker before checkpointing backup code. Legacy `syncGit` intentionally does nothing for file-seeded repositories, so its success plus `git rev-parse HEAD` did not prove that current working files were durably pushed. Regression tests cover failed legacy backup persistence, hosted success and rejected push. An unconfigured legacy workspace now retains compute when its final backup fails; it needs Git configuration before ordinary safe stop, or an explicit destructive delete.

No tables, operations, jobs, dependencies or UI were added. The changes use the existing product fetcher and sandbox backup paths.

## Reproduction and remaining gates

For reproduction, create a fresh notes-app project and record its project, repository, published before/after SHAs and review ids. The original fixture’s published repository was under `/tmp/veltic-deleg/eval-git/published/`; use a fresh Git directory for a new run. Review checks must retain the exact selected snapshot SHA, and paused project agents should retain their run history, evidence and suggestions.

Round 1 identified missing sandbox-reachable Git/broker origins and search pricing as operator configuration blockers. Round 2 above replaces those Docker requirements with secure defaults and completes the fresh-agent, Market Scout, broker and destructive restore probes. At the end of round 1, Android still required a Host with usable KVM or another supported accelerated target. The later Android section above records that probe’s result and remaining screenshot-fix limitation.

No UI surface is required by these backend fixes. Existing project-agent run/error UI can use `useProductRuns` and `useProductScorecard` in `apps/web/src/areas/product/data.ts`. Backup failure UI should show `status` and `error` from `trpc.sandboxes.backups`; this checkout has no dedicated backup hook or screen. The integrator owns that surface.

## Historical validation and cleanup, round 1

- `pnpm typecheck`: passed.
- `pnpm lint`: passed.
- `MODEL_MODE=mock pnpm test`: 486 passed, nine opt-in tests skipped; API suite includes 329 passing tests across 39 files.
- `pnpm test:app`: not required; no web or e2e files changed.
- Deleted all four created private workspaces through the API, paused all three project agents and revoked the test Host. The runner removed their Docker containers, egress sidecars, volumes and networks. Exact workspace/run label and name checks found no remaining resources from this run. The device workspace and its workspace-owned AVD were removed, and the test hostd session was interrupted. No unrelated resources were removed.

Local detailed measurements are in `/tmp/veltic-deleg/live-results.json` and `/tmp/veltic-deleg/live-realtime-results.json`; these contain private test activity and are deliberately not checked in.
