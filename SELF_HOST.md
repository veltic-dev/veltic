# Run your own Veltic server

Veltic runs as four services: PostgreSQL 18, the app, a Docker runner, and Caddy. Only the runner receives the Docker socket. Each workspace runs in its own limited container, behind its own default-deny network proxy. The app enforces private workspace access even when an instance runner serves several members. The machine administrator can read underlying data.

This installation uses published images. Building images is a release/integrator task. The fresh-server, restore, phone, and live isolation checks below must pass before describing an image tag as a supported self-host release. Until the first release tag and its images are published, the install command below fails at the download step; use the [checks for the integrator](#checks-for-the-integrator) to build and test from source.

This guide is for running Veltic for a team on a server: live agents in Docker sandboxes, no demo data, and a guided `/setup` instead of seeded accounts. To look around first, use the demo in the [README](README.md#try-the-demo); to work on Veltic itself with real agents, see [Develop against live mode](README.md#develop-against-live-mode).

## Before starting

- A dedicated Ubuntu 22.04+ or Debian 12+ VPS, SSH access, and root or sudo. Start with 2 vCPU, 4 GB RAM, and 30 GB disk. Several agents, browsers, and builds need more RAM and disk. Each workspace is limited to 2 GiB by default; on a server with less than 6 GB the installer sets 1.5 GiB instead. A 4 GB server runs two or three light agents at once (the idle stack uses about 1.3 GB); see [memory admission](#resource-defaults-and-network-boundaries).
- A public domain, for example `veltic.example.com`, or none: see [No domain](#no-domain).
- Two DNS records, both pointing directly to the server's public IPv4:

  | Type | Name                           | Value            |
  | ---- | ------------------------------ | ---------------- |
  | A    | `veltic.example.com`           | Your server IPv4 |
  | A    | `*.preview.veltic.example.com` | The same IPv4    |

- Allow inbound TCP 80 and 443, and optionally UDP 443 for HTTP/3. Keep SSH open. Do not expose PostgreSQL, Docker, 8787, or 8788 publicly. Remove incorrect AAAA records; add IPv6 only when it reaches this same server.
- Disable CDN proxying during initial DNS checks and HTTPS issuance. The installer validates direct DNS, including a random preview hostname.
- A model provider key or a supported official coding CLI account for the first real agent. Provider usage remains billed by that provider; the installation includes no free inference.

If a reverse proxy or Coolify already owns 80/443, use the Coolify path below. The installer refuses occupied ports and never stops unrelated services.

## Install

Connect to the server, download the installer, and inspect it:

```sh
ssh root@YOUR_SERVER_IP
curl -fsSL https://raw.githubusercontent.com/veltic-dev/veltic/v0.1.0/install.sh -o /tmp/veltic-install.sh
less /tmp/veltic-install.sh
sudo bash /tmp/veltic-install.sh --domain veltic.example.com --email you@example.com --yes --version v0.1.0
```

Replace the domain and email. This installer is prepared for release `v0.1.0`; that tag and its app/runner/sandbox images must exist before installation. Use an explicitly selected published release tag for updates. Deploy files are downloaded from that same tag. No automatic signature verification is claimed while signing is pending. A fork can set `VELTIC_SOURCE_REPOSITORY=owner/repository` and `VELTIC_IMAGE_OWNER=owner`. Without `--yes`, the script asks for missing inputs and confirmation.

### No domain

Leave out `--domain` (or press Enter at the prompt) and the installer names the server after its public IPv4 address with [sslip.io](https://sslip.io), a public DNS service that resolves `ANYTHING.1-2-3-4.sslip.io` to `1.2.3.4`:

```text
No domain given. Using 62-238-105-191.sslip.io, a public name that resolves to this server's IP address.
  App:      https://62-238-105-191.sslip.io
  Previews: https://WORKSPACE.preview.62-238-105-191.sslip.io
```

No DNS records are needed. Previews keep their own hostnames, so an app under test never shares an origin or cookies with Veltic; previews as paths on the app origin are not offered. Caddy gets certificates the same way as with your own domain: one for the app, and one per workspace preview on first visit, only for hostnames the app confirms are real workspaces. The trade-offs, which the installer prints:

- Name resolution depends on sslip.io, a free third-party service. If it is down, nothing resolves.
- sslip.io is not on the Public Suffix List, so all its users share one Let's Encrypt budget for it. Let's Encrypt has raised that budget for sslip.io, but issuance can still be refused; Caddy then tries ZeroSSL. Coolify, which also names servers this way, serves those names over plain HTTP for this reason.
- Browsers treat all sslip.io names as one site. Veltic's sign-in and preview cookies are `__Host-` (host-only and Secure), so other sslip.io sites cannot set or read them, but use your own domain for a team.
- The name changes if the server's IP address changes.

Veltic needs HTTPS: sign-in uses Secure cookies, and the phone app, Web Push and previews need a secure origin. The installer waits up to three minutes for a trusted certificate and, if none arrives, says so and exits with status 2 rather than offering plain HTTP. Caddy keeps retrying in the background.

A Let's Encrypt certificate for the bare IP address (six-day certificates, available since January 2026) could serve the app without sslip.io, but previews would still need hostnames, so it is not used.

To move to your own domain later, add the two DNS records above and run:

```sh
sudo veltic set-domain veltic.example.com --yes
```

It checks DNS, backs up, switches the app and previews to the new name and waits for its certificate. Everyone signs in again at the new address; reinstall the phone app from it, re-pair Veltic Hosts and update GitHub App and Sentry webhook URLs.

### Install from a bundle

Before a release is published, or on a server that should not pull from GitHub and GHCR, install from a bundle. On a machine with Docker and a checkout of the repository:

```sh
deploy/bundle.sh                 # builds the app, runner and sandbox images from HEAD
scp veltic-bundle-v0.1.0-local.*.tar root@YOUR_SERVER_IP:/root/
ssh root@YOUR_SERVER_IP 'tar -xOf /root/veltic-bundle-*.tar install.sh > /root/install.sh'
ssh root@YOUR_SERVER_IP 'bash /root/install.sh --bundle /root/veltic-bundle-*.tar --domain veltic.example.com --email you@example.com --yes'
```

A bundle holds the three images (`docker save`), `install.sh`, the Compose kit, a manifest naming the Git revision and version, and SHA-256 checksums that the installer verifies before it changes anything. Its default version, `v0.1.0-local.<commit>`, never collides with a published tag. PostgreSQL and Caddy are still pulled from Docker Hub. Updating works the same way with a newer bundle. A bundle is about 1.7 GB.

`--tls internal` makes Caddy use its own certificate authority and skips the public DNS check. It is for rehearsals on private networks only: browsers do not trust that authority.

Expected output includes:

```text
DNS verified: veltic.example.com and *.preview.veltic.example.com -> YOUR_SERVER_IP
Veltic is ready. Open https://veltic.example.com/setup
```

The script installs missing Docker Engine/Compose components from Docker's official repository. When Docker already exists, it installs only a missing Compose plugin and leaves the engine and running services alone. It writes root-readable settings to `/opt/veltic/.env`, creates only its own Compose project, pulls images, and waits for application readiness.

Read the setup code on the server:

```sh
cd /opt/veltic
sudo docker compose logs veltic | grep 'setup and enter this code' | tail -1
```

The code changes each time the app restarts until setup is complete, so use the latest one.

Open `https://veltic.example.com/setup`, enter the one-time code, and create the owner and organization. Do not paste the setup code into a public issue or an agent's final report. Password sign-in is available without email delivery. Configure model access and optionally GitHub through the setup/settings screens.

## Verify the installation

1. Check health and service state:

   ```sh
   curl -fsS https://veltic.example.com/health/ready
   cd /opt/veltic && sudo docker compose ps
   ```

   Health returns `{"ok":true}`. PostgreSQL and Veltic are healthy; runner and Caddy are running. `docker compose logs --tail=100 runner` should show a connected runner, without enrollment credentials.

2. Complete setup and sign in. A second visit to `/setup` must not create another owner. Create a project and start a small agent, for example: "Create a web page that says Hello Veltic, start it, and show the preview." Execution must use the instance runner; a disconnected runner should produce a waiting/error state, never a fake successful launch.

3. Open Preview from the workspace. Its address has the shape `https://WORKSPACE_UUID.preview.veltic.example.com`. The first HTTPS visit can take a few seconds while Caddy obtains that hostname's certificate. The app should load with a valid certificate. Signing out or opening a private preview in another person's account must not grant workspace access. An unknown preview hostname must get no certificate:

   ```sh
   curl -sS -o /dev/null https://unknown.preview.veltic.example.com/
   ```

   Expected: a TLS error such as `tlsv1 alert internal error`. Caddy asks the app before issuing a preview certificate, and the app allows only existing workspaces; preview content still requires its normal ticket/grant. The app's ask endpoint is not reachable through the public domain.

4. On a phone, open the app over HTTPS and use its phone-code sign-in flow. Confirm the same account's agent and preview are available and a second account cannot read them. Add the PWA to the Home Screen for iPhone Web Push; HTTPS phone access needs no Veltic relay or app-store build.

5. Before hosting teammates, create a second member and verify each member sees only their own agents, terminals, files, and usage. Both members can use the instance runner. A personal Veltic Host device remains available only to its owner.

## Configuration and storage

The only ordinary installer inputs are domain and ACME email. With `VELTIC_DOMAIN` set, the app defaults to `SANDBOX_DRIVER=runner`; an explicit driver overrides it. The same mode enables live models, Host connectivity and password sign-in, while tests retain mock mode. A random PostgreSQL password is generated once. The server generates its identity/encryption/preview secrets and runner enrollment under `/data/instance/`. Keep those files with the database: losing encryption keys makes stored credentials unreadable. A dedicated enrollment volume mounts at `/data/instance/runner` in the API and `/enrollment` read-only in the runner. The runner reads `/enrollment/runner-enrollment`; it cannot read the API's encryption/auth secrets or authoritative Git through a shared mount. It never passes enrollment to a workspace. Each workspace has separate revocable agentd credentials.

`/opt/veltic/.env` can also set:

| Variable                | Default              | Purpose                                                                                                                                    |
| ----------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `VELTIC_VERSION`        | `v0.1.0`             | Published image tag, shared by app, runner, and sandbox                                                                                    |
| `VELTIC_IMAGE_OWNER`    | `veltic-dev`         | GHCR image namespace                                                                                                                       |
| `SANDBOX_MEMORY_MB`     | `2048`               | Memory limit per workspace; the installer writes `1536` on servers with less than 6 GB                                                     |
| `RUNNER_RUNTIME`        | empty                | Set `runsc` after installing and registering gVisor on the Docker host                                                                     |
| `RUNNER_CONTROL_ORIGIN` | `http://veltic:8787` | How runner workspaces reach Veltic Git and the integration broker over the private Compose network; leave it unless you rename the service |
| `VELTIC_EGRESS_NETWORK` | `veltic-egress`       | Separate API/sidecar network; Postgres is never attached here |
| `VELTIC_NETWORK`        | `veltic-control`     | Installation's Docker control network                                                                                                      |
| `VELTIC_SUBNET`         | `172.30.212.0/24`    | Dedicated subnet, change if it overlaps another network                                                                                    |
| `VELTIC_CADDY_IP`       | `172.30.212.10`      | Fixed proxy address within that subnet, trusted by the app                                                                                 |

Organization → Instance is available to instance operators who own the current organization. It shows runner connection status, last seen, isolation, sandbox image digest and workspace count without workspace names or owners. Last observed health is held in API memory, so an API restart clears it until the runner reports again. Revoke runner stops running agents and replaces enrollment; Rotate enrollment invalidates the current identity and writes a new secret. Both actions require confirmation and never show the secret.

The new enrollment is written to the existing shared volume, mounted read-only in the runner. Its current process keeps the old identity until restart. After either action, run:

```sh
cd /opt/veltic
sudo docker compose restart runner
```

At startup the runner fences recovered containers before checking enrollment or pulling images. It then resolves the sandbox tag to a content digest; a changed digest rebuilds compute while retaining each workspace volume.

Restart with `sudo docker compose up -d` after editing settings. The default isolation is **runc containers sharing the host kernel** (`container`). A kernel exploit can cross the member boundary; do not treat default containers as a virtual machine. To enable gVisor, install and register `runsc` on the Docker host, set `RUNNER_RUNTIME=runsc`, then recreate the runner and stopped workspace compute. Run the guarded runner integration suite below with `RUNNER_RUNTIME=runsc`, and verify Organization → Instance reports `gvisor` before accepting untrusted members. gVisor uses a userspace kernel; neither label claims a virtual machine boundary.

User namespace remapping is not silently enabled. Docker requires daemon-level subordinate UID/GID configuration, existing named volumes are UID 1000-owned, and the root network init needs NET_ADMIN for nftables. Enabling remapping on an existing host can break those volumes and nftables. It needs an isolated Docker-host compatibility test and volume ownership migration first; changing `--userns` alone cannot safely add it. The agent still drops all capabilities and uses no-new-privileges.

Compose keeps PostgreSQL in `postgres-data`, authoritative Git, instance secrets, and retained workspace backups in `veltic-data`, runner identity/state in `runner-data`, and certificates in Caddy volumes. Workspace files/app databases use separate Docker volumes created by the runner. Application backups reuse Veltic's existing scoped backup store under `/data/backups`.

The runner's Docker socket grants host-level power. Treat the runner image and host administrators as trusted. Workspace containers receive no Docker socket or host folders, and resource/network policy remains outside the agent process.

## Resource defaults and network boundaries

The API applies defaults whenever an organization has not saved its own `compute.limits`. Owners can change those limits through the existing revision-checked organization settings API. Instance operators set defaults in the API environment; Compose forwards these optional values from `.env`:

| Variable | Default | Applies to |
| --- | --- | --- |
| `VELTIC_DEFAULT_RUNNING_PER_MEMBER` | `3` | Concurrent running workspaces per member |
| `VELTIC_DEFAULT_RUNNING_PER_ORG` | `10` | Concurrent running workspaces per organization |
| `VELTIC_DEFAULT_STARTS_PER_MEMBER_HOUR` | `30` | New/resumed workspace starts in a rolling hour |
| `VELTIC_DEFAULT_STARTS_PER_ORG_HOUR` | `100` | Organization starts in a rolling hour |
| `VELTIC_DEFAULT_WORKSPACES_PER_MEMBER` | `20` | Retained workspaces, including stopped ones |
| `VELTIC_DEFAULT_MANAGED_IDLE_MINUTES` | `120` | Maximum idle time on managed capacity, including `keep` |
| `RUNNER_MAX_WORKSPACES` | `10` | Total running workspaces on this runner |
| `RUNNER_MEMORY_MB` | `75% of host RAM` | Static cap on what admission counts for all running workspaces |
| `RUNNER_HEADROOM_MB` | `512` or 10% of RAM, whichever is larger | Memory admission keeps free for Veltic, Postgres and the kernel |
| `SANDBOX_RESERVE_MB` | `640` | What admission counts for a workspace using less than this; the hard limit stays `SANDBOX_MEMORY_MB` |
| `SANDBOX_MEMORY_MB` | `2048` | Hard container memory limit; swap is disabled |
| `SANDBOX_DISK_MB` | `10240` | Per-workspace writable layer plus volume watchdog limit |

Waiting/paused agents and completed agents whose app compute remains running consume capacity. Deleting workspaces does not reset the hourly budget. Restores and disposable review/walkthrough compute use the same start and concurrency pool; queued restores recheck capacity before allocating compute. A managed idle stop retains files and app data; customer-controlled targets retain their chosen idle policy. These are resource caps, not compute billing or metering.

**Memory admission.** A running workspace counts as the larger of what it uses now (sandbox plus egress proxy, as `docker stats` reports it) and `SANDBOX_RESERVE_MB`; a new one counts `SANDBOX_RESERVE_MB`. A start is admitted while that total fits within the memory available for workspaces (the host's available memory plus what running workspaces already use, minus `RUNNER_HEADROOM_MB`) and within `RUNNER_MEMORY_MB`, and fewer than `RUNNER_MAX_WORKSPACES` run. On a 4 GB server with `SANDBOX_MEMORY_MB=1536` (about 2.4 GB left after Veltic's services), that is two or three light agents at once; measured, a light agent with its app uses 50 to 150 MB idle and 250 to 350 MB while working. Each workspace can still grow to its hard limit. If the server then runs out of memory, the kernel kills a workspace process first (workspaces run with `oom_score_adj` 1000, Veltic's services with negative scores), never Postgres or the API. Veltic never stops a workspace to make room for another: when a start does not fit, the agent stays stopped with its request kept, and its owner sees what is using memory, with each of their own running workspaces, whether it runs an app or has active share links, its idle policy, and a one-click "stop it and start this agent". Other members' workspaces appear only as a count and total. Organization → Instance shows the admission numbers and the latest refused start. Each workspace's own idle policy still stops idle compute as before. Its ten-second disk watchdog stops compute at the limit with an owner-visible notice and retains the volume. This polling fallback can overshoot during a fast write, and stopped retained volumes still consume disk; choose limits and leave host/Postgres headroom accordingly. Recovery rescans before restarting an over-limit workspace.

Bundled Caddy has the only default trusted proxy address, `172.30.212.10/32`; broad private ranges apply only if explicitly configured. Static Caddy addresses sit outside `VELTIC_DYNAMIC_RANGE` (default `172.30.212.128/25`). API, egress sidecars and Postgres no longer share one network: Postgres is backend-only, sidecars reach the API through `veltic-egress`. Upgrade recovery also checks the installation's old control network via `RUNNER_LEGACY_NETWORK`, stops old containers and moves only its proxies before restart, retaining workspace volumes. Do not remove the legacy setting until all old sidecars are migrated.

GitHub import/sync requires your organization's linked GitHub App. `GH_TOKEN` or `gh` fallback is permitted only if there is no linked installation and that organization's owner is an instance operator (`VELTIC_OPERATOR_EMAILS` or the self-host setup owner). It is refused for all other organizations and after installation disconnect. Credentials are command-scoped and never installed as an image-wide Git helper.

App/PWA/phone pages deny framing; preview frames cannot navigate the parent. Use a different registrable preview domain if you need stronger cookie/site isolation; configure `PREVIEW_ORIGIN` and matching wildcard DNS/proxy routing. HTTPS preview cookies use `__Host-veltic_pv`. Password sign-in has per-IP and per-email progressive backoff, with bounded retry delays; setup combines per-IP limits and a global slowing delay rather than a global lockout. Invitation links open confirmation before a same-origin POST redeems them. The independent `LIVE_SECRET` is persisted with the other instance secrets; old bootstrap records upgrade atomically and may require existing sandbox credentials to be reissued once.

Bundled on-demand TLS issues per-workspace certificates: workspace hostnames appear in public Certificate Transparency logs and issuance shares the registered domain limit. Use the [Coolify](#coolify) DNS-01 wildcard path below or a DNS-provider-enabled Caddy build with a wildcard certificate when this matters; retain certificate storage across updates. The public app hides `/internal/*`, negative SNI responses are briefly cached, and valid workspace asks have their own budget.

The default egress list is unchanged: package registries, GitHub/source downloads, Google storage/fonts and supported official harness auth/model hosts are allowed. The exact source is `packages/sandbox/agentd/egressrules.mjs` (`DEFAULT_ALLOWED_HOSTS`). GitHub/GCS/CDN access can exfiltrate workspace data; exact-host/SNI checks do not restrict upstream accounts, repositories or paths. Use narrower organization policy when your tools permit it. Client forwarding headers are stripped before egress reaches control-plane origins.

## Update and roll back

Run the installer again with the desired published tag:

```sh
sudo bash /tmp/veltic-install.sh --yes --version v1.0.1
curl -fsS https://veltic.example.com/health/ready
```

Existing domain, email, password, and custom settings are retained. Images are pulled before changing the deployment. The script takes a quiesced database and `/data` backup before updating; it briefly stops agents/app traffic during that backup. Previous settings are saved as `.env.previous`, `docker-compose.yml.previous`, and `Caddyfile.previous`. Migrations run before the updated API starts. A failed update does not roll a schema backward automatically.

To roll back a schema-changing update, select the matching pre-update backup and previous image tag. Restore on a fresh instance or keep a copy of the current data first. With the old tag in `.env` and its matching Compose/Caddy files restored:

```sh
cd /opt/veltic
sudo docker compose pull
sudo /opt/veltic/veltic restore /opt/veltic/backups/PRE_UPDATE_TIMESTAMP --yes
sudo docker compose up -d
```

After an update made by the installer, one command does all of that, provided the previous images are still on the server or in the registry:

```sh
sudo /opt/veltic/veltic rollback --yes
```

It backs up the current state to `backups/pre-rollback-TIMESTAMP`, puts the `.previous` deployment files back, restores the pre-update backup the installer recorded and starts the previous version. Data written after the update is only in that pre-rollback backup.

Do not point an older image at a database migrated by a newer image without restoring a matching backup.

## Release image verification

The default is a fixed release tag and base images are digest-pinned. Release signing/SBOM/provenance is a pending CI gate; current installs do not assert cryptographic release verification. Once keyless signing exists, verify each app, runner and sandbox **digest** before deploying it, using the repository's trusted release workflow identity, for example:

```sh
cosign verify ghcr.io/veltic-dev/veltic@sha256:RELEASE_DIGEST \
  --certificate-identity https://github.com/veltic-dev/veltic/.github/workflows/images.yml@refs/tags/v0.1.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Repeat for `veltic-runner` and `veltic-sandbox`, verify their provenance/SBOM attestations against the same source commit/tag, and pin verified digests in deployment configuration. Obtain digests and signed deploy-file checksums from the release through a trusted channel. A mutable tag or an unsigned checksum is insufficient. Do not enable a verification bypass in an installer that requires signed releases.

## Back up and restore

```sh
sudo veltic backup
# Backup complete: /opt/veltic/backups/YYYYMMDDTHHMMSSZ
```

If another command already occupies `/usr/local/bin/veltic`, use `/opt/veltic/veltic` explicitly. `VELTIC_DIR=/another/path` selects another installer-managed directory.

The CLI stops the app and runner, quiesces only this installation's workspace networks, creates a PostgreSQL custom-format dump, archives the full `/data` volume (including Git, encryption keys, and retained app-data backup objects), writes checksums, and restarts only the services that were previously running. Backup failure also attempts to resume those services. The destination is published only when all files exist. Copy completed backup directories off the VPS and protect them as secrets.

Live workspace Docker volumes are not in this instance archive. Save/pause agents and request current workspace app-data backups before taking an instance backup. Recovery uses the saved private Git revision and retained Veltic app-data backups. Unsaved working files and databases newer than their last Veltic backup require a separate stopped-volume backup. No claim of full workspace restore is made until the release gate proves it.

For a clean restore, install the same image version on a fresh server, leave setup unfinished, and securely copy the completed backup directory onto it. Then:

```sh
cd /opt/veltic
sudo docker compose up -d postgres
sudo veltic restore /opt/veltic/backups/YYYYMMDDTHHMMSSZ --yes
sudo docker compose up -d
curl -fsS https://veltic.example.com/health/ready
```

Restore replaces the database and `/data` and verifies checksums first. A failed restore leaves the app/runner offline so partial data cannot appear ready. Old workspace containers stay stopped; restore/recover each workspace from its saved code and app-data backup and verify Git history, files, and app state. Keep the original backup until this check passes. The PostgreSQL service must use the same major version as the dump.

An example nightly backup, after arranging app-data snapshots and accepting a brief pause:

```sh
sudo crontab -e
# Add:
0 3 * * * /opt/veltic/veltic backup >>/var/log/veltic-backup.log 2>&1
```

Install GnuPG on the backup host to enable optional passphrase encryption:

```sh
sudo veltic backup --encrypt
sudo veltic restore /opt/veltic/backups/YYYYMMDDTHHMMSSZ --yes
```

The CLI prompts without echo. Use at least 12 characters and retain the passphrase separately from the server and backup. For unattended use, pass `--passphrase-file /root/veltic-backup-passphrase` to backup/restore; the file must be owner-only (0400/0600). The passphrase never appears in argv, environment or logs. Database and `/data` archives stream directly into GPG AES-256 encryption; restore decrypts and checks integrity before stopping services. Restore uses a private temporary directory, removed afterward. A lost passphrase makes an encrypted backup unrecoverable. Plain backups remain available and contain every instance secret.

Retention and off-server copying remain operator decisions; the script never deletes older backups automatically. Check free space before a backup and keep an independent off-server copy; the workspace disk watchdog does not protect the backup destination.

## Coolify

Use an existing Coolify server rather than replacing its proxy:

1. Create a **Docker Compose Empty** service and paste [`deploy/coolify/docker-compose.yml`](deploy/coolify/docker-compose.yml).
2. Set the Veltic service domain to `https://veltic.example.com`, on internal port 8787. Coolify generates `SERVICE_URL_VELTIC_8787`, `SERVICE_FQDN_VELTIC`, and persistent `SERVICE_PASSWORD_POSTGRES` values. Select your image tag and, for a fork, image owner. Coolify supplies `COOLIFY_RESOURCE_UUID`; runner sidecars use its dedicated `${COOLIFY_RESOURCE_UUID}-egress` network, while Postgres uses a backend-only network.
3. Add the two DNS records above. Configure the existing Traefik proxy's DNS challenge with a restricted DNS-provider token using [Coolify's DNS challenge guide](https://coolify.io/docs/core/networking/proxy/traefik/dns-challenge). The preview labels request `*.preview.veltic.example.com`; wildcard certificates require DNS validation. Coolify's ordinary HTTP challenge cannot issue this certificate. Keep other resources' proxy configuration intact.
4. Set `API_TRUSTED_PROXIES` to Traefik's actual directly connected Docker network CIDR. Compose refuses to render without it, because an empty trust list makes every person share Traefik's sign-in/setup budget. Derive it on the host: `docker inspect coolify-proxy --format '{{json .NetworkSettings.Networks}}'` identifies Traefik's network, then `docker network inspect NETWORK --format '{{range .IPAM.Config}}{{println .Subnet}}{{end}}'` prints its CIDR. Use the network carrying requests to Veltic, or Traefik's fixed IP with `/32` if one is reserved. Do not copy an example private range or trust all RFC1918 addresses. Deploy, read the setup code from Veltic's logs, and complete setup.
5. Run the same health, two-owner privacy, HTTPS preview, runner, and phone checks above. Inspect Traefik logs if the wildcard certificate is missing. The Compose variant contains no Caddy or published host ports and never mounts the Docker socket into the API.

Current variable names follow [Coolify's Compose documentation](https://coolify.io/docs/applications/builds/docker-compose). For wildcard certificates see [Coolify's certificate guide](https://coolify.io/docs/core/networking/proxy/traefik/wildcard-certs). Coolify manages its project/network names, so adapt backup commands to the resource's generated Compose project rather than running the installer CLI against it. Preserve both its PostgreSQL volume and `veltic-data` together, and test a restore before relying on those backups.

## Troubleshooting

| Symptom                 | Check and action                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DNS not propagated      | Run `getent ahostsv4 veltic.example.com` and `getent ahostsv4 test.preview.veltic.example.com`. Both must show the VPS IPv4. Check the exact wildcard `*.preview.veltic.example.com`, disable CDN proxying, remove stale AAAA, and wait for DNS TTL.                                                                                   |
| Ports already in use    | Run `sudo ss -ltnup '( sport = :80 or sport = :443 )'` and `sudo docker ps`. Do not stop another app/proxy. Use the Coolify path or a dedicated server.                                                                                                                                                                                |
| ACME rate limit         | Read `sudo docker compose logs --tail=100 caddy`. Keep Caddy's data volume; deleting certificates forces reissuance. Wait for the issuer's retry time, fix DNS/ports first, and use ACME staging for repeated integration experiments. Many previews on one registered domain can hit issuance limits.                                 |
| Runner not connected    | Check `docker compose logs --tail=100 runner veltic`, the enrollment file's existence, the socket mount, and matching image tags. Do not print enrollment contents. Revocation and rotation intentionally disconnect it. Use `sudo docker compose restart runner` to read the replacement enrollment from the shared read-only volume. |
| Out of memory           | Check `docker stats`, `docker compose logs`, and `dmesg` for OOM. Increase VPS RAM or reduce concurrent agents. Raise `SANDBOX_MEMORY_MB` only with available host capacity.                                                                                                                                                           |
| Docker subnet overlaps  | Choose an unused `VELTIC_SUBNET` and matching `VELTIC_CADDY_IP` before first launch. Keep trust restricted to that Caddy address and set `VELTIC_DYNAMIC_RANGE` to a disjoint range within the chosen subnet.                                                                                                                                                                                                      |
| Images cannot be pulled | Confirm the owner/tag exists and GHCR packages are public. For private images, authenticate Docker on the host without writing credentials into Compose or workspace environment.                                                                                                                                                      |

## Uninstall

Take and copy a backup first. Stop only this Compose project:

```sh
cd /opt/veltic
sudo docker compose down
```

Keep volumes for recovery. To delete this installation's Compose volumes permanently, use `sudo docker compose down --volumes` after verifying the backup. Runner-created workspace volumes/containers are separate: list them by the `veltic.runner-instance` and `veltic.workspace` labels, inspect the exact IDs, and remove only the installation's resources. Never use Docker-wide prune, uninstall Docker on a shared machine, or delete another project's data. Remove `/opt/veltic` and its `/usr/local/bin/veltic` symlink only after retaining the required backups.

## For coding agents

Ask the human for the domain, ACME contact email, SSH access, and confirmation that the two DNS records point to the VPS. Establish whether this is a dedicated server or an existing Coolify host. Never replace its proxy, stop another service, edit unrelated DNS records, expose Docker/Postgres, or copy setup/enrollment secrets into a report.

The non-interactive installer is:

```sh
sudo bash /tmp/veltic-install.sh --domain veltic.example.com --email you@example.com --yes --version v0.1.0
```

Report the installed tag, public URL, health result, runner connection result, HTTPS preview result, phone sign-in result, and backup path. Say which checks still need the human's account/model key or phone. Report success only for checks actually performed; a running container alone does not prove workspace privacy, egress enforcement, backup recovery, or a valid preview certificate.

## Checks for the integrator

Static/fake-Docker checks run without a Docker socket:

```sh
bash deploy/check.sh
```

On an isolated Docker-capable machine, build the release images and run the guarded runner test, Compose rendering, and Caddy validation:

```sh
docker build -t veltic:runner-check .
docker build -f apps/runner/Dockerfile -t veltic-runner:runner-check .
docker build -f images/sandbox/Dockerfile -t veltic-sandbox:it .
VITEST_MAX_WORKERS=2 RUNNER_IT=1 SANDBOX_IMAGE=veltic-sandbox:it pnpm -F @veltic/runner exec vitest run src/runner.it.test.ts
VELTIC_DOMAIN=veltic.example.test ACME_EMAIL=admin@example.test POSTGRES_PASSWORD=check-only docker compose -f deploy/docker-compose.yml config --quiet
SERVICE_FQDN_VELTIC=veltic.example.test SERVICE_URL_VELTIC_8787=https://veltic.example.test SERVICE_PASSWORD_POSTGRES=check-only COOLIFY_RESOURCE_UUID=check-only API_TRUSTED_PROXIES=172.31.0.0/24 docker compose -f deploy/coolify/docker-compose.yml config --quiet
docker run --rm -e VELTIC_DOMAIN=veltic.example.test -e ACME_EMAIL=admin@example.test -v "$PWD/deploy/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine@sha256:78bd35025c7ba85961dd149ae670315129954e77abe2383ac47c89106b35ade9 caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile --validate
```

On a host with gVisor registered as the `runsc` Docker runtime, repeat the runner test with that runtime:

```sh
VITEST_MAX_WORKERS=2 RUNNER_IT=1 RUNNER_RUNTIME=runsc SANDBOX_IMAGE=veltic-sandbox:it pnpm -F @veltic/runner exec vitest run src/runner.it.test.ts
```

On a disposable Fly app with a published sandbox image and the normal Fly driver variables, run the guarded sandbox suite. Its H1 test executes as UID 1000, suppresses API response bodies, and requires both the Unix socket and internal HTTP connection to fail:

```sh
VITEST_MAX_WORKERS=2 SANDBOX_IT=1 SANDBOX_DRIVER=fly pnpm -F @veltic/sandbox exec vitest run src/sandbox.it.test.ts
```

Run the same sandbox suite with `SANDBOX_DRIVER=docker` on the isolated Docker host for egress, token confinement and recovery checks. Never point these tests at production workspace identities. The tests create and destroy their own resources; a unit pass does not replace these provider gates.

### Release gates

`deploy/verify-gates.sh` checks gates 2, 4, 5 and 6 of the open-source release gate (IMPLEMENTATION_PLAN.md section 12) on fresh servers over SSH and prints a PASS, FAIL, SKIP or MANUAL line with evidence for each:

```sh
deploy/bundle.sh --output a.tar
deploy/bundle.sh --version v0.1.1-local.$(git rev-parse --short HEAD) --output b.tar   # or a bundle from a later commit
deploy/verify-gates.sh root@SERVER --domain veltic.example.com --email you@example.com \
  --bundle a.tar --upgrade-bundle b.tar [--restore-target root@SECOND_SERVER]
```

It installs from scratch (gate 2), claims `/setup` with the code from the logs, creates the owner and a project, and checks that the runner is connected and the first workspace runs on it with a valid preview certificate (gate 4). It then backs up and copies the backup off the server, upgrades to the second bundle and rolls back, comparing the owner, project, repositories, Git refs and instance secrets fingerprint after each step (gate 6), and restores the backup onto a clean install (gate 5), on `--restore-target` or on a clean reinstall of the same server. Memory is recorded at idle and with one workspace. With `VELTIC_GATES_MODEL_PROVIDER` and `VELTIC_GATES_MODEL_KEY` set, setup checks that key and the first agent runs on it; otherwise the first agent is Claude Code waiting for sign-in, and model-dependent steps are reported as SKIP. Phone sign-in and a second account's isolation stay MANUAL.

Reruns remove what an earlier run created, recognized by `/var/lib/veltic-gates`, and nothing else; a server with another Veltic installation is refused. `--teardown` removes the run's installation at the end. Docker stays installed. Evidence is kept in `~/.cache/veltic-gates/RUN`.

To rehearse without a VPS on a Linux machine with KVM, `deploy/gates/local-vm.sh up NAME` boots an Ubuntu 24.04 VM with 2 vCPU and 4 GB under QEMU (no root needed) and forwards its SSH and HTTPS ports to localhost. Then pass `--ssh-config` with the printed file, `--tls internal` and `--connect 127.0.0.1:18443`. This proves the installer, Compose kit, runner, backup, restore and upgrade on a real Ubuntu kernel with Docker installed from scratch, but not public DNS, Let's Encrypt or the provider's network.

#### Gate 3: Coolify checklist

On a Coolify host whose Traefik has a DNS challenge configured:

1. Create a **Docker Compose Empty** resource from `deploy/coolify/docker-compose.yml`, set the domain to `https://veltic.example.com` on port 8787 and `API_TRUSTED_PROXIES` to Traefik's network CIDR as described in [Coolify](#coolify). For a bundle, run `docker load -i images.tar.gz` from the bundle on the Coolify server first and set `VELTIC_VERSION` to the bundle's version.
2. Deploy, then confirm `https://veltic.example.com/health/ready` returns `{"ok":true}` and `https://anything.preview.veltic.example.com` presents the wildcard certificate.
3. Read the setup code from the resource's `veltic` logs, complete setup and create a project. Organization → Instance shows the runner connected; on the server, `docker ps --filter label=veltic.workspace` lists the workspace and its `-egress` sidecar.
4. Record the elapsed clicks and minutes, and note any Coolify field that needed a value the template does not explain.

#### Before a public release

Run the installer on a fresh VPS with real DNS, inspect services, complete the verification flow above, and run:

```sh
sudo SELFHOST_IT=1 VELTIC_DIR=/opt/veltic bash deploy/smoke.sh veltic.example.com
sudo /opt/veltic/veltic backup
```

Copy that backup to a second fresh installation, run the clean-restore commands above, and verify the restored Git, owner sign-in, saved workspace/app data, preview, and phone. Repeat install with a newer tag and exercise rollback to the prior tag/backup. Also test the Coolify variant on a host with its DNS challenge configured. These checks require Docker, public DNS/TLS, and a human account/device; they are not represented by the socket-free unit suite.
