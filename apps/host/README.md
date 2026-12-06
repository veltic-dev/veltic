# Veltic Host

Veltic Host makes your own computer one of your Veltic hosts. In the web app you pick this device under **Start agent, Where should this run?**, and that agent's workspace then runs here instead of in the cloud. On a Mac that means the agent can build iOS and macOS apps with your Xcode and run them in your simulators.

There are three programs, all Rust:

- `veltic-hostd`, a small daemon that runs as you (never root). It opens one outbound WebSocket to your Veltic server and keeps it open. For each workspace placed on this device it starts that workspace's `agentd` as a normal process in a folder here, and it pipes the server's traffic to that agentd over the one connection. Nothing inbound is ever opened.
- `veltic-host`, a command line for pairing, status, pausing, logs, doctor checks and installing the start-at-login service.
- The tray app (Tauri 2, a menu bar or system tray icon plus one window), which shows the same state and buttons. It talks to the daemon over a same-user local socket. Quitting the app never stops hosting, because the daemon is its own process.

The wire protocol between daemon and server lives in `packages/shared/src/domain/hosts.ts`. That file is the contract; the `crates/protocol` crate mirrors it with serde, and both sides test against the fixtures in `packages/shared/fixtures/host-protocol/`.

## The security model, in plain words

- Only your own workspaces are ever placed on your devices. The server enforces that; the daemon additionally refuses to reach anything except the agentds it started itself, each on a random loopback port.
- A workspace here runs as you, with full access to whatever you can access, the same as if you ran the agent's commands and builds in your own terminal. Xcode build scripts, package plugins and the apps themselves can read your files and reach the network. Only run projects you would build by hand. VM isolation is a later, stricter mode (`isolation: "vm"`); this version reports `isolation: "none"` and means it.
- The daemon scrubs credentials out of each agentd's environment (tokens, keys, secrets, cloud and GitHub variables, the SSH agent socket). That protects your shell's exported secrets from accidents; it is not a sandbox, because the files themselves (for example `~/.ssh`) are still readable, by design in this version.
- Pairing is a single-use code from the web app, good for ten minutes. The device token you get back lives in the OS keychain (Keychain, Secret Service, or Credential Manager), falling back to a mode 0600 file when no keychain exists; `veltic-host doctor` tells you which. The server stores only the token's hash. Removing the device in Veltic revokes the token, the daemon stops its workspaces' agentds, and their folders stay on disk for you.
- Hosted enrollment and the device socket use TLS with the platform trust store, including certificate and hostname checks. There is no certificate pinning in v0. The socket authenticates with the device token before upgrading; browser cookies do not authorize it, browser Origins are rejected, and a device token does not authorize the web app. The daemon sends no browser Origin or cookies.
- Streams to a workspace are flow-controlled with per-direction credit, so one slow or hostile stream cannot eat the daemon's memory or block the others. Workspace folders can only be deleted inside the workspaces directory, never through a symlink pointing elsewhere.
- The local control socket is same-user only (mode 0600 on macOS and Linux, a per-user named pipe on Windows). Anything running as you could already read the workspace folders, so it adds no new trust.

## Install a release build

Release builds come from [`.github/workflows/host-release.yml`](../../.github/workflows/host-release.yml) and are attached to GitHub Releases tagged `host-v<version>` at <https://github.com/veltic-dev/veltic/releases>. No release has been published yet; until one is, build from source (below). Every package contains the tray app, the `veltic-hostd` daemon and the `veltic-host` CLI.

| File                                                     | For                                                    |
| -------------------------------------------------------- | ------------------------------------------------------ |
| `veltic-host_<version>_linux_x86_64.deb`                 | Debian, Ubuntu 22.04 or newer and their derivatives    |
| `veltic-host_<version>_linux_x86_64.AppImage`            | other x86_64 Linux distributions                       |
| `veltic-host_<version>_macos_arm64[-unsigned].dmg`       | Apple silicon Macs, macOS 13 or newer                  |
| `veltic-host_<version>_macos_x86_64[-unsigned].dmg`      | Intel Macs, macOS 13 or newer                          |
| `veltic-host_<version>_windows_x64[-unsigned]-setup.exe` | Windows 10 and 11 on x64 (installs for your user only) |
| `SHA256SUMS.txt`                                         | the SHA-256 checksum of every file above               |

### Check the download before running it

```sh
sha256sum --check --ignore-missing SHA256SUMS.txt            # Linux
shasum -a 256 --check --ignore-missing SHA256SUMS.txt        # macOS
gh attestation verify veltic-host_0.1.0_linux_x86_64.deb --repo veltic-dev/veltic
```

On Windows, run `Get-FileHash .\veltic-host_0.1.0_windows_x64-unsigned-setup.exe -Algorithm SHA256` in PowerShell and compare the hash with that file's line in `SHA256SUMS.txt`.

The checksum only shows that the file matches the list published beside it. The attestation is the stronger check: GitHub signs (with Sigstore) a statement that this exact file was built by this repository's release workflow from a specific commit, and `gh attestation verify` checks it. GitHub only creates attestations for public repositories (or Enterprise Cloud), so they exist from the first release built after the repository went public; the workflow says so in its log when it skips them.

### What "unsigned" means

A file whose name ends in `-unsigned` was built by the same workflow, but carries no publisher certificate from Apple or Microsoft, because the project does not have one yet. It does not mean the file was modified. It means your operating system cannot tell you who made it, so the checksum and attestation above are how you check it instead. Never turn off Gatekeeper or SmartScreen globally to run it; the steps below allow this one app only.

**Linux.** Linux packages downloaded directly are not code signed, so Linux files carry no suffix; the checksum and attestation cover them. Install the deb with `sudo apt install ./veltic-host_<version>_linux_x86_64.deb` (it pulls in WebKitGTK and the AppIndicator library), which puts `veltic-host`, `veltic-hostd` and the app in `/usr/bin`. The AppImage needs no install: `chmod +x` it and run it. It needs FUSE 2 (`libfuse2`, or `libfuse2t64` on Ubuntu 24.04); without it run it with `--appimage-extract-and-run`. Because an AppImage runs from a temporary mount, the app copies `veltic-hostd` to `~/.local/share/veltic-host/bin` when it starts the daemon or installs start-at-login; after replacing the AppImage with a newer one, turn start-at-login off and on again so the copy is refreshed.

**macOS.** The unsigned disk image contains an ad-hoc signed app (Apple silicon refuses to run code with no signature at all) that Apple has not notarized, so Gatekeeper blocks the first launch. After checking the checksum:

1. Open the disk image and drag Veltic Host to Applications. Do this before the first launch: an app opened straight from Downloads or the disk image runs from a temporary, randomized location, and start-at-login would point there.
2. Open Veltic Host from Applications. macOS says it cannot verify the developer; choose Done, not Move to Trash.
3. Open System Settings, Privacy & Security, scroll down to Security, and choose Open Anyway next to the message about Veltic Host. Confirm with your password, then choose Open. ([Apple's instructions](https://support.apple.com/en-us/102445); on macOS 15 and later Control-click, Open no longer skips this.)

From Terminal, `xattr -dr com.apple.quarantine "/Applications/Veltic Host.app"` does the same for this one app. Know the cost: an ad-hoc signature changes with every release, so after each update macOS treats Veltic Host as a new app and asks again for its Keychain item (the device token) and the Local Network permission. A Developer ID signed release, or your own build signed with your Personal Team (below), keeps them.

**Windows.** SmartScreen shows "Windows protected your PC" for an unsigned installer. After checking the checksum, choose More info, then Run anyway. The installer is per-user and needs no administrator rights. If Smart App Control is on (Windows 11), it blocks unsigned apps outright with no per-app exception; on such a PC, wait for a signed release. The full Windows bundle has had the least end-to-end mileage of the three.

### Build from source: the fully trusted path

Building yourself means trusting only the source you read and your own toolchain. Check out the release tag, then build the bundle for your system (prerequisites per OS are in the sections below):

```sh
git clone https://github.com/veltic-dev/veltic && cd veltic
git checkout host-v0.1.0
pnpm install --frozen-lockfile
pnpm -F @veltic/host tauri build --bundles deb,appimage    # Linux; use dmg on macOS, nsis on Windows
```

Bundles land in `apps/host/target/release/bundle/`. The build first stages `veltic-hostd` and `veltic-host` beside the app.

### Which platform is ready

- **Linux x86_64 is ready first.** The deb and AppImage build and start in a headless smoke test, and Linux needs no paid signing. The release workflow builds them on Ubuntu 22.04 so they run on distributions with glibc 2.35 or newer.
- **macOS** builds as unsigned Apple silicon and Intel disk images today. They work after the Gatekeeper steps above, with the permission prompts after every update. Signed and notarized builds need an Apple Developer Program membership.
- **Windows** builds as an unsigned NSIS installer today, behind SmartScreen warnings. Signed builds need a code signing service or certificate.

### Making a release

1. Set the same version in `apps/host/Cargo.toml` (`workspace.package`), `apps/host/package.json` and `app/src-tauri/tauri.conf.json`. The workflow refuses mismatches.
2. When CI is green on that commit, push a tag: `git tag host-v0.1.0 && git push origin host-v0.1.0`. Host tags start with `host-v` so they never trigger the container image publishing that `v*` tags do.
3. The workflow builds every platform, writes `SHA256SUMS.txt`, attests the files when the repository is public, and uploads everything to a draft release. A manual run (Actions, Veltic Host release, Run workflow) builds the same files as workflow artifacts and, with "draft-release" ticked, uploads them to the draft for an existing tag. It never replaces the files of a published release.
4. Download a file or two, verify them as above, then publish the draft.
5. After the first release is published, set `HOST_DOWNLOADS_PUBLISHED` to `true` in `apps/web/src/lib/host-downloads.ts`, so Settings, Compute links to the releases page instead of saying downloads are not published yet.

### Signing: what it takes

Signing is off until its secrets exist, per platform, and a partial set fails the build rather than quietly shipping unsigned files.

**macOS: Apple Developer Program, 99 USD a year** (shown in local currency at enrollment; [Apple](https://developer.apple.com/programs/enroll/)). An individual enrolls with an Apple Account that has two-factor authentication and their legal name; an organization also needs a D-U-N-S number, a website on its own domain and the authority to sign for it. Then:

1. As the Account Holder, create a Developer ID Application certificate in Certificates, Identifiers & Profiles, export it from Keychain Access as a `.p12` with a password, and store `base64 -i cert.p12` as the secret `APPLE_CERTIFICATE` and the password as `APPLE_CERTIFICATE_PASSWORD`.
2. Store your Team ID as `APPLE_TEAM_ID`.
3. For notarization, create an App Store Connect API team key and store its Key ID as `APPLE_API_KEY_ID`, the Issuer ID as `APPLE_API_ISSUER` and the `.p8` file's contents as `APPLE_API_PRIVATE_KEY`. (Alternatively `APPLE_ID` and an app-specific password as `APPLE_PASSWORD`.)

The workflow then signs the app and both staged binaries with the hardened runtime, notarizes the app, and signs, notarizes and staples the disk image. The free Personal Team cannot issue Developer ID certificates or notarize.

**Windows: a code signing identity Microsoft trusts.** Signing does not remove SmartScreen warnings at once: reputation builds as releases signed with the same identity are downloaded, and since 2024 an EV certificate no longer skips that ([Microsoft Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)). The options, as of November 2026:

- **Azure Artifact Signing** (formerly Trusted Signing), about 9.99 USD a month for the Basic tier with 5,000 signatures, billed from account creation on a paid Azure subscription. Public Trust is open to organizations in the EU (Poland included), the UK, the US, Canada and some other countries, but to individual developers only in the US and Canada, so from Poland it needs a registered business. Identity validation takes 1 to 20 business days. This is what the workflow supports: create an Artifact Signing account, identity validation and Public Trust certificate profile ([quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)), an Entra app registration with the Artifact Signing Certificate Profile Signer role, then set the secrets `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID` and the repository variables `ARTIFACT_SIGNING_ENDPOINT` (for example `https://plc.codesigning.azure.net`), `ARTIFACT_SIGNING_ACCOUNT` and `ARTIFACT_SIGNING_PROFILE`. The workflow installs the `artifact-signing-cli` that Tauri documents and signs the app, the staged binaries and the installer.
- **SignPath Foundation**: free signing for qualifying open source projects, run through their managed pipeline after an application ([signpath.io](https://signpath.io)). It would replace the Artifact Signing step.
- **An OV certificate from a certificate authority**, typically 150 to 300 USD a year; since June 2023 the key must live on a hardware token or cloud HSM. Certum (a Polish CA) sells an Open Source Code Signing certificate for individuals from 49 EUR a year in the cloud ([Certum](https://shop.certum.eu/open-source-code-signing-on-simplysign.html)), but its SimplySign login needs a code from a phone, which suits signing by hand on your own Windows machine rather than unattended CI.

**Linux** needs nothing to buy.

**Auto-update** is not used: the app does not include Tauri's updater plugin and the workflow reads no updater key. Adding it later means the updater plugin, `bundle.createUpdaterArtifacts` and the public key from `pnpm -F @veltic/host tauri signer generate` in the Tauri config, the private key and its password as `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets passed to the build step, and a `latest.json` on each release. It should be an explicit product decision, not a side effect of a release.

## Build and run on macOS

You need:

- Xcode (for the simulator and builds; Command Line Tools alone cover the compilers): accept the licence and finish first launch if `doctor` asks (`sudo xcodebuild -license accept`, `sudo xcodebuild -runFirstLaunch`). hostd never runs those for you because it never runs as root.
- Node 22 or later (Homebrew, Volta, nvm and fnm installs are all found automatically, because a LaunchAgent starts with a nearly empty PATH).
- Rust via `rustup` (stable is fine), and pnpm with this repo's dependencies installed (`pnpm install` at the root).

Then, from `apps/host`:

```sh
cargo build                       # protocol, daemon, CLI
cargo test                        # includes a full mock control plane run
pnpm -F @veltic/host tauri:dev    # the tray app in development
```

For a real app bundle:

```sh
pnpm -F @veltic/host tauri:build
```

The build first stages `veltic-hostd` and the `veltic-host` CLI beside the app (`Contents/MacOS` in the bundle, placed but never run as Tauri sidecars). Sign with your own free Personal Team identity from Xcode (Accounts, your Apple ID, then use that "Apple Development" identity for the bundle id `dev.veltic.host`). This matters more than it sounds: an ad-hoc signature changes on every rebuild, and macOS then throws away the Keychain entry, the Local Network grant and other permissions each time. A stable self-signed or Personal Team signature keeps them.

Install start-at-login and pair, using the CLI that ends up beside the daemon (in a cargo build it is `target/debug/veltic-host`, and in the bundle `Contents/MacOS`):

```sh
veltic-host pair --server https://your-veltic.example --code XXXX-XXXX
veltic-host service install       # writes ~/Library/LaunchAgents/dev.veltic.hostd.plist
veltic-host doctor
veltic-host status
```

State lives in `~/Library/Application Support/Veltic Host` (the space is real; nothing passes it through a shell unquoted). Workspaces live in `~/Library/Developer/Veltic/workspaces/<id>`, excluded from Time Machine when `tmutil` allows. On first start on a Mac the daemon also installs two pinned helper tools for simulator work, AXe 1.8.0 (MIT) and serve-sim 0.6.3 (Apache-2.0), verifying the SHA-256 checksums pinned in `crates/hostd/src/tools.rs`. `veltic-host tools install` does the same on demand.

Every workspace uses its own `.veltic/tmp` directory for `TMPDIR`, `TMP` and `TEMP`. On a Mac, workspace shell wrappers select only that workspace's simulator and add its explicit `xcodebuild -destination` for simulator builds and tests. `xcrun simctl` uses the same assigned devices, including when a command says `booted`; commands targeting another workspace's device or all devices are refused. This prevents accidental simulator overlap. Host v0 still runs as your account, so commands using absolute tool paths can bypass these conveniences. Live simulator preview supports taps and swipes; held-touch input remains unavailable in the pinned adapter.

One macOS quirk to know: connecting to a server on your local network needs the Local Network permission for Veltic Host. `doctor` warns when your server URL is a LAN address. Tailscale addresses do not need it, and running the daemon from Terminal hides the issue entirely (Terminal is exempt), so test pairing from the installed service, not just from `veltic-host run`.

## Build and run on Linux

Same Rust and Node requirements, plus the Tauri libraries for the app (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev` on Debian-likes; the daemon and CLI need none of them). `cargo build`, `cargo test`, then:

```sh
veltic-host pair --server http://localhost:8790 --code XXXX-XXXX
veltic-host service install       # a systemd --user unit
```

State lives in `~/.local/share/veltic-host`, workspaces in its `workspaces/` folder. GNOME shows no tray icon without the AppIndicator extension, and a headless session without a D-Bus Secret Service uses the 0600 token file fallback, which `doctor` calls out.

Windows builds from the same tree (the daemon and CLI type-check and the device token goes to Credential Manager; start-at-login is an `HKCU` Run entry). The full bundle on Windows has not had the same end-to-end mileage yet.

## Pairing a Mac with a local dev API (LAN or Tailscale)

The control plane listens for hosts on its `HOST_LISTEN` address, for example `http://<pc-ip>:8790` when the API runs in dev on your Linux PC. From the Mac:

```sh
veltic-host pair --server http://192.168.1.20:8790 --code XXXX-XXXX
```

or the same with a Tailscale address (`http://100.x.y.z:8790`, or a `*.ts.net` name). Plain `http` is fine there (it becomes `ws://`, `https` becomes `wss://`), and hostd deliberately bypasses any `HTTP_PROXY` for loopback, LAN and Tailscale addresses. Over a LAN address, allow the Local Network prompt for Veltic Host when macOS asks. `veltic-host doctor` checks the server answers and reminds you about the permission.

The older `host:port` form, for example `192.168.1.20:8790`, also works and uses HTTP enrollment plus `ws://192.168.1.20:8790/host/v1/connect`. Explicit `http://` addresses use `/hosts/connect`, also accepted by the local device listener. This lets the app's HTTP origin work in development too.

## Pairing with the hosted instance

Use the address from your instance's Compute settings for both the app and CLI. The hosted URLs below are examples of an existing deployment; a self-hosted instance uses its own configured `API_ORIGIN` with the same enrollment and connection paths.

The instance operator enables devices with `VELTIC_HOSTS=on`. This exposes enrollment and `GET /hosts/connect` through the main API origin, so Coolify's existing HTTPS route to port 8787 carries the WebSocket. No extra public port or inbound connection to your Mac is needed. Production keeps the separate local/LAN device listener off unless the operator explicitly sets `HOST_LISTEN`.

In **Settings, Compute**, create a pairing code and copy the server address shown beside it. In the Veltic Host app, enter that address, for example `https://app.veltic.dev`, and the code. The CLI does the same:

```sh
veltic-host pair --server https://app.veltic.dev --code XXXX-XXXX
veltic-host service install
veltic-host doctor
veltic-host status
```

HTTPS server addresses enroll at `/host/v1/enroll` and connect to `wss://app.veltic.dev/hosts/connect`; use the origin itself without a path. The connection sends pings every 25 seconds to keep it active through the proxy. Pairing and connection attempts are rate-limited by IP. Removing the device in Compute closes its socket and revokes its credential. If devices are disabled on the instance, Compute explains that instead of issuing a pairing code.

## Developing here

- `cargo test` (or `pnpm -F @veltic/host test:rust`) runs the protocol fixture tests, the flow-control tests, and an integration test with an in-process mock control plane driving a real `agentd` (the files from `packages/sandbox/agentd`, run with your system Node).
- `pnpm -F @veltic/host check:rust` is format plus clippy with warnings denied. Root `pnpm typecheck`, `pnpm lint` and `pnpm test` never touch Rust, so they pass on machines without it. CI runs the Rust checks as their own job.
- Throwaway daemon beside a real one: set `VELTIC_HOST_DATA_DIR` (and optionally `VELTIC_HOST_WORKSPACES_DIR`) for both `veltic-hostd` and `veltic-host`.
- Logs: `veltic-host logs` for the daemon, `veltic-host logs --workspace <id>` for one agentd. Files sit in `<data>/logs/`.

## Layout

```text
apps/host/
  Cargo.toml            Cargo workspace (the tray app is built explicitly)
  package.json          @veltic/host for pnpm, scripts only
  crates/protocol/      the wire contract in Rust, fixture tested
  crates/hostd/         the daemon library plus the veltic-hostd binary
  crates/cli/           the veltic-host binary
  app/                  the Tauri app: src-tauri (Rust), ui (plain HTML/CSS/JS),
                        scripts (dev server, hostd staging for the bundle)
```
