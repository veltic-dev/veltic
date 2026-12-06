# iPhone companion API

Base URL: the configured HTTPS origin of your Veltic instance (`API_ORIGIN`; hosted example: `https://app.veltic.dev`). JSON requests and responses. Store `access_token` securely and send `Authorization: Bearer <access_token>` on every `/v1` request, including SSE. A 401 means sign in again. These operation IDs and their schemas are in `/v1/openapi.json`.

| operationId | Method | Path |
|---|---|---|
| `device.code` | POST | `/api/auth/device/code` |
| `device.token` | POST | `/api/auth/device/token` |
| `account.me` | GET | `/v1/me` |
| `companion.home` | GET | `/v1/companion/home` |
| `projects.list` | GET | `/v1/projects` |
| `agents.listMine` | GET | `/v1/workspaces` |
| `agents.get` | GET | `/v1/workspaces/{workspaceId}` |
| `agents.events` | GET | `/v1/workspaces/{workspaceId}/events` |
| `agents.answer` | POST | `/v1/workspaces/{workspaceId}/questions/{seq}/answer` |
| `agents.send` | POST | `/v1/workspaces/{workspaceId}/messages` |
| `agents.pause` | POST | `/v1/workspaces/{workspaceId}/pause` |
| `agents.resume` | POST | `/v1/workspaces/{workspaceId}/resume` |
| `agents.start` | POST | `/v1/projects/{projectId}/workspaces` |
| `board.moveTask` | POST | `/v1/tasks/{taskId}/move` |
| `board.listTasks` | GET | `/v1/projects/{projectId}/tasks` |
| `board.getTask` | GET | `/v1/tasks/{taskId}` |
| `sessions.list` | GET | `/v1/me/sessions` |
| `sessions.revoke` | POST | `/v1/me/sessions/{sessionId}/revoke` |
| `realtime.events` | GET | `/v1/events` |

An iPhone session may use only the companion operations above, `/ask/chat`, and sign-out. Administrative operations, credentials, secret keys, host/device pairing and signing out all other sessions require a browser session. Session listing and individual revocation remain limited to the signed-in user's sessions.

Device requests retain the requesting IP and time. The browser verification response exposes `requestedIp` and `requestedAt` only to the signed-in reviewer; the approval page requires confirmation that the user's own iPhone shows the same code. Code requests are limited to 10 per IP per minute, and expired device codes are removed by the periodic cleanup job.

Request a code with `{"client_id":"veltic-ios"}`. Show `user_code` as `XXXX-XXXX`; open `verification_uri_complete` in the browser (or show `verification_uri` for another browser). It expires in 600 seconds. Poll token with `{"grant_type":"urn:ietf:params:oauth:grant-type:device_code","device_code":"...","client_id":"veltic-ios"}` no sooner than every 5 seconds. On `authorization_pending`, continue; on `slow_down`, add at least 5 seconds to the polling interval; on `access_denied` or `expired_token`, stop. After redemption a code is used, and returns `invalid_grant`. The success contains `access_token`, `token_type: "Bearer"`, and `expires_in` in seconds. Browser verification, approval and denial use Better Auth's `/api/auth/device?user_code=...`, `/api/auth/device/approve` and `/api/auth/device/deny` respectively; POST bodies are `{"userCode":"XXXX-XXXX"}`. The browser must be signed in and explicitly choose Approve or Deny.

`me` includes `userId`, `name`, `email`, `accountId`, `accountName`, `accountSlug`, `accountMark` and `projects` (`id`, `name`, `mark`, `color`, `key`). The phone retains the organization selected in the approving browser. Home uses that organization and the owner's private agents; shared reviews are intentionally published snapshots. `needsYou` sorts question, failure, limit, review. Review items optionally include `rubricSummary`, such as "Done when · 3 of 4 met", from the current snapshot's latest rubric check. A question supplies `seq`, `workspaceRevision`, `options`, and `agent.id`. `requiresSecureInput` questions must open the web Keys panel; never send credentials as an answer or message. `workingNow` includes `currentPlanStep`, `spend` and `limit`. `brief` has `newCount`, `stillOpenCount`, and at most five items; `today` follows personal pins with project facts.

All `/v1` POSTs require `Idempotency-Key` (8 to 128 characters; use a UUID). Retry the same action with the same key and body. Send `If-Match: <revision>` for answer, send, pause, resume, task move and session revocation. Questions additionally require their exact `seq`. On 412, refetch and ask again; never replay a changed decision silently. Creation (`agents.start`) has no existing resource revision; its idempotency key prevents duplicate starts. Answer/send accept absent revisions for older web clients, but the phone should always send them. A stopped workspace wakes when messaged. Answer body: `{"answer":"..."}`; message: `{"message":"..."}` (optional `mode` and `timing`); pause/resume: `{}`; move: `{"to":"doing"}`. Start uses the documented start-agent schema. Read an agent's current `revision` before changing it; task moves use the task's `revision`.

`agents.listMine` accepts optional `projectId`; `agents.events` accepts `after` (integer sequence, default 0, up to 500 events per page). Page until fewer than 500 arrive. Board tasks include their revisions. SSE uses `scope=account`, `scope=project&projectId=...` or `scope=workspace&workspaceId=...`. Resume with `Last-Event-ID` from that scope's last decimal cursor. Heartbeats are every 20 seconds. Refetch relevant reads after change frames and all cached reads on `resync`; cursors are independent from question sequences. Revoking a session invalidates its bearer immediately and closes its streams with a `revoked` event.

Also allowed for iPhone sessions, because the app's screens use them (kept in step by `apps/api/test/companion-allowlist.test.ts`): `projects.overview`, `settings.orgPolicy` (read), `repos.list`, `board.myTaskAgents`, `board.reviewsWaiting`, `agents.changes`, `agents.livePreview`, `agents.startWorkspace`, `agents.stop`. Every other operation answers "Open Veltic in your browser to use this operation."

## Phone web app (`veltic-pwa`)

The installable web app requests and polls a device code with `client_id: "veltic-pwa"`, using the same ten-minute expiry, IP/time binding, issuance limits, cleanup and RFC polling rules as `veltic-ios`. Both clients receive the same database-session lifetime. Verification exposes `clientId` so `/device` names the requesting phone client.

After successful polling, keep `access_token` only in the polling function's memory and immediately POST `{"access_token":"..."}` to the same-origin `/api/auth/device/session`. This endpoint requires an exact web-origin `Origin` header, rejects cross-site requests, and accepts only a live `veltic-pwa` database session. It sets Better Auth's signed httpOnly, SameSite=Lax cookie for that exact session, with Secure and a Host prefix in production and the existing session's remaining lifetime. It returns only `{"success":true}`, with `Cache-Control: no-store` and no script-readable token header. `/api/auth/get-session` also omits phone web tokens and token headers. Never persist a phone token in local or session storage. Revoking the original session also revokes its cookie.

`account.me` includes `phoneOnly: true` for this client and false otherwise. `phoneWebOperations` in `authorization.ts` contains all `companionOperations`, plus `account.updatePrefs`, `hosts.list`, `deskDelivery.preferences`, `deskDelivery.updatePreferences`, `deskDelivery.pushKey`, `deskDelivery.subscribePush` and `deskDelivery.unsubscribePush`. Phone preference patches may contain only `appearance`, `layout` and `today`; model connections, model/compute defaults and all other fields remain computer-only. `phone-web-allowlist.test.ts` scans the web companion and its shared dependencies for drift, and `pwa-session.spec.ts` walks its screens with a real restricted cookie. Identity and shell bootstrap reads (`account.me`, `projects.list`) are already companion operations. The unsubscribe operation takes `channelId`, `expectedRevision` and `idempotencyKey`, and only removes an owned browser push subscription; chat-channel operations remain denied. Disallowed operations on both tRPC and `/v1` answer "Open Veltic on a computer to use this." Session rows say "This phone" for the current phone session and "Veltic phone app" for other phone web sessions.
