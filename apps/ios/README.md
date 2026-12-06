# Veltic for iPhone

The native SwiftUI companion (`apps/ios`). It talks to a Veltic instance's `/v1` API with a bearer session from device-code sign-in, following `DESIGN.md` "Companion v2" and the endpoints in `apps/api/COMPANION_API.md`.

- `project.yml` generates `Veltic.xcodeproj` with [XcodeGen](https://github.com/yonaskolb/XcodeGen). The project file is not committed; edit `project.yml`.
- `Veltic/` holds the SwiftUI views only.
- `VelticKit/` is a local Swift package with everything else: the `/v1` client and models, sign-in and the Keychain token store, the server-sent events client, the feature view models (`@Observable`) and `MockAPI`.
- iOS 26 minimum, Swift 6 with complete concurrency checking, no third-party dependencies and no capabilities that need a paid Apple account.

## Build and test (on a Mac with Xcode 26)

```sh
cd apps/ios
xcodegen generate
open Veltic.xcodeproj                      # or build from the command line:
xcodebuild -scheme Veltic -destination 'platform=iOS Simulator,name=iPhone 17 Pro' build
xcodebuild -scheme Veltic -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
cd VelticKit && swift test                 # decoding, device sign-in, idempotency, SSE, timeline and diff tests
```

### Demo data

Launch with `-VelticMock` to run on deterministic demo data (the mockups' Lumen, Ferryman, Kava, Aldera and BugNest). In Xcode: Product > Scheme > Edit Scheme > Run > Arguments, and tick `-VelticMock`. Add `-VelticRoute <screen>` to open one screen, for screenshots: `signin`, `signin-code`, `home`, `home-brief`, `answer`, `agents`, `agent`, `agent-top`, `agent-question`, `changes`, `preview`, `projects`, `board`, `task`, `start`, `ask`, `you`.

```sh
xcrun simctl launch booted dev.veltic.companion -VelticMock -VelticRoute agent
```

### Against a real instance

Both checks are skipped unless an instance is configured, so plain `swift test` and `xcodebuild test` stay offline.

- **Read-only API check:** `LiveInstanceTests` decodes `me`, Home, every workspace with its conversation and changes, every board, and the first `/v1/events` frame through the app's own client. It needs a session token from the device flow:

  ```sh
  VELTIC_LIVE_URL=http://localhost:9561 VELTIC_LIVE_TOKEN=<access_token> swift test --filter LiveInstance
  ```

- **Whole-app flow:** `VelticUITests/LiveFlowTests` runs the phone end to end in the simulator. It signs in with a code under Advanced, answers a question on Home, messages an agent, opens Changes and Preview, sees a pause made elsewhere arrive live, moves a task, starts an agent, asks Veltic, and signs out.
  - While it runs, something outside the simulator must approve the code it writes to `$VELTIC_SHOTS/code.txt` (at `/device` in a signed-in browser).
  - Once `live-ready.txt` appears, pause the Aldera agent "Review navigation".
  - Screenshots go to `$VELTIC_SHOTS`.

  ```sh
  TEST_RUNNER_VELTIC_LIVE_URL=http://localhost:9561 TEST_RUNNER_VELTIC_SHOTS=$PWD/real \
    xcodebuild test -scheme Veltic -destination 'platform=iOS Simulator,name=iPhone 17 Pro'
  ```

## Install on your iPhone (free Apple ID)

Use your own signing identity and a unique bundle identifier. The personal bundle identifier below is an example, not a required identity. Use the selected instance's `/device` page to approve sign-in; the hosted domain below is an example. For another instance, choose Advanced and enter its configured API origin before requesting a code.

1. On the Mac, in `apps/ios`: run `xcodegen generate`, then open `Veltic.xcodeproj`.
2. Xcode > Settings > Accounts: add your Apple ID (the + button, then Apple ID).
3. Select the **Veltic** project, then the **Veltic** target > **Signing & Capabilities**. Keep "Automatically manage signing" on and choose your **Personal Team**. If Xcode says the bundle identifier `dev.veltic.companion` isn't available, change it to something of your own, such as `dev.veltic.companion.pawel`.
   - To keep the team and bundle id across `xcodegen generate`, copy `Config/Local.xcconfig.example` to `Config/Local.xcconfig` and fill in `DEVELOPMENT_TEAM` (and `PRODUCT_BUNDLE_IDENTIFIER` if needed). That file isn't committed.
4. Connect the iPhone with a cable, unlock it and tap **Trust** on the phone. Turn on Developer Mode: on the iPhone, Settings > Privacy & Security > Developer Mode, turn it on and restart; after the restart, confirm with your passcode. (The switch appears only after the phone has been connected to Xcode once.)
5. In Xcode's toolbar, choose your iPhone as the run destination and press Run (Cmd+R). The first build for a device takes a few minutes.
6. The first launch is blocked until you trust the developer: on the iPhone, Settings > General > VPN & Device Management, choose your Apple ID under Developer App and tap **Trust**. Then open Veltic again (or press Run again).
7. In the app, tap **Sign in with a code**. On your computer, open **app.veltic.dev/device** (or tap Open in Safari on the phone if you're signed in there), check the code matches, and choose **Approve**. The phone signs in by itself within a few seconds.

Good to know:

- Apps signed with a free Personal Team **expire after 7 days**. Connect the phone and press Run again to renew; your sign-in is kept. A paid Apple Developer account and TestFlight remove this limit.
- To test against a local API, open **Advanced** on the sign-in screen and enter your computer's address, such as `http://192.168.1.20:8787`. The phone and the computer must be on the same network, the API must listen on that address (`API_HOST=0.0.0.0`), and the web app must approve the code at its `/device` page. iOS asks once for Local Network access. Signing in to another instance keeps your app.veltic.dev session.
- Sign out (You > Sign out) ends this phone's session on the server and deletes the token from the Keychain. You can also sign the phone out from Settings > Personal > Sessions on the web.

## What works in this build

- **Sign-in:** device code with polling at the server's interval, `slow_down`, expiry, denial and offline retries. The session token is stored in the Keychain (this device only, after first unlock).
- **Home:**
  - Needs you, ordered question, failure, limit, review.
  - Questions answer inline with the event seq, an `If-Match` workspace revision and an `Idempotency-Key` derived from the agent, the question and the answer, so a retried answer can't apply twice. A stale or already-answered question refreshes and shows the current state.
  - Keys questions, limits and reviews open the web.
  - Working now, the Morning brief and Today pins.
- **Agents:**
  - The list has status, current step, spend and limit, and swipe Pause/Resume and Answer.
  - Detail has Progress (the conversation grouped by plan steps, readable tool rows, quick answers and the composer, which also wakes a stopped workspace), Changes (a read-only unified diff) and Preview (opens the session-bound preview link in Safari).
  - Pause, Resume, Stop workspace and Start workspace are each offered only when allowed.
- **Projects:** boards with column chips; a task sheet moves tasks (expected revision, a conflict message, and Undo) and starts your agent on a task.
- **Start an agent:** project, optional task, prompt, your default Veltic AI model and a limit, through `POST /v1/projects/:id/workspaces` with an idempotency key.
- **Ask Veltic** (the centre button's second tab, or the ask field on Home):
  - Streams the AG-UI answer from `POST /ask/chat` with the bearer session; refs open the agent or board, and follow-ups are chips.
  - A prepared change (start, instruct, answer, pause, resume, move) runs only after Approve, through the same operation with the key `ask-<plan id>`. A plan made against an older revision comes back as "Not applied".
- **Live updates:** `/v1/events` over URLSession with `Last-Event-ID` resume, jittered backoff and a 20-second poll while the stream is down. Streams run only in the foreground.
- **Errors in plain words:**
  - Offline shows a banner and nothing is sent.
  - A 401 returns to sign-in.
  - 409 and 412 refresh and explain.
  - 402 and limits point to the web.

## Not in this build yet

- Push notifications, the Answer notification action, widgets and Live Activities: they need a paid Apple Developer account (APNs) and server-side push.
- Phone review, merging, terminals, line steering and image attachments. Choosing a model other than your default or the organization's default happens on the web.

## Why a hand-written client instead of swift-openapi-generator

`IMPLEMENTATION_PLAN.md` §3 names `swift-openapi-generator`, used "only if the `/v1` OpenAPI generates cleanly". For this first build the client is about 20 small Codable calls (`VelticKit/Sources/VelticKit/API`), chosen for four reasons:

1. **Size:** the `/v1` document describes about 300 operations, and the phone uses 20 of them. Generated code would be large, and the risky zod 4 shapes (discriminated unions, `anyOf` nullables, free-form JSON bodies) are exactly the ones the phone decodes leniently.
2. **Timing:** the companion endpoints landed on 2026-10-25 and no published `openapi.json` existed to generate from in time for the first install.
3. **Streaming:** SSE needs a hand-written reconnect and resume loop anyway; the generator's runtime "does not reconnect for you".
4. **No dependencies:** with no third-party packages, the build needs no SwiftPM network fetch or plugin trust step on a fresh Mac.

Revisit once the companion endpoints settle: generate into `VelticKit` with the CLI (not the build plugin), keep `LiveFeed` for SSE, and keep the decoding tests as the contract check.
