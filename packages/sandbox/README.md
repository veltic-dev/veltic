# Sandbox egress

Docker and Fly fail startup if the egress firewall cannot be installed. Custom
`SANDBOX_IMAGE` images must provide Node, `nft`, `setpriv` and the unprivileged
`node` user with UID/GID 1000. Fly no longer falls back to a plain Node image.
The image includes the Postgres server/client and SQLite for declared app-data
backup and restoration; it does not automatically start a database server.
`initdb`, `pg_ctl` and `postgres` are available on PATH. For example, an idempotent
declared preparation command can initialize `data/pg` only when `PG_VERSION` is
missing, start it with `pg_ctl -D data/pg -o '-h127.0.0.1 -p5432' -l data/pg.log start`
when `pg_ctl -D data/pg status` reports it stopped, and create the declared database
with `createdb -h127.0.0.1 app` when it is absent. These commands run as `node`.

Docker uses two containers per workspace. The workspace connects only to its own
internal Docker network in `isolated` gateway mode, with no host bridge IP. Its
egress proxy also connects to an outbound network,
with kernel forwarding disabled. Only the proxy publishes an agentd port, on
host loopback. A workspace firewall additionally permits only loopback, established
responses and the proxy's exact IP/port, closing access to the host bridge and
Docker's embedded DNS resolver. Use a current Docker Engine that supports isolated
gateway mode; an older engine that rejects it fails creation rather than falling
back to a weaker network. Rules run before Docker's output DNAT, so resolver
port rewriting cannot bypass the port 53 deny. The proxy owns its policy and
administrator credential in its separate container. Workspace processes cannot
read or change either. Docker's stored external ID names the proxy; the driver
manages its sibling workspace container, named data volume and private network.
Existing Docker sandboxes created without this topology must be restored into a
new sandbox; they cannot silently restart with open egress.

Fly starts `egressinit.mjs` as root. It installs an IPv4/IPv6 nftables output policy,
starts the root-owned proxy and then starts agentd as UID/GID 1000. `setpriv` clears
supplementary groups and every capability, drops the capability bounding set and
enables `no_new_privs`. Agent commands cannot gain privilege through a setuid binary
or acquire `NET_ADMIN`. Root serves the public agentd port and strips its separate
egress credential before forwarding any request or preview upgrade. The command
UID cannot connect to that administrative port over loopback. Agentd receives its
own workspace token through a pipe, consumes and closes it at startup, and never
places that token in its initial process environment or command environments.

Fly's firewall also permits IPv6 neighbour solicitations and advertisements with
hop limit 255. These kernel packets have no originating process socket UID, so
the root UID allowance alone drops them. Without neighbour discovery, the proxy
cannot reach [Fly's IPv6 DNS resolver](https://fly.io/docs/networking/private-networking/)
and returns a CONNECT 403 before TLS starts. This exception permits no application
TCP/UDP traffic; direct DNS remains blocked for the command UID.

Both drivers set HTTP(S) proxy variables and `NODE_USE_ENV_PROXY=1`. Tools must
honor those variables; direct internet connections fail. Loopback app traffic is
allowed. The proxy permits exact registry, package archive and official model CLI
provider/authentication hosts from `agentd/egressrules.mjs`, plus exact configured
workspace allowances. It does not permit arbitrary GitHub API or website access.
Provider auth flows may need additional exact endpoints as official CLIs evolve;
the deny event identifies the missing host. No wildcard, URL or raw IP is accepted
as a workspace allowance. Trusted control-plane origins permit their exact scheme,
host and port, including a private address when required. The API, Git, gateway and
configured integrations broker must all be included by the caller.

For public allowances, the proxy resolves DNS itself, rejects private/reserved
answers and connects to the resolved address without a second lookup. HTTP Host
is pinned to the requested target. HTTPS stays encrypted end to end, with a TLS
ClientHello check requiring SNI to match the allowed host. Policy revocation
closes active requests/tunnels and checks again after pending DNS or handshakes.
Policy and the last 1000 denial events persist in root-owned proxy storage across
ordinary restarts. Apply the authoritative policy after every sandbox readiness
check, before restoring apps or executing commands, since replacing a Fly image
or destroying compute can replace its root filesystem.

`Agentd.egressPolicy(policy)` updates the policy using the separate root credential.
`Agentd.egressEvents(after)` returns denial events, a cursor and a generation ID.
The owner sees `blocked: example.com` for denied proxy destinations. The control
plane copies events into the existing private workspace event stream. Firewall
counter increases also produce a generic `blocked: direct network` diagnostic;
packet filtering cannot recover a hostname from raw packets. That telemetry is
diagnostic and must not be used as security or billing evidence. Repeated identical
denials are coalesced for one second to bound log growth.

`SandboxScope.expiresAt` adds a root-owned absolute deadline, at most 24 hours
ahead. Both Docker containers receive it; Fly receives it in the machine config.
At expiry the supervisor terminates agentd, allows up to five seconds for shutdown
and exits successfully, so the machine's failure restart policy does not restart
expired review work. Workload processes cannot extend the timer. Stopped disks and
orphaned resources still need control-plane cleanup; the deadline bounds running
compute, not retained storage charges.

The boundary assumes the container/guest kernel and trusted root supervisor remain
uncompromised. Docker's separate proxy retains its policy if workspace processes
become root inside an unprivileged user namespace. A real workspace-root process
with `NET_ADMIN` could remove the local firewall, but the isolated network still
has no host bridge address or direct internet route. Do not grant workspace access
to the Docker socket or those capabilities. See Docker's documented
[isolated gateway behavior](https://docs.docker.com/engine/network/port-publishing/#gateway-modes).
Fly does not yet use
the planned nested rootless workspace container: a guest-root or kernel compromise
can change its firewall and bypass this boundary. HTTPS SNI checking does not
decrypt HTTP Host or ECH, so provider/CDN domain-fronting controls still matter.
An allowed destination can receive workspace data by design. None of these rules
change the Veltic Host driver, which runs with its owner's privileges.

Run `pnpm -F @veltic/sandbox test` for policy generation, proxy behavior, denial
cursors, revocation races and driver failure semantics. The opt-in Docker coverage
is `SANDBOX_IT=1 SANDBOX_DRIVER=docker pnpm -F @veltic/sandbox test`: it checks an
allowed registry, a denied domain, raw IP with and without the proxy, IPv4/IPv6
TCP and UDP DNS (including Fly's resolver), privilege restrictions, policy extension
and revocation, and declared data restore. Set `SANDBOX_DRIVER=fly` and the Fly
configuration to run the same suite on Fly. Both teardown paths verify that the
destroyed machine/container is missing. These checks require provider access and
the current sandbox image. Official CLI authentication needs separate validation.

## Secrets broker

Workspace processes hold placeholders; the root-owned egress proxy swaps in real values
only on HTTPS requests to the hosts each value is bound to. Values live in the proxy's
memory: never on disk, in logs, events or the environment. The set is empty after any
proxy restart, so the control plane sends it again after every readiness check, like the
policy. Fly suspends write a Machine's memory to Fly's storage, so the driver clears the
set first and stops the Machine instead when the proxy can't confirm.

`Agentd.egressSecrets(secrets)` posts `{ secrets: BrokeredSecret[] }` (at most 64 KB) to
`/egress/secrets` with the egress admin token and replaces the whole set. It answers
`{ ok: true, intercepting, rejected }`. `intercepting: false` means the workspace can't
trust the proxy's CA (a Docker sandbox created before the broker): nothing is ever
substituted until it is restored into a new sandbox. A 404 means the running proxy
predates the broker; it updates with agentd. An invalid secret is left out of the set and
listed in `rejected` as `{ index, id, error }`, so one bad value doesn't stop the others;
only a malformed request (not JSON, not an array, over 256 secrets or 64 KB) is refused
with a 400 or 413. No message ever contains a value. Each secret needs:

- `placeholder`: 24 to 256 of `A-Z a-z 0-9 . _ ~ -`, unique, not inside another placeholder
  or value. These characters survive URLs and headers unchanged.
- `value`: 8 to 16384 printable ASCII characters. Shorter values would be scrubbed out of
  unrelated response text.
- `hosts`: 1 to 32 exact hostnames or `*.example.com` (any subdomain depth, not the apex).
  The official coding CLIs' model and sign-in hosts are refused, wildcards included
  (`NEVER_BROKERED_HOSTS`), so their traffic is never decrypted (invariant 6).
- `id` and `name` appear in events and block messages; at most 256 secrets.

`checkBrokeredSecrets(list)` and `normalizeSecretHost(host)` run the same validation in
the control plane. A binding never opens egress: a bound host still needs an exact
`allowedHosts` entry, so a wildcard binding covers only allowed subdomains.

Secret use events share the denial events' sequence: `Agentd.egressEvents(after)` returns
them as `uses` next to `events`, on the same cursor and generation ID, and
`Agentd.egressSecretEvents(after)` returns them alone. `injected` and `blocked` events
carry a `count`, and blocks a `reason`. Each secret, host and outcome is reported at most at the start and end of a
ten-second window, and the proxy keeps the last 1000 in its root-owned state.

The proxy decrypts only CONNECTs to an allowed host with a bound secret; every other host
keeps its blind end-to-end tunnel. Each sandbox has its own ECDSA P-256 CA. Its key stays
in `/var/lib/veltic-egress` (the proxy container on Docker, a root-only 0700 directory on
Fly). Leaf certificates name one host, last two days and stay in memory. Clients are
offered only HTTP/1.1. Upstream TLS is verified against Node's default roots with the real
server name, at the resolved public address.

- Placeholders become values in header values (inside Basic credentials too) and in the
  URL path and query (percent-encoded), including webhook tokens in paths. Bodies are never
  substituted: APIs echo, log and store bodies, so a value placed there would leak back
  or into a third party's records. Fireworks app requests can be bound; official coding
  CLIs' model and sign-in hosts remain excluded.
- The HTTP Host must name the TLS destination, so a shared CDN can't route a value to
  another site. `Accept-Encoding` becomes `identity` so responses can be scrubbed.
- A placeholder of a secret not bound to the host, in headers, the URL or the first 64 KB
  of the body, gets a 403 (`blocked: NAME is not bound to host`) and a `blocked` event;
  nothing is sent. Any placeholder in plain HTTP to a bound host is blocked the same way
  ("secrets are only sent over HTTPS").
- Responses have every value (raw, percent-encoded or JSON-escaped, plus the exact Basic
  credentials sent) replaced by its placeholder in headers and in the first megabyte of
  uncompressed text bodies, which then lose `content-length`. WebSocket handshakes are
  substituted; their upgrade responses and frames pass through untouched.
- Replacing the set closes decrypted connections to a host that lost its last binding and
  tunnels to a host that gained one. Policy revocation closes both.

Docker starts the proxy with `VELTIC_EGRESS_INTERCEPT=1`, fetches its CA certificate from
`/egress/ca` and gives it to the workspace as `VELTIC_EGRESS_CA_PEM`. The workspace's root
(Fly's root on Fly) installs it as `/usr/local/share/ca-certificates/veltic-egress.crt`
with `update-ca-certificates`. agentd and its commands get `NODE_EXTRA_CA_CERTS` and
`DENO_CERT` (the CA file) and `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE` and `CURL_CA_BUNDLE`
(the system bundle).

Verified inside a Docker sandbox against a bound host: curl, wget, Node's `https` and
`fetch`, undici's `EnvHttpProxyAgent`, axios 1, Bun, Python's `urllib`, requests and httpx
all deliver the value, and git trusts the certificate. By their documented trust stores,
Go, Ruby and PHP (OpenSSL), uv (`SSL_CERT_FILE`), Deno (`DENO_CERT`) and Rust with
native-tls or rustls-native-certs also work. Java (its own keystore), Rust with bundled
webpki roots, Chromium and Playwright pages (NSS) and anything that pins certificates fail
TLS toward bound hosts only; that records the egress event "the client closed the
connection without a request; it may not trust the sandbox egress CA". HTTP/2-only
clients, such as gRPC, can't use brokered secrets.

The opt-in `SANDBOX_IT=1` suite covers the broker from UID 1000: curl, Node `fetch` and
Python deliver a value that httpbin's basic-auth check accepts, its echo shows only the
placeholder, a placeholder sent to another bound host is blocked, an unbound host keeps
its provider certificate, and revoking the set stops delivery. On Docker it also searches
both containers' files, `docker inspect` and logs for the values.

Known limits: a placeholder sent to a host with no binding passes through its blind tunnel
as inert text, unreported. Values echoed in compressed or binary responses, past the first
megabyte, in other encodings (base64, hashes) or in WebSocket frames reach the workspace.
An allowed bound host can still be asked to store or reflect what it receives; bind
secrets only to the API that needs them.

## App-data backup and restore

Four schema tables own this area: `sandbox_policies`, `sandbox_workspace_settings`,
`sandbox_backups` and `sandbox_restores`. The latter three carry account, workspace
and private owner scope. Their operations are registered on tRPC and `/v1`, with
privacy fixtures for every operation. `sandbox.backup` and `sandbox.restore` jobs
record requests durably; the live runner completes restore work and records its
result. `sandbox.deleteBackups` removes retained dump objects after workspace
metadata is deleted. Scheduled backups run every fifteen minutes, and orderly
compute stops take a final backup first. Pausing an agent or discarding code does
not delete dumps.

Set `VELTIC_BACKUP_DIR` to a control-plane-only durable directory. Its default is
this checkout's `data/backups`; never mount it into a sandbox. The `BackupStore`
interface currently has a local implementation with scoped keys, immutable writes,
fsync and SHA-256 verification. It can later support object storage. Each database
archive is limited to 64 MB. Dumps remain until workspace deletion; automatic
pruning, disk quotas, off-machine replication and clean-install recovery are still
operator work. Back up the Git store, metadata and this directory together.

The owner can declare data without a new UI:

```ts
await trpc.sandboxes.declareData.mutate({
  workspaceId,
  expectedRevision: sandboxSettings.revision,
  idempotencyKey: crypto.randomUUID(),
  databases: [{ name: "app", kind: "sqlite", target: "my-repo/data/app.sqlite" }],
});
```

Postgres declarations use `kind: "postgres"` and a loopback-only connection URL in
`target`. An optional `prepareCommand` initializes/starts that database in fresh
compute before importing the dump. It runs unprivileged with a two-minute timeout.
SQLite snapshots include committed WAL data through SQLite's backup API. Postgres
uses `pg_dump` custom archives and `pg_restore`; local credentials stay out of
command arguments and error messages.

Use `sandboxes.backup` with the workspace revision to request a manual backup.
`sandboxes.backups` reports pending, succeeded or failed requests. After stopping
or pausing the agent, `sandboxes.restore` accepts the workspace revision and an
optional backup ID. It recreates compute from the latest private Git checkpoint
and the selected/latest data dump, then restarts recorded app processes. Live code
restore requires `VELTIC_GIT_ORIGIN`. Checksums are verified before retained
compute is destroyed. App data with no successful dump is refused. A restore
replaces changes made after the retained checkpoints, so its operation is separate
from starting stopped compute. Other workspace mutations wait until it finishes.
`sandboxes.restores` reports completion/failure, actual restored Git SHAs,
backup-time SHAs, database names and dump time. Code and database checkpoints are
independent; this is not a transaction spanning several databases.

`sandboxes.settings` returns settings revision, declarations, allowances, effective
organization policy, observed compute state and whether stop is still pending.
`sandboxes.allow` adds an exact host using the settings revision. Organization
admins use `sandboxes.policy` and `sandboxes.setPolicy` to manage additional hosts
and owner-extension policy. Backup/restore mutations use the workspace revision;
settings mutations use the settings revision; organization mutations use the
policy revision. Each mutation requires its own idempotency key.

The integrator should design network-allowance controls, database declarations,
backup/restore selection and progress, and observed compute-stop state. The tRPC
query/mutation option wrappers for the procedures above provide their data; denied
connections already flow through `agents.events`. Review-check command controls
use `repos.appSetup` and `repos.saveStartupCommands`, and existing review results
now expose `board.getReview.checks[].snapshotShas`. No new UI is included.

## App process supervision

Docker sandboxes default to 6144 MiB of memory. Set `SANDBOX_MEMORY_MB` before
creating a sandbox to change that limit; Fly retains `FLY_SANDBOX_MEMORY_MB`.
Apps keep the repository's own port and may bind to localhost. `start_app` accepts
`restartPolicy: "on-failure-once"` to restart once after a crash; the default is
`never`. An OOM kill confirmed by the cgroup counter appears as
`Stopped: out of memory` in the process state and a private workspace event.
Actual provider OOM behavior and Next.js HMR through authenticated previews still
need live verification.
