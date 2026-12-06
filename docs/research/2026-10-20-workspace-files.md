# Workspace file storage measurement, 2026-10-20

This note records local regression measurements for `fix/workspace-files`. The implementation and storage contract are owned by `IMPLEMENTATION_PLAN.md`; this note is evidence for the change.

The fixture contains 70 text files of roughly 0.5 KiB each and two synthetic 5 MiB binary buffers at `mockups/landing/hero.png` and `public/media/demo.mp4`. The binary buffers contain repeated byte values and travel through the existing base64 binary representation. They exercise JSON transport and storage size; they do not model image decoding or the compression ratio of real media.

| Measurement                                           | Legacy behavior | Compact storage |
| ----------------------------------------------------- | --------------: | --------------: |
| Workspace body, logical JSON bytes                    |      14,023,491 |          12,981 |
| `agents.get`, serialized JSON envelope bytes          |      14,023,517 |          12,320 |
| 20 concurrent preview authorizations, total wall time |        1,675 ms |           74 ms |

Logical body size is `octet_length(agent_workspaces.body::text)`, rather than compressed Postgres storage size. Payload sizes exclude HTTP headers and transport compression. Compact storage reduced this fixture's body by approximately 99.91 percent.

The integration test uses a migrated, seeded, disposable database cloned for this checkout on local Postgres. It creates authoritative Veltic Git content for the fixture and inserts a legacy workspace containing every file. The 4 MiB budget trigger is temporarily removed only to reproduce that pre-upgrade row, then immediately reinstalled before measurement or backfill. No founder or hosted database is accessed.

The legacy `agents.get` payload is reconstructed from the authorized workspace's raw body using the same redaction and response envelope. This is necessary because the current response projection intentionally removes file contents. The new payload comes from an actual authenticated `agents.get` HTTP request after application startup runs the backfill. A second workspace is started through `agents.start` against the imported repository, verifying that a fresh workspace also has all 72 metadata entries and remains under 100,000 JSON bytes.

Preview authorization measures twenty concurrent calls using the normal database pool, which allows ten connections. The legacy helper reproduces the original session check, `SELECT id, account_id, body`, workspace authorization, and sandbox lookup. The compact path calls the exported production `authorizeProxy`. Both paths use the same owned workspace and valid session and return 503 because no sandbox is running. This isolates authorization and JSON decoding from upstream server or browser time. These numbers do not measure page rendering, proxy transfer, or twenty successful upstream responses.

Timing is local wall time under the development machine's load and is not a hosted latency guarantee. Tests assert storage and payload bounds and authorization results, without asserting a timing threshold.

The startup backfill compares legacy file bytes with the workspace's base in Veltic Git. It removes unchanged content, keeps changed text within the 256 KiB per-file and 2 MiB aggregate inline limits, and retains overflow and binary changes in immutable private Git checkpoints before replacing their row content with metadata. If local Git retention fails, it checks the workspace's account-scoped and owner-scoped running sandbox, asks reachable agentd to checkpoint and push its working copy with `syncGit`, then retries retaining the exact legacy row bytes in local Git. If reachable sandbox checkpointing or that retention retry fails, startup refuses to continue with a clear repair-and-retry error. The workspace transaction rolls back, leaving the existing workspace row and its legacy bytes untouched. If no sandbox is running or it cannot be reached, migration records the omitted file paths in a private event and retains their metadata and warning; it does not claim that Git retention succeeded.

To rerun the measurement:

```sh
WORKSPACE_FILES_MEASURE=1 pnpm -F @veltic/api test test/workspace-files-performance.test.ts
```

The optional flag writes the latest raw measurements to `/tmp/veltic-workspace-files-measurements.json`. The committed integration test and this note retain the methodology and the measured results when that temporary artifact is gone.
