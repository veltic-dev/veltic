# Hosted container smoke test

Status (2026-11-08): bootstrap and smoke-test tooling exist. The clean-install, hosted durability, restore, upgrade and rollback checks in [the implementation plan](../IMPLEMENTATION_PLAN.md#12-build-phases-and-demo-gates) remain release gates; this recipe alone does not establish a supported installation.

## Self-host bootstrap

Set `VELTIC_DOMAIN=veltic.example.com` and `DATABASE_URL`, and persist `/data` owned by UID 1000. Explicit settings override these defaults:

| Setting | Self-host default |
| --- | --- |
| `API_ORIGIN`, `WEB_ORIGIN` | `https://veltic.example.com` |
| `PREVIEW_ORIGIN` | `https://{id}.preview.veltic.example.com` |
| `VELTIC_GIT_ORIGIN`, `INTEGRATION_BROKER_ORIGIN` | API origin |
| `API_TRUSTED_PROXIES` | `172.30.212.10/32` |
| `MODEL_MODE` | `live`; tests retain `mock` |
| `VELTIC_HOSTS` | `on` |
| `VELTIC_PASSWORD_SIGNIN` | `on`; persisted settings win afterward |
| `SANDBOX_DRIVER` | `runner`; an explicit driver overrides this default |

Keep API port 8787 private behind the proxy; only the bundled Caddy address is trusted by default. Set an explicit proxy CIDR for any other topology; broad private ranges require explicit configuration. Route the app domain to 8787 and `*.preview.<domain>` to preview port 8788. Preview substitution consistently uses `{id}`. Existing hosted installations may retain an explicitly configured alternate template.

First boot saves four independent CSPRNG secrets (`BETTER_AUTH_SECRET`, `VELTIC_SECRETS_KEY`, `PREVIEW_LINK_SECRET`, `LIVE_SECRET`) atomically to `/data/instance/secrets.json`, mode 0600. `VELTIC_INSTANCE_DIR` overrides the directory. Restarts reuse this record. An explicitly supplied encryption key stays external, with only its SHA-256 fingerprint persisted, and must be supplied at every later boot. A changed key, missing external key or corrupt file stops startup with a recovery message. Back up this file and any external encryption key with the database; regenerating the key makes encrypted credentials unreadable. Logs list names and sources without values.

Before an owner exists, routes redirect to `/setup`, except health/static assets and the narrow setup API. The boot log says `Open https://<domain>/setup and enter this code: XXXX-XXXX`. Only a keyed hash persists; restarting rotates the code until claimed, and attempts are limited per trusted client IP. Claiming atomically creates the owner and organization through the admin owner's shared path, invalidates the code and signs in through Better Auth. Add and check an encrypted organization key (Anthropic, OpenAI, OpenRouter, Fireworks or Google), or choose official CLIs only. Optional connections reuse Organization → GitHub and instance email settings. Completion makes `/setup` return 404. An owner created with `admin owner` disables first-run claiming too. `VELTIC_SETUP=on` enables the guard on a fresh isolated test database without domain derivation.

Organization → Instance shows the build version (`VELTIC_VERSION` or `COMMIT_SHA`, otherwise `development`), database/migration status and configuration names/sources. The setup owner qualifies as an instance operator without an environment setting; existing hosted operators use `VELTIC_OPERATOR_EMAILS`. Operators must own the current organization to view or change instance settings. Runner health is content-free: connection status, last seen, isolation, sandbox image digest and workspace count, with no workspace names or owners. Last observed health stays in API memory and is cleared by an API restart. Last backup shows when `veltic backup` last completed (including the backups taken before an update, rollback or domain change): the command records it in `/data/instance/last-backup.json` after the archive is complete, and `veltic restore` keeps the current record. Installs without that command, such as Coolify, show no instance backup.

The same operator authorization protects revision-checked, idempotent `instance.revokeRunner` and `instance.rotateEnrollment`. Revoke runner stops running agents and invalidates the current enrollment; both actions write replacement enrollment to the dedicated volume that the runner mounts read-only. The running process keeps its old identity until explicitly restarted. After either action, run `sudo docker compose restart runner` from `/opt/veltic` so it reads the new enrollment. The enrollment secret is never returned to the browser.

Passwords default on for self-hosted servers and off for existing production hosting without a domain. Self-host sign-up remains invitation-only. New/reset passwords require 12 to 128 characters, reject a small bundled common-password list and use Better Auth hashing. Sign-in attempts are rate-limited. Passwords can be disabled after email is configured. Recovery is `pnpm -F @veltic/api admin reset-password --email <member> --password-stdin`, which reads stdin and revokes existing sessions. Passkeys await a reviewed plugin dependency and are not offered yet.

Setup and Organization → Instance accept Resend or SMTP. Values are encrypted with `VELTIC_SECRETS_KEY` and never returned. `SMTP_URL` plus `EMAIL_FROM`, or `RESEND_API_KEY` plus `EMAIL_FROM`, overrides stored settings. SMTP uses implicit TLS (`smtps://user:pass@host:465`) or required STARTTLS (`smtp://`), disallows URL query options and disables file/URL attachment access. It reuses the durable outbox and bounded retry schedule. Retries keep a stable Message-ID; SMTP cannot guarantee deduplication after ambiguous disconnects. Error messages exclude credentials.

## Existing hosted smoke test

Use the instance's configured `API_ORIGIN`, `WEB_ORIGIN` and `PREVIEW_ORIGIN` for routing and device pairing. The `app.veltic.dev` URLs and alternate preview template below are labeled examples for an existing hosted deployment; new self-hosted instances use the domain-derived settings above.

If passwords are disabled and email is unavailable, `pnpm -F @veltic/api admin signin-link --email <member>` still prints a single-use recovery link for an existing member.

Coding agents support all five BYOK providers. Internal Ask, Desks and rubric model calls currently use Fireworks; they resolve the current owner's personal key or an enabled organization key without copying credentials into process environment. Shared Desks use organization keys only. Live requests without that key fail clearly instead of returning mock model output. Official CLIs keep their own provider authentication. Mock mode remains deterministic without any keys.

The root image serves the built web app and API on 8787, and previews on 8788. Coolify must route `https://app.veltic.dev` to 8787 and `https://{id}-preview.veltic.dev` to 8788, preserving Host and supporting WebSocket upgrades. Configure the actual proxy IPs/CIDRs in `API_TRUSTED_PROXIES`; never trust arbitrary forwarded headers. Persist `/data` as UID 1000. Keep `BETTER_AUTH_SECRET` and `VELTIC_SECRETS_KEY` stable across redeployments.

Run this from the checkout on a Docker-capable machine. These names and credentials are only for this disposable smoke database, never the founder's existing databases.

```sh
docker build --pull -t veltic:hosting .
docker network create veltic-hosting-smoke
docker run -d --name veltic-hosting-smoke-db --network veltic-hosting-smoke \
  -e POSTGRES_DB=veltic_hosting_smoke -e POSTGRES_USER=veltic_smoke \
  -e POSTGRES_PASSWORD=smoke-password postgres:18
until docker exec veltic-hosting-smoke-db pg_isready -U veltic_smoke -d veltic_hosting_smoke; do sleep 1; done
docker run -d --name veltic-hosting-smoke --network veltic-hosting-smoke \
  -p 127.0.0.1:18787:8787 -p 127.0.0.1:18788:8788 \
  -v veltic-hosting-smoke-data:/data \
  -e DATABASE_URL=postgres://veltic_smoke:smoke-password@veltic-hosting-smoke-db:5432/veltic_hosting_smoke \
  -e BETTER_AUTH_SECRET="$(openssl rand -hex 32)" \
  -e LIVE_SECRET="$(openssl rand -hex 32)" \
  -e VELTIC_SECRETS_KEY="$(openssl rand -base64 32)" \
  -e API_ORIGIN=https://app.veltic.dev -e WEB_ORIGIN=https://app.veltic.dev \
  -e 'PREVIEW_ORIGIN=https://{id}-preview.veltic.dev' \
  -e MODEL_MODE=mock veltic:hosting
until curl -fsS http://127.0.0.1:18787/health/ready; do sleep 1; done
curl -fsS http://127.0.0.1:18787/health
curl -fsS http://127.0.0.1:18787/health/ready
curl -sSI http://127.0.0.1:18787/sign-in
curl -fsS http://127.0.0.1:18787/projects/test/board
asset=$(curl -fsS http://127.0.0.1:18787/ | sed -n 's/.*src="\([^"]*\/assets\/[^"]*\.js\)".*/\1/p' | head -1)
curl -sSI "http://127.0.0.1:18787$asset"
curl -si http://127.0.0.1:18787/api/missing
curl -si http://127.0.0.1:18787/gateway/missing
curl -si -H 'Host: app.veltic.dev' http://127.0.0.1:18788/
docker exec veltic-hosting-smoke pnpm -F @veltic/api admin owner \
  --email founder@example.test --name Founder --org 'Founder workspace'
docker exec veltic-hosting-smoke pnpm -F @veltic/api admin owner \
  --email founder@example.test --name Founder --org 'Founder workspace'
docker exec veltic-hosting-smoke pnpm -F @veltic/api admin signin-link --email founder@example.test
```

Expected: both health checks return `{"ok":true}`; SPA responses have `Cache-Control: no-cache`; the extracted hashed asset has a one-year immutable cache policy; missing API/gateway routes and the wrong preview host return 404. The owner command is repeatable. No demo projects/users are seeded. The CLI link uses the configured public HTTPS origin, expires after ten minutes and can be redeemed once. A local HTTP smoke test cannot exercise a Secure browser cookie; test the link through the actual HTTPS deployment. Email remains pending without both mail settings.

For the real deployment, use the env inventory in `AGENTS.md`, select live mode and the Fly driver, set the Git and integration broker origins to the public app origin, and supply `SANDBOX_IMAGE` with an image already published to the Fly app registry. Build/push that image from `images/sandbox` separately. `FLY_API_TOKEN` is an app deploy token; no Fly CLI or Docker socket is needed in the API container. Model inference uses the loopback metered gateway.

Enable Veltic Host devices with `VELTIC_HOSTS=on` (production defaults off). Pair with the HTTPS `API_ORIGIN`, for example `https://app.veltic.dev`; enrollment uses `/host/v1/enroll` and the device connects to `wss://app.veltic.dev/hosts/connect`. Traefik needs no new route, port or firewall rule: the existing WebSocket support on 8787 carries device traffic. Keep `API_TRUSTED_PROXIES` scoped to the actual proxy IPs/CIDRs so pairing and connection limits apply to the client IP. Device credentials are checked before upgrade, browser Origins and cookie-only connections are rejected, revocation closes existing sockets, and streams require the owner's workspace to be placed on that device. Pings every 25 seconds keep proxy connections active; 45 seconds of silence disconnects the device. The optional local/LAN `HOST_LISTEN` listener is off in production unless explicitly set. Compute explains when devices are disabled and issues no unusable pairing code.

Set `VELTIC_OPERATOR_EMAILS` to the comma-separated operator emails, then open Organization → GitHub to create the instance app and connect an installation. Keep `VELTIC_SECRETS_KEY` persistent so stored app credentials survive deployments. GitHub App setup needs no credential environment editing or redeployment. With no installation linked, per-command `GH_TOKEN` or `gh` credentials are allowed only for organizations owned by an instance operator (`VELTIC_OPERATOR_EMAILS` or the self-host setup owner). Every other organization must link the GitHub App before import or sync. Disconnected/deleted installations do not fall back; the API image has no global Git credential helper. Git child environments strip ambient tokens and global/system credential configuration.

Mail uses [Resend's HTTP send API](https://resend.com/docs/api-reference/emails/send-email) and [idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys). Jobs make at most six attempts with exponential backoff, persist a provider/transport failure reason, and stop before the provider's deduplication window expires. Failed rows require operator inspection; delivery acceptance is not a bounce guarantee. Reissuing a sign-in link invalidates the previous link and code.

After the smoke test, remove only these disposable resources:

```sh
docker rm -fv veltic-hosting-smoke veltic-hosting-smoke-db
docker volume rm veltic-hosting-smoke-data
docker network rm veltic-hosting-smoke
```

## Model provider resilience

Fireworks calls default to a 45-second first-byte deadline and a five-minute total deadline. Set `GATEWAY_FIRST_BYTE_TIMEOUT_MS` and `GATEWAY_TOTAL_TIMEOUT_MS` to override those positive millisecond values. Deployment health cools down for 60 seconds by default (`GATEWAY_DEPLOYMENT_COOLDOWN_MS`). The default route tries the DeepSeek V4.1 Flash alias, then its pinned `deepseek-v4p1-flash-1017` deployment; `FIREWORKS_MODEL` pins one deployment. A different model requires the organization owner's explicit backup setting under Models. Provider failures log only bounded, redacted diagnostics.

## OpenTelemetry export

Telemetry export is off until a collector is configured. The operator collector uses these optional environment variables:

| Variable | Meaning |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Collector base HTTPS URL, such as `https://otel.example.com`. Veltic appends `/v1/traces` and `/v1/metrics`. |
| `OTEL_EXPORTER_OTLP_HEADERS` | Secret comma-separated `name=value` headers. Percent-encode reserved characters in values, including commas and equals signs. Store this variable as a hosting secret. |
| `OTEL_SERVICE_NAME` | Exported service name; defaults to `veltic`. |
| `OTEL_ALLOW_PRIVATE_ENDPOINTS` | Set to `1` only when this instance intentionally exports to private collector addresses. This applies only to the operator exporter. Organization collectors always refuse private addresses. |

The supported protocol is OTLP over HTTP with JSON. Protobuf and personal collector export are later work. Model calls use the GenAI span and metric names used by TanStack AI. Agent turns include plan and tool spans; official coding harnesses report their usage without synthetic model-call children. Desk traces include their execution stages. Shutdown flushes buffered exports, and collector failures never fail a user request.

The operator export is content-free: its allowlist permits identifiers, model/deployment, token counts, cost, duration, status/error type and Veltic's fixed tool names. It excludes prompts, responses, tool arguments/output, agent-written descriptions, file paths, repository/project/agent names and user emails. The organization content switch does not change this boundary.

Organization Owners and Admins can independently configure an endpoint, write-only headers and export status in Organization → Observability. Use the full trace endpoint, such as `https://otel.example.com/v1/traces`; the matching metric endpoint is `/v1/metrics`. Organization exports include only project-scope and organization-scope Desk runs and their model/tool spans, with metrics aggregated by project. Personal agent workspaces and personal Desks are excluded, even when content capture is enabled. There is no per-member telemetry. The optional Include prompts and responses switch starts off; captured text always passes the existing secrets redactor, and image bytes are excluded. Header values are encrypted with the persistent `VELTIC_SECRETS_KEY` and never returned or logged. Disable removes the saved header values.

All collector endpoints require HTTPS. HTTP is accepted only for localhost outside production. Each export connection resolves DNS again and refuses private, link-local, metadata and production loopback destinations; only the operator exporter can use the explicit `OTEL_ALLOW_PRIVATE_ENDPOINTS=1` exception; the connection pins the accepted address. The override permits private addresses but does not relax the HTTPS rule in production. The organization settings include Send test trace, the last successful export time/count and a safe failure message for retrying exports.


## Web Push and chat notifications

Personal → Notifications connects browser devices, Telegram bots, Discord webhooks and Slack incoming webhooks. Pick event types after connecting a chat; chats start off. A project-filtered chat receives shared findings and published reviews only. Personal channels may receive the owner's private questions and blockers. Chats send generic text until their owner enables details; Web Push hides lock-screen details by default. Delivery reuses the durable outbox with quiet hours, retries and a retryable dead-letter state.

VAPID keys are generated once and encrypted in the instance `web_push_config` row with `VELTIC_SECRETS_KEY`. Preserve both the database and encryption key across redeploys and restore them together. To use an existing identity, set both `WEB_PUSH_PUBLIC_KEY` and `WEB_PUSH_PRIVATE_KEY` (base64url P-256 keys). `WEB_PUSH_SUBJECT` is a public HTTPS contact URL or `mailto:` address, defaulting to `WEB_ORIGIN`. Changing keys requires browsers to remove their old subscription and turn on notifications again. Never log or expose the private key. No provider credentials are required for Web Push.

Serve the app over HTTPS. Its origin must serve `/sw.js` as JavaScript and `/manifest.webmanifest`; the worker stores no offline application data. iPhone users need iOS 16.4 or later: Share → Add to Home Screen, open Veltic there, then choose Turn on. A paid Apple account is unnecessary for Web Push. Native APNs is later work once that account exists. [Apple's Web Push requirements](https://webkit.org/blog/13878/) explain the Home Screen limitation.

Telegram users supply a bot token from @BotFather, send `/start` to the displayed bot, then Link chat, or supply a chat id. Use a dedicated bot; if several chats have started it, Veltic requires an explicit chat id. Discord and Slack use incoming webhook URLs. Veltic encrypts those credentials, never returns them after saving, and sanitizes delivery failures. Outbound HTTPS requires the exact provider hosts `api.telegram.org`, `discord.com` or `discordapp.com`, and `hooks.slack.com`, plus public browser push endpoints. DNS is rechecked and pinned on each send; redirects are not followed. Mock mode uses deterministic adapters and never calls these providers.

The pinned `web-push` library implements RFC 8291 payload encryption and VAPID. An RFC 8291 vector and round-trip test cover the installed encryption implementation. Service-worker tests cover replacement tags and exact question, review and brief routes. Provider responses are not evidence of device display: phone delivery still depends on browser permission, platform delivery and device connectivity.
