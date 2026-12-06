# Veltic Host and Xcode: building, running and streaming iOS, macOS and Android apps on the developer's own machine · 2026-10-13

Evidence gathered on 2026-10-13 with a generic client (no login). It is not product direction: `IMPLEMENTATION_PLAN.md` §7.2 records decisions. Nothing here was run on a Mac. Every command comes from documentation, source code or other people’s reports, and the Phase 0 spike must confirm it. All recommendations and protocol shapes below are proposals as of 2026-10-13, not implemented capabilities or measured performance. Tool versions, provider behavior and licence readings are historical observations and need checking for the actual target.

The toolchain recorded on 2026-10-13: Xcode 27.0 (27A266a) shipped on 2026-09-14 and needs macOS 26.6 or later; Xcode 27.1 reached RC on 2026-10-05 ([xcodereleases.com](https://xcodereleases.com)). macOS 27 "Golden Gate" shipped on 2026-09-14. Xcode 27 replaced Simulator.app with **Device Hub** (`Xcode.app/Contents/Applications/DeviceHub.app`, bundle id `com.apple.dt.Devices`). `simctl` still works, and `devicectl` now also manages simulators ([Bitrise, 2026-06-18](https://bitrise.io/blog/post/wwdc-2026-device-hub-and-what-it-means-for-ci-cd), [Expo issue 46671](https://github.com/expo/expo/issues/46671)).

## Recommendation

### Proposed MVP toolset for the iOS Simulator

hostd shells out to Apple's public tools for everything they can do. It adds two pinned open-source helpers that use CoreSimulator's private APIs for what Apple has no CLI for: input, the accessibility tree and low-latency video.

| Step | Tool | Why |
| --- | --- | --- |
| Build | `xcodebuild` | Public, headless, no signing needed for the simulator |
| Devices, install, launch, screenshot, logs, settings | `xcrun simctl` | Public, headless, works without Device Hub open |
| Agent input and UI tree | [AXe](https://github.com/cameroncooke/AXe) 1.8.0 (MIT, 2026-07-20) | One CLI; taps by accessibility id or label; JSON tree; supports Xcode 26 and 27 |
| Live view and human input | [serve-sim](https://github.com/expo/serve-sim) 0.6.3 (Apache-2.0, Expo, 2026-10-09) | IOSurface capture, VideoToolbox H.264 in a WebCodecs-ready framing, HID input socket |
| Fallback video | [idb](https://github.com/facebook/idb) 1.7.0 (MIT, 2026-10-13) `video-stream --format h264` | Annex-B H.264 on stdout; very active again in 2026 |

None of these needs Screen Recording or Accessibility permission, because they read the simulator through CoreSimulator rather than the window server (inferred from how they work; confirm in the spike).

The exact commands, with `$SIM` a simulator UDID and `$W` the workspace's directory on the Mac:

```sh
# Preflight (report in capabilities; never fix silently)
xcode-select -p; xcodebuild -version
xcodebuild -checkFirstLaunchStatus      # non-zero: the owner runs `sudo xcodebuild -runFirstLaunch`
xcrun simctl list runtimes -j           # no iOS runtime: `xcodebuild -downloadPlatform iOS`

# A Veltic-owned device per workspace, so the developer's own simulators are untouched
xcrun simctl list devicetypes -j
SIM=$(xcrun simctl create "Veltic <workspace>" com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro com.apple.CoreSimulator.SimRuntime.iOS-27-0)
xcrun simctl bootstatus "$SIM" -b       # boots if needed and waits until ready

# Discover and build (no signing flags: simulator builds sign ad hoc with no team)
xcodebuild -list -json -project App.xcodeproj        # or -workspace, or run in a Package.swift directory
xcodebuild build -project App.xcodeproj -scheme App -configuration Debug \
  -destination "platform=iOS Simulator,id=$SIM" \
  -derivedDataPath "$W/DerivedData" -clonedSourcePackagesDirPath "$W/SourcePackages" \
  -resultBundlePath "$W/results/$JOB.xcresult" \
  -skipMacroValidation -skipPackagePluginValidation COMPILER_INDEX_STORE_ENABLE=NO
xcrun xcresulttool get build-results --path "$W/results/$JOB.xcresult"   # errors and warnings as JSON
APP="$W/DerivedData/Build/Products/Debug-iphonesimulator/App.app"
BUNDLE=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist")

# Install, launch, stop
xcrun simctl install "$SIM" "$APP"
SIMCTL_CHILD_API_URL=http://127.0.0.1:4100 xcrun simctl launch --terminate-running-process \
  --stdout="$W/logs/app.out" --stderr="$W/logs/app.err" "$SIM" "$BUNDLE" -SomeLaunchArg YES
xcrun simctl terminate "$SIM" "$BUNDLE"
xcrun simctl openurl "$SIM" myapp://route

# Screenshot (PNG on stdout; downscale to about 800 px JPEG before it reaches a model)
xcrun simctl io "$SIM" screenshot --type=png -

# UI tree and input (AXe coordinates are points, not pixels)
axe describe-ui --udid "$SIM"
axe tap --id loginButton --udid "$SIM"          # or --label "Continue", or -x 120 -y 300
axe swipe --start-x 200 --start-y 650 --end-x 200 --end-y 250 --duration 0.3 --udid "$SIM"
printf '%s' "$TEXT" | axe type --stdin --udid "$SIM"
axe button home --udid "$SIM"                   # home, lock, side-button, siri, apple-pay
axe key 40 --udid "$SIM"                        # HID keycode (40 is Return)
axe gesture swipe-from-left-edge --udid "$SIM"  # scroll-up/down/left/right, swipe-from-*-edge

# Logs (unified log as one JSON object per line; print() goes to the --stdout file above)
xcrun simctl spawn "$SIM" log stream --style ndjson --level debug --predicate 'process == "App"'

# Simulator state
xcrun simctl ui "$SIM" appearance dark
xcrun simctl status_bar "$SIM" override --time 9:41 --batteryState charged --batteryLevel 100
xcrun simctl privacy "$SIM" grant photos "$BUNDLE"
xcrun simctl location "$SIM" set 52.2297,21.0122
xcrun simctl push "$SIM" "$BUNDLE" payload.apns
```

Things that look reasonable but are wrong:

- `CODE_SIGNING_ALLOWED=NO` skips the step that embeds simulated entitlements, so Keychain calls fail with -34018 in an app that otherwise launches. A simulator build needs no team or certificate; pass no signing flags at all ([measured on Xcode 26.3](https://github.com/f1uke/agent-orchestrator/pull/313)).
- A second `simctl launch` of a running app is a silent no-op, so always pass `--terminate-running-process` ([twocentstudios](https://twocentstudios.com/2025/12/27/closing-the-loop-on-ios-with-claude-code/), [serve-sim README](https://github.com/expo/serve-sim)).
- `simctl io recordVideo` writes a QuickTime file and can no longer stream to a pipe ([Apple forums 694901](https://developer.apple.com/forums/thread/694901)). It suits recordings, not a live view.
- `-skipMacroValidation` and `-skipPackagePluginValidation` only skip Xcode's "Trust & Enable" prompt; they do not turn off any sandbox. Headless builds need them, and they mean every macro and plugin in the repo is trusted.
- Tools that use private simulator APIs break on Xcode releases: Xcode 27 moved SimulatorKit, which broke AXe and MobileBuildMCP until they shipped fixes ([AXe PR 60](https://github.com/cameroncooke/AXe/pull/60), [MobileBuildMCP 2.7.0 changelog](https://github.com/getsentry/MobileBuildMCP/blob/main/CHANGELOG.md)). Pin versions per Xcode major and fall back to `simctl` for screenshots and launch.

New iOS apps should be an Xcode project with buildable folders (Xcode 16+, `PBXFileSystemSynchronizedRootGroup`), so adding a Swift file never edits `project.pbxproj` ([how they work](https://pepicrft.me/blog/how-synchronized-groups-work-at-the-pbxproj-level/)). A plain Swift package builds libraries and tests for the simulator through `xcodebuild -scheme`, but produces no installable `.app`.

### Live view

Use serve-sim's AVCC stream and relay it through hostd. serve-sim registers SimulatorKit screen callbacks, polls the IOSurface at 60 Hz, and encodes with VideoToolbox (High profile, real time, no frame reordering; defaults 60 fps and 6 Mbps). Its `/stream.avcc` endpoint sends chunks of a 4-byte big-endian length, a 1-byte tag and a payload: `0x01` avcC description, `0x02` keyframe, `0x03` delta frame, `0x04` a JPEG painted on connect ([StreamFormat.swift](https://github.com/expo/serve-sim/blob/expo/packages/serve-sim/Sources/SimNative/StreamFormat.swift)). That maps directly onto a binary WebSocket and a WebCodecs `VideoDecoder` drawing to a canvas, which Chrome 94+, Firefox 130+ and Safari 16.4+ support ([MDN compatibility data](https://developer.mozilla.org/en-US/docs/Web/API/VideoDecoder)).

- hostd starts serve-sim on loopback (`--detach`, `--codec h264`, `--video-fps 30`, `--video-bitrate 2500000`, `--max-dimension 1280` for remote viewing), reads the helper's AVCC stream, and forwards the chunks unchanged on a stream channel to the control plane, which forwards them to the owner's browser. Veltic's own capability token, expiry and revocation guard the channel. serve-sim's token is not used, because its loopback modes don't accept one.
- The browser sends pointer and key events as normalized 0..1 coordinates on the same channel, and hostd passes them to serve-sim's HID WebSocket.
- A late viewer gets the stored description and a forced keyframe. When the relay falls behind, it drops delta frames until the next keyframe and never queues.
- The alternatives are worse. Periodic `simctl` screenshots manage a few frames a second. AXe's `stream-video` is screenshot-based MJPEG capped at 30 fps. Capturing the Device Hub window with ScreenCaptureKit needs the window open, Screen Recording permission and cropping. serve-sim's WebRTC mode (opt-in, LiveKit) is better on lossy networks but needs ICE and TURN; keep it for later.
- Inside a macOS VM, VideoToolbox H.264 may be unavailable; serve-sim then needs MJPEG or software VP8 over WebRTC ([webrtc-architecture.md](https://github.com/expo/serve-sim/blob/expo/packages/serve-sim/docs/webrtc-architecture.md)).
- serve-sim needs Node 20+ on an Apple Silicon Mac. Once the path works, replace it with a small Swift helper in Veltic Host that reuses its Apache-2.0 capture and HID code and writes the same framing to stdout, removing Node and the extra localhost server. Until then, its loopback HID socket can be driven by any local process, including the app under test, since simulator apps share the Mac's network stack.
- Tap-to-photon latency is not published anywhere. Measure it in the spike; aim for under 150 ms on a LAN or Tailscale.

### Isolation: MVP default and strict mode

**MVP default (owner only, dogfood):**

- Builds and the simulator run as the owner from a LaunchAgent in their GUI session, in a per-workspace directory.
- Each workspace gets its own DerivedData, SourcePackages and Veltic-created simulator. Delete them when the workspace is deleted.
- No outer Seatbelt profile. Apple's own deny-default sandboxes for SwiftPM manifests, package plugins and Swift macros stay on.
- The environment is scrubbed: no Veltic, GitHub or cloud credentials, and no `SSH_AUTH_SOCK`.
- The device asks once per project: "Builds from this project run code on this Mac as you." Only the owner's own workspaces are scheduled there (invariant).
- Say plainly what this means: Run Script phases, package plugins, macros and the app itself can read the owner's files and reach the network, the same as building the repo by hand.

An outer Seatbelt profile around `xcodebuild` is not worth it:

- macOS refuses a nested `sandbox_apply`, so the inner sandboxes must be turned off: `OTHER_SWIFT_FLAGS='$(inherited) -disable-sandbox'`, `-IDEPackageSupportDisableManifestSandbox=1` and `-IDEPackageSupportDisablePluginExecutionSandbox=1`. The last is reported to be unreliable.
- With the macOS 27 SDK, `@State` is a macro, so every SwiftUI build runs the macro plugin server and breaks under any outer sandbox ([pounce PR 146](https://github.com/hausfold/pounce/pull/146)).
- CoreSimulator launches the simulated app outside the caller's sandbox, so the run step is not confined anyway ([lite-sandbox PR 72](https://github.com/gartnera/lite-sandbox/pull/72), [Codex issue 4987](https://github.com/openai/codex/issues/4987)).

**Strict mode (later; required before anyone else's code runs on a Mac):**

- A macOS VM with Xcode: [Tart](https://github.com/openai/tart) 2.40.1, or [lume](https://github.com/trycua/cua) (MIT), or Veltic's own Virtualization.framework wrapper.
- It shares only the workspace directory (virtiofs `--dir`), filters egress (Softnet), and runs commands with `tart exec`. Keep one warm VM and clone it per session; APFS clones are nearly free.
- Costs:
  - downloads of 62 to 69 GB and virtual disks of 85 to 140 GB for `macos-*-xcode:27`;
  - about 10 to 15 s to boot;
  - the reviewed framework and licence documentation indicated a two-guest limit; verify both for the target version and use.
- The 2026-10-13 review found Tart under OpenAI ownership and FSL-1.1-ALv2 with a competing-use restriction. Check the exact version’s licence and intended use before bundling it.
- A dedicated macOS user is a weaker middle step: the simulator still needs that user's own GUI session.

### Veltic Host app and daemon

**Proposed MVP, built from source on a developer-controlled Mac:**

- A tray-only Tauri 2.12 app (`tauri` 2.12.3, 2026-10-10) with `ActivationPolicy::Accessory` and windows opened on demand.
- `veltic-hostd` sits inside the bundle at `Contents/MacOS` and runs as a user LaunchAgent with `KeepAlive` and `AssociatedBundleIdentifiers`. It is not a Tauri sidecar, because the shell plugin kills sidecars when the UI exits.
- The UI talks to hostd over a Unix socket.
- Sign both with one stable identity: a free Apple Development (Personal Team) certificate or a self-signed one, with a fixed bundle id. Ad-hoc signatures change on every rebuild and lose Keychain, TCC and Local Network grants each time.
- An unsigned local build does run: Apple Silicon only needs the linker's ad-hoc signature, and a local build has no quarantine flag.
- **Local Network permission needs a separate test.** A launchd agent connecting to a LAN server (for example, 192.168.x.x) needs it, attributed to the app. Put `NSLocalNetworkUsageDescription` in the app's Info.plist. Tailscale addresses don't need it, because a VPN interface is not a local network. Processes started from Apple's Terminal are exempt, so `tauri dev` hides the problem ([TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)).
- Device token: Keychain through `keyring-core` 1.0.1 with `apple-native-keyring-store` (file-based keychain), falling back to a 0600 file. Skip the updater.

**Proposed signed distribution, after the local build spike:**

- Developer ID and notarization.
- hostd registered with `SMAppService.agent(plistName:)`; when `requiresApproval`, open Login Items settings.
- `tauri-plugin-updater` with a minisign key; losing the key strands every install.
- A Secure Enclave key through a CryptoKit shim; persistent keychain Secure Enclave keys need a restricted entitlement.
- Windows: per-user, through the HKCU Run key or a logon task.
- Linux: a `systemd --user` unit (lingering optional) with an AppIndicator tray. GNOME shows no tray without its extension, and Secret Service fails without a D-Bus session, so keep the file fallback.

### Proposed host and control-plane protocol changes

- **Capabilities, reported at enrollment and on change:**
  - OS, version and architecture;
  - each Xcode (path, version, build) and the selected one;
  - license and first-launch state, simulator runtimes and device types;
  - free disk and memory;
  - tool versions and health (AXe, serve-sim, idb);
  - Android SDK, emulator and acceleration state;
  - TCC state (only for macOS-app mode).

  Missing pieces become visible setup states, never a fake launch (§7).
- **Job kinds.** Each carries an operation id, workspace and owner scope, expected revision and expiry:
  - `source.sync`
  - `ios.build`
  - `sim.ensure`, `sim.boot`, `sim.shutdown`, `sim.erase`, `sim.delete`
  - `app.install`, `app.launch`, `app.terminate`, `sim.openurl`
  - `sim.screenshot`, `sim.ui.describe`, `sim.input`
  - `sim.settings` (appearance, status bar, privacy, location, push)
  - `logs.subscribe`
  - `stream.open`, `stream.close`
  - `port.forward`
  - `artifact.put`
  - `host.doctor`
  - `job.cancel`
  - later `mac.*` and `android.*` equivalents
- **Build binding.** `ios.build` names the synced source tree id. Its result carries that tree id, the Xcode build, SDK, runtime, scheme and configuration, plus `{status, errors[], warnings[], appPath, bundleId, durationMs}` and references to the log and `.xcresult`. That satisfies "artifacts bound to exact revisions" and lets the UI say when a running app is older than the source.
- **Coordinates.** Every input names its space. Agent actions use points (AXe and the accessibility tree); browser input uses normalized 0..1 (serve-sim).
- **Screenshot payload.** Pixel size, point size, scale and orientation. MobileBuildMCP rotates landscape `simctl` screenshots itself, so hostd should normalize orientation.
- **Streams are a separate binary channel** from job RPC, with keyframe-on-join and drop-to-keyframe backpressure. Stream frames, screenshots and logs are private workspace data: owner only, revoked live like PTYs (invariants 4 and 11).
- **Port forwarding is part of the protocol.** The app in the simulator shares the Mac's loopback, so hostd listens on `127.0.0.1:<port>` and tunnels to the workspace's backend in its cloud sandbox. Android uses `adb reverse tcp:<port> tcp:<port>` to the same listener.
- **Resource limits travel with jobs:**
  - one `xcodebuild` per workspace (DerivedData locks);
  - booted simulators cost a few GB each, so cap them (two on a 16 GB Mac);
  - shut idle simulators down.
- **Permissions to request:**
  - iOS Simulator work: none beyond Local Network on a LAN.
  - macOS-app mode, requested only when enabled: Screen Recording, Accessibility and PostEvent.
- **Veltic's agent tools** mirror MobileBuildMCP's names and shapes (`build_run_sim`, `screenshot`, `snapshot_ui`, `tap`, `swipe`, `type_text`, `button`, logs). They reach every harness through Veltic's MCP server and route to hostd jobs. Don't run MobileBuildMCP itself on the Mac: it also exposes LLDB commands, `swift_package_run` and project scaffolding (an open shell in effect), and sends Sentry telemetry unless turned off.

### Getting the code to the Mac

Use git objects, not rsync or tarballs:

1. agentd snapshots the working tree into a temporary index: `GIT_INDEX_FILE=$tmp git add -A && git write-tree`. This respects `.gitignore` and includes untracked files, matching the WIP-ref rule in §7.2. The tree id is the build's source identity.
2. agentd commits the tree on a private sync chain (`git commit-tree <tree> -p <previous sync commit>`). The first commit has no parent, so repository history never travels.
3. It streams `git bundle create - <new> ^<commit the Mac has>` through the control plane; the Mac never talks to the sandbox directly. Edits produce bundles of a few KB.
4. hostd runs `git bundle unbundle -` into a bare repository per workspace, then `git read-tree -u --reset <commit>` into the source directory. That writes only changed files and removes deleted ones, so file timestamps stay put and Xcode's incremental builds stay incremental.
5. If a build changes tracked files (`Package.resolved`, an Xcode-upgraded `project.pbxproj`), hostd returns the diff for the agent to apply; it never writes back silently. Secrets in ignored files never move. A repository that generates its project (XcodeGen, Tuist) declares that as a pre-build step.

Layout on the Mac, outside the TCC-protected Desktop, Documents and Downloads folders:

```text
~/Library/Application Support/Veltic Host/          settings (device token in the Keychain)
~/Library/Developer/Veltic/workspaces/<workspace>/
  sync.git/  src/  DerivedData/  SourcePackages/  results/<job>.xcresult  logs/  artifacts/
~/Library/Logs/Veltic Host/
```

Exclude the workspaces directory from Time Machine (`tmutil addexclusion`). Evict DerivedData first under a size cap, since it rebuilds. Deleting a workspace removes its directory and its simulators (`simctl delete`).

### macOS apps (after the iOS path)

- **Build and run:** `xcodebuild build -scheme App -destination 'platform=macOS' -derivedDataPath "$W/DerivedData"`, then `open -n App.app` or run `App.app/Contents/MacOS/App` directly.
- **Capture:** ScreenCaptureKit with `SCContentFilter(desktopIndependentWindow:)`. It keeps capturing occluded, off-screen or other-Space windows, pauses on minimize, and leaves out menus, sheets and popovers ([WWDC22 10155](https://developer.apple.com/videos/play/wwdc2022/10155/)). Use `screencapture -l <windowID> -o -x` for single frames.
- **Input:**
  - AX actions (`AXPress`, setting `AXValue`) work in the background without moving the cursor, but some report success without effect, so check afterwards.
  - Real events (`CGEventPostToPid`) are unreliable unless the app is frontmost, so they disturb the user. Offer them only as an explicit "take over" mode, or in the strict-mode VM.
- **Permissions:** Screen Recording, Accessibility and PostEvent, held by the signed Veltic Host app. Sequoia's periodic Screen Recording re-approval prompt likely still applies.

### Android (secondary)

- **Toolchain:** AGP 9.4.1 needs Gradle 9.6+ and JDK 17; Gradle 9.8.1 is current.
  - Build: `./gradlew :app:assembleDebug`.
  - SDK packages: `sdkmanager "platform-tools" "emulator" "platforms;android-36" "system-images;android-36;google_apis;arm64-v8a"` (`x86_64` on Intel and AMD hosts).
  - AVD: `echo no | avdmanager create avd -n veltic36 -k "<system image>" -d pixel_8 --force`.
- **Emulator** 37.2.12: `emulator -avd veltic36 -no-window -no-audio -no-boot-anim -no-snapshot-save -gpu auto`.
  - `swiftshader_indirect` is deprecated.
  - Acceleration: KVM on Linux (user in the `kvm` group), Hypervisor.framework on macOS, WHPX on Windows. AEHD retires on 2026-12-31.
  - It cannot run inside the libkrun or WSL guest, so it runs natively beside it, as §7.2 says.
  - Wait for boot with `adb wait-for-device shell 'while [ -z "$(getprop sys.boot_completed)" ]; do sleep 1; done'`.
- **adb:**
  - install and launch: `adb install -r app.apk`, `adb shell am start -W -n pkg/.MainActivity`;
  - screenshot: `adb exec-out screencap -p`;
  - input: `adb shell input tap|swipe|text|keyevent`;
  - UI tree: `adb exec-out uiautomator dump /dev/tty`. It fails on screens that never idle; Compose test tags appear only with `testTagsAsResourceId`;
  - logs: `adb logcat`.
- **Live view:** run only the [scrcpy](https://github.com/Genymobile/scrcpy) 5.0.1 server (Apache-2.0) and read raw H.264 from its adb-forwarded socket:
  1. `adb push scrcpy-server-v5.0.1 /data/local/tmp/scrcpy-server.jar`
  2. `adb forward tcp:<p> localabstract:scrcpy`
  3. `adb shell CLASSPATH=/data/local/tmp/scrcpy-server.jar app_process / com.genymobile.scrcpy.Server 5.0.1 tunnel_forward=true audio=false control=false raw_stream=true max_size=1280`

  The same WebCodecs decoder then serves both platforms (Annex B without a description). The server checks its exact version and the protocol is declared unstable, so pin it.
- **Where to build:** Gradle scripts run arbitrary code too. Where a cloud sandbox has 4 GB or more, build the APK there (same Linux toolchain, no trust in the host needed) and send only the APK. Otherwise build on the host under the same consent as Xcode.

## 1. Tauri 2 and the daemon

Checked against crates.io, npm and Tauri's source on 2026-10-13.

- **Versions:** `tauri` 2.12.3 and `@tauri-apps/api` 2.12.3 (2026-10-10), `tauri-cli` 2.12.2. 2.12.0 (2026-09-26) moved to edition 2024 (MSRV 1.90), bumped `tray-icon` to 0.25 and `muda` to 0.20 (fixing macOS 27 swallowing left clicks on tray menus), and fixed a channel IPC advisory (GHSA-w28w-mhc8-qvjv). Tauri 3.0 alphas exist without an announcement; stay on 2.x.
- **Plugins:** autostart 2.7.0, single-instance 2.5.3, updater 2.13.3, deep-link 2.6.1, shell 2.5.0, stronghold 2.4.0. Stronghold has no deprecation notice, but a maintainer said in 2023 it would leave in v3 ([discussion 7846](https://github.com/orgs/tauri-apps/discussions/7846)); avoid it.
- **Tray:** the `tray-icon` feature plus `TrayIconBuilder::new().menu(&m).build(app)`. Hide the Dock icon with `set_activation_policy(ActivationPolicy::Accessory)`; `LSUIElement` in a merged Info.plist avoids a flash at launch. On Linux, tray click events never fire (only the menu), building needs `libayatana-appindicator3`, and GNOME needs the AppIndicator extension ([Tauri system tray](https://v2.tauri.app/learn/system-tray/)).
- **Daemon placement:** sidecars (`externalBin`, which needs a target-triple suffix) are killed on `RunEvent::Exit`, so they only suit helpers that live with the UI. `externalBin` remains useful for placing and signing hostd in `Contents/MacOS`.
  - `SMAppService.agent(plistName:)` (macOS 13+) needs the plist in `Contents/Library/LaunchAgents` with `BundleProgram`. It fails from a translocated copy and needs user approval.
  - A legacy `~/Library/LaunchAgents` plist works with any signature but shows as "Unknown Developer" without `AssociatedBundleIdentifiers` and a matching Team ID.
  - Apple DTS reportedly says ad-hoc signing breaks SMAppService (search excerpt only).
- **Crates:**
  - [`service-manager`](https://github.com/chipsenkbeil/service-manager-rs) 0.11.0 (MIT OR Apache-2.0) installs user services for launchd and systemd, using legacy `launchctl load` on macOS; on Windows `sc.exe` has no user-level services.
  - `smappservice-rs` 0.1.3 (MIT) wraps SMAppService but has had no release for 16 months.
  - `tauri-plugin-autostart` writes a LaunchAgent or an AppleScript login item on macOS, the Run key on Windows and an XDG autostart file on Linux. It does not expose SMAppService.
- **Comparable apps:**
  - Ollama registers an SMAppService agent that relaunches the app, which spawns `ollama serve`.
  - Docker Desktop runs an unprivileged `com.docker.backend`.
  - Coder Desktop and Tailscale's open-source variant use root LaunchDaemons for networking.
  - None of them makes the UI the daemon's parent.
- **Single instance and deep links:** single-instance uses a D-Bus name on Linux, a mutex and `WM_COPYDATA` on Windows, and a Unix socket on macOS, and must be the first plugin. Enrollment links (`veltic://enroll?code=`) arrive as argv on Linux and Windows (enable single-instance's `deep-link` feature) and as an open-URL event on macOS.
- **Updater:** signatures cannot be turned off. Use minisign keys from `tauri signer generate`, `TAURI_SIGNING_PRIVATE_KEY` set in the environment, and `createUpdaterArtifacts: true` ([updater](https://v2.tauri.app/plugin/updater/)).
- **macOS dev builds:**
  - Command Line Tools, rustup and Node are enough.
  - Without a configured identity the bundler leaves only linker ad-hoc signatures; `"signingIdentity": "-"` ad-hoc signs the bundle.
  - [TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements): an ad-hoc designated requirement "is tied to that specific version of the code", which is why grants reset on rebuild.
  - `tauri dev` runs an unbundled binary that macOS 27 attributes to the parent terminal (an unmerged Tauri branch of 2026-10-11), so permission behaviour in dev is not representative.
- **TCC attribution:** TCC charges a request to the responsible process ([Qt blog](https://www.qt.io/blog/the-curious-case-of-the-responsible-process)). A bare binary launched by launchd is its own responsible process, and on macOS 26.1 such binaries reportedly don't appear in the Screen Recording list. Keep hostd inside the app bundle.
- **`keyring`:**
  - 4.2.0 (2026-08-29); the repository moved to `open-source-cooperative`.
  - The maintainers recommend `keyring-core` plus explicit stores. The Apple store's `protected` mode needs a provisioning profile, otherwise -34018.
  - v3 silently fell back to a mock store without platform features.
  - Pitfalls:
    - file-based keychain ACLs follow the code signature, so ad-hoc rebuilds prompt;
    - the data protection keychain needs entitlements and a login context ([TN3137](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains));
    - Linux Secret Service needs a D-Bus session and an unlocked collection;
    - keyutils loses data at reboot;
    - Windows credential blobs stop at 2,560 bytes.

## 2. Xcode and the Simulator from a daemon

**Headless operation.**

- `simctl boot` never opened a window, and with Xcode 27 there is no Simulator.app to open. Device Hub is a front end over `simctl` and `devicectl`.
- A Device Hub window and serve-sim can show the same simulator at once ([SwiftLee, 2026-09-07](https://www.avanderlee.com/ai-development/the-ios-simulator-inside-cursor-claude-code-and-codex/)).
- Apple's archived testing guide says simulators need an Aqua (GUI login) session. One practitioner boots and screenshots simulators from launchd background sessions on a headless Mac with no login ([xcode-remote, 2026-07-08](https://edc.me/posts/introducing-xcode-remote/)).
- Running hostd as a LaunchAgent in the owner's session avoids the question. A Mac mini used as a host should log in automatically.

**`devicectl` additions for simulators in Xcode 27:** orientation get and set, display info, biometrics enrollment and match, and memory warnings. Some, such as file copy and profiles, still fail on simulators.

**Build output:**

- `xcresulttool get build-results` replaced the legacy object graph in Xcode 16; the legacy form needs `--legacy` and reads Xcode 26+ bundles badly ([Flutter PR 172596](https://github.com/flutter/flutter/pull/172596)).
- `xcodebuild -list -json` and `-showBuildSettings -json` give schemes and products.
- MobileBuildMCP builds the same way: `-skipMacroValidation`, `-destination platform=iOS Simulator,id=…`, a per-project `-derivedDataPath`, and `COMPILER_INDEX_STORE_ENABLE=NO` for tests.

**`simctl` reference:**

- `screenshot` accepts `-` for stdout and `--type=png|jpeg|tiff|bmp|gif`.
- `launch` takes `--console-pty`, `--stdout`, `--stderr` and `--terminate-running-process`. App environment variables use the `SIMCTL_CHILD_` prefix; there is no `--env`. Everything after the bundle id goes to the app.
- `log stream --style ndjson` inside `simctl spawn` is what SweetPad and other tools parse ([SweetPad](https://sweetpad.hyzyla.dev/docs/simulators/)). Stop it with SIGTERM, not SIGKILL, or the stream keeps running in the simulator.

**Agent tools compared:**

| Tool | Licence, version, date | What it is | Use in Veltic |
| --- | --- | --- | --- |
| [MobileBuildMCP](https://github.com/getsentry/MobileBuildMCP) (was XcodeBuildMCP) | MIT, 2.7.1, 2026-09-23, Sentry | MCP server and CLI: build, run, test, LLDB, simulator settings, UI automation through AXe, `simctl` screenshots downscaled to 800 px JPEG | Copy its tool shapes; don't run it whole |
| [AXe](https://github.com/cameroncooke/AXe) | MIT, 1.8.0, 2026-07-20 | CLI over idb's FBSimulatorControl: tap by id, label or point, swipe, gesture presets, type, keys, buttons, `describe-ui` JSON, screenshots, MJPEG stream | Agent input and UI tree |
| [serve-sim](https://github.com/expo/serve-sim) | Apache-2.0, 0.6.3, 2026-10-09, Expo | Swift capture, AVCC/MJPEG/WebRTC video, HID socket, `/ax` tree, logs, privacy including push permission, camera injection; arm64 only | Live view and human input |
| [idb](https://github.com/facebook/idb) | MIT, 1.7.0, 2026-10-13, Meta | Companion plus Python client; `video-stream --format h264` (Annex B), `ui` commands; near-daily releases | Fallback video |
| [agent-device](https://github.com/callstack/agent-device) | MIT, 0.21.27, 2026-10-12, Callstack | Ref-based accessibility snapshots for iOS, Android, macOS and others; XCTest for iOS interactions; a remote proxy for a device host | Closest open-source analogue to Veltic Host; watch it |
| [mobile-mcp](https://github.com/mobile-next/mobile-mcp) | Apache-2.0, 1.0.10, 2026-10-11 | iOS simulator and Android through `mobilecli` (FSL-1.1) | Licence of the core rules it out for bundling |
| Xcode's `xcrun mcpbridge` | Apple, Xcode 26.3+ | Xcode's own tools: build, tests, `RenderPreview` for SwiftUI previews; needs Xcode open with the project and Automation permission ([overview](https://rudrank.com/exploring-xcode-using-mcp-tools-cursor-external-clients), [hang report](https://github.com/anthropics/claude-code/issues/23550)) | Later, optional: previews without running the app |

**What other products do (2026):**

- Claude Code Desktop shows serve-sim through a `launch.json` entry.
- Expo runs serve-sim in EAS cloud simulator sessions and the `expo-device-hub` plugin.
- RocketSim 17 (commercial) streams the simulator to the IDE browser with an agent skill and CLI.
- Cursor's "My Machines" runs an outbound worker on your Mac so cloud agents' tool calls, including simulators, execute there ([guide, 2026-09](https://flaviocopes.com/cursor-self-hosted-agents/)).
- Callstack's agent-device sells the same host pattern with a proxy and a tunnel.
- None of them isolates the build on the Mac.

## 3. macOS apps

- **Signing for local runs:** ad-hoc signing is Xcode's "Sign to Run Locally". Ad-hoc builds lose Keychain and TCC grants on rebuild, so an app under test that requests permissions keeps prompting unless built with the Personal Team identity.
- **ScreenCaptureKit:** `SCContentFilter(desktopIndependentWindow:)` since macOS 12.3; `SCScreenshotManager` since 14.0. `CGWindowListCreateImage` is deprecated.
- **Screen Recording consent:** Sequoia's periodic re-approval is reported to persist in Tahoe; nothing confirms either way for macOS 27. The `persistent-content-capture` entitlement is restricted to remote-desktop apps by request. MDM can't grant Screen Recording, only let standard users approve it.
- **Input:**
  - XCUITest on macOS drives the real cursor and keyboard.
  - [Peekaboo](https://github.com/openclaw/Peekaboo) (MIT, 4.9.2) does background AX clicks. It warns that capture from SSH or a LaunchAgent can return only the wallpaper, and works around that with a GUI-session bridge.
  - Cua's driver and lume are MIT.
  - TCC tracks PostEvent separately from Accessibility (`CGRequestPostEventAccess`).

## 4. Isolation

- **Seatbelt:** `sandbox-exec` is marked deprecated but works on Tahoe and macOS 27, and Apple's toolchain depends on it. swiftc runs macro plugins under a deny-default profile, and SwiftPM sandboxes manifests and plugins with no network unless declared.
- **Who uses Seatbelt for agents:**
  - Claude Code ([`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime), Apache-2.0, 0.0.79): listed write paths, network through filtering proxies. Its documented iOS fix is `sandbox.network.allowMachLookup: ["com.apple.coresimulator.*"]` ([docs](https://code.claude.com/docs/en/sandboxing)).
  - Codex: a deny-default `seatbelt_base_policy.sbpl`.
  - Cursor 2.0.
- **Bazel:** `darwin-sandbox` works but is slow, so most iOS teams use `--spawn_strategy=local`. rules_swift passes `-disable-sandbox` because of nesting.
- **Nesting:** a process under a profile with any deny rule cannot apply another (macOS 26 refuses regardless of the outer profile, [swift-source-compat-suite PR 1078](https://github.com/swiftlang/swift-source-compat-suite/pull/1078)). An outer profile therefore replaces Apple's tight inner ones with one looser one.
- **Dedicated user:**
  - `xcodebuild -license accept` and `xcode-select -s` are machine-wide; `DEVELOPER_DIR` overrides per process.
  - The simulator needs the build user's own session. [SandVault](https://github.com/webcoyote/sandvault) builds as a sandbox user but runs the simulator as the host user, which gives the isolation back.
- **Tart:**
  - Cirrus Labs joined OpenAI in April 2026, and the repository is `openai/tart`.
  - FSL-1.1-ALv2 since 2.33.0 (2026-07-17); each version becomes Apache-2.0 after two years. [tart.run/licensing](https://tart.run/licensing/) still shows the older Fair Source terms.
  - Features: `tart exec` with the guest agent, `--no-graphics`, `--dir name:path[:ro]`, Softnet CIDR filtering (needs SUID or sudo).
  - The host needs an unlocked login keychain on macOS 15+.
- **Virtualization.framework:**
  - two macOS guests at most, with a known slot-leak bug;
  - a paravirtualized Metal GPU measured at about 92 percent of the host;
  - no nested virtualization for macOS guests;
  - simulators run in VMs (GitHub-hosted runners, Anka and EAS do it), but nobody publishes speed figures.
- **Apple licence reading on 2026-10-13** ([macOS 27 SLA](https://www.apple.com/legal/sla/docs/macOSGoldenGate.pdf), dated 2026-07-14):
  - the research identified provisions for up to two additional virtualized copies for development/testing, macOS Server or personal non-commercial use;
  - it also identified restrictions on shared hosting and conditions for dedicated leases;
  - owner-controlled development was the proposed use case. This reading is not legal clearance for a deployment or redistribution.
- **GitHub on self-hosted runners:** they "can be persistently compromised by untrusted code" ([secure use](https://docs.github.com/en/actions/reference/security/secure-use)). That is the same reason Veltic schedules only the owner's work on a device and needs a VM before it ever runs anyone else's.

## 5. Android

- **Versions:** AGP 9.4.0 (September 2026, patch 9.4.1 on 2026-09-18), cmdline-tools 23.0, platform-tools 37.0.1, emulator 37.2.12 (2026-10-01). API 37 AVDs need at least 4 GB of RAM, and from 37.1 only 16 KB page-size images ship ([AGP releases](https://developer.android.com/build/releases/gradle-plugin), [emulator releases](https://developer.android.com/studio/releases/emulator)).
- **Nested VMs:** Google says a VM-accelerated emulator can't run inside another VM; Docker Desktop on macOS and Windows has no KVM ([acceleration](https://developer.android.com/studio/run/emulator-acceleration)).
- **`screenrecord --output-format=h264 -`** stops at 180 s by default; `--time-limit 0` lifts that only on Android 14+.
- **scrcpy:**
  - 5.0 (2026-10-05) and 5.0.1 (2026-10-08); the README quotes 35 to 70 ms latency.
  - Without `raw_stream`, each packet has a 12-byte header with keyframe flag and PTS, which is worth keeping for keyframe-aware relaying.
  - `scid=` allows several instances per device.
  - The control protocol is documented only by its tests ([develop.md](https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md)).
- **Browser clients:** [Tango (ya-webadb)](https://github.com/yume-chan/ya-webadb) (MIT) decodes with WebCodecs, but its scrcpy 5.0 support is unverified. ws-scrcpy is stale (2024, based on scrcpy 1.19).
- **Emulator's own streaming:** a gRPC endpoint (`-grpc`) with screenshot streaming, input and WebRTC, used by [android-emulator-container-scripts](https://github.com/google/android-emulator-container-scripts) (Apache-2.0, active).
- **Agent tools:**
  - Maestro (Apache-2.0, 2.11.0, with `maestro mcp`);
  - droidrun (MIT, 0.6.22);
  - Appium 3.8.0 with UiAutomator2;
  - mobile-mcp (Apache-2.0, over the FSL-licensed mobilecli).

## 6. Getting the code to the Mac

- `git bundle create - …` writes to stdout and `git bundle unbundle -` reads from stdin ([git-bundle](https://git-scm.com/docs/git-bundle)). A bundle with an exclusion (`^<base>`) is a thin pack holding only the new objects.
- **Why git rather than a manifest:**
  - The workspace is already a git repository that agentd tracks.
  - The tree id is a free content hash of the whole build input.
  - `read-tree -u` touches only changed paths.
  - A hand-rolled manifest (path to SHA-256, then a tar of changed files) is the fallback for repositories git can't snapshot cheaply.
- **Large binary assets** travel once and dedupe afterwards. Git LFS pointers would need the LFS objects fetched separately; nothing uses LFS yet.
- **Build state:** per-workspace DerivedData keeps parallel workspaces from fighting over Xcode's build database. A shared SwiftPM download cache (`~/Library/Caches/org.swift.swiftpm`) is safe across workspaces.
- **Network for dependencies:** package resolution runs on the Mac with its network and the owner's git credentials, so private packages resolve as they do for the owner by hand. Strict mode must supply credentials explicitly instead.

## Unverified, to test in the spike

- That `simctl io screenshot`, AXe and serve-sim need no Screen Recording or Accessibility permission when run from a LaunchAgent.
- serve-sim and AXe on Xcode 27.1, and AXe's coordinate space in landscape.
- Tap-to-photon latency through hostd, the control plane and the browser on a LAN and over Tailscale.
- Clean and incremental build times for a SwiftUI app with per-workspace DerivedData, and memory per booted simulator.
- Simulator boot, build and frame rate inside a Tart VM, and whether VideoToolbox H.264 encoding is available there.
- The Local Network prompt for a LaunchAgent, and Keychain behaviour, with a Personal Team signature.
- scrcpy 5.0.1 raw stream decoding in WebCodecs.
