# Veltic mobile app: dogfooding, technology, competitors, recommendation

Historical research, dated **2026-10-10**. The Expo recommendation below was superseded by the [native SwiftUI/API follow-up](api-native-ios.md). See `PRODUCT.md`, `IMPLEMENTATION_PLAN.md` and the [iOS README](../../../apps/ios/README.md) for current direction and implementation limits. Competitor features, prices, distribution rules and policy interpretations are snapshots from the research date, not current availability or store approval.

Research date: **2026-10-10**. Every source below was checked on that date unless a different date is given. Publication dates are given where the source shows one.

How each source was checked:
- **(F)**: the page was fetched and read, either by me or by a research sub-agent.
- **(S)**: only a search-result summary was seen. Treat these as weaker evidence.
- **(P)**: parsed from the raw page HTML or JSON. Used for Apple's capability table and Developer Mode doc, which JavaScript-based fetchers render empty.

Opinions and recommendations are marked as such. Anything not verified is listed in section 7.

Repo context read:
- `PRODUCT.md`: "Ask Veltic and Today", "Mobile companion", "Native mobile direction".
- `IMPLEMENTATION_PLAN.md`: section 9, plus the native gate and open decisions in sections 12 and 14.
- The mobile part of `docs/research/2026-10-09-host-models-and-features.md`.
- `mockups-mvp/companion.html` and `companion.js`.

At the start of this research, the plan proposed a responsive web/PWA companion first, with native considered after measuring mobile use. This note explored an Expo alternative; the linked SwiftUI follow-up supersedes that recommendation.

---

## 0. TL;DR

1. **Xcode direct installation works, but a free Apple ID cannot use Push Notifications** [S2]. Free profiles also expire every 7 days [S1]. Notifications are the core of Veltic's companion: a question arrives, you answer it. So the free path only tests how the UI looks and feels.
2. **The dated distribution recommendation was a paid Apple Developer Program membership [S11] plus TestFlight *internal* testing.**
   - Up to 100 internal testers [S8].
   - Builds are available "immediately after processing", with no Beta App Review for internal testers [S19].
   - Builds expire after 90 days [S8].
   - Developer Mode isn't needed [S3], and devices don't need to be registered.
   - **It needs no Mac.** Expo's `npx testflight` or `eas build --auto-submit` builds, signs and submits from Linux [S18][S19].
   - While you develop, use an ad hoc development build: register the phone with `eas device:create`, install from a QR code, then run Metro from Linux [S16][S17].
3. **Technology recommendation (opinion): Expo / React Native**, at SDK 57 now and SDK 58 once it's stable.
   - Write a few small Swift "islands" for Live Activity and widget buttons that must call the API, and a small Kotlin module for Android Live Updates.
   - Share zod schemas and tRPC types from `packages/shared` through the pnpm monorepo.
   - Keep the responsive web companion as well, for zero-install and Android/desktop browser use.
   - The PWA cannot answer from a notification on iOS: notification actions are unsupported in iOS Safari through 27.2 [S34]. It also has no Live Activities or widgets.
4. **Competitors raised the bar in 2026.** Live Activities ship in Cursor, Codex, GitHub Mobile and Moshi. Codex shipped Home and Lock Screen widgets showing usage. Voice, starting tasks from the phone, quick diff glances and an inbox with priorities are now common. The weakest point across competitors is the fragile laptop-hosted relay and stale state. Veltic's cloud workspaces and durable cursors are a real advantage there.

---

## 1. Dogfooding and distribution without App Store review

### 1.1 Xcode direct install with a free Apple ID (Personal Team)

| Item | Verified fact | Source |
|---|---|---|
| App IDs | 10 App IDs, each lasting 7 days | [S1] (F) |
| Devices | 3 registered devices, each lasting 7 days | [S1] (F) |
| Apps per device | 3 installed apps per device | [S1] (F) |
| Profile lifetime | Profiles last 7 days, after which the app must be rebuilt and reinstalled. Xcode manages App IDs, devices, certificates and profiles. | [S1] (F) |
| Distribution | Free accounts do not provide TestFlight, ad hoc or App Store distribution. | [S2] (P) |

**Capabilities available to a free account**, from Apple's iOS capability table, parsed from HTML on 2026-10-10 [S2]:
- App Groups
- Background Modes
- Data Protection
- HealthKit
- HomeKit
- Inter-App Audio
- Keychain Sharing
- Maps (without routing)
- Wireless Accessory Configuration

**Capabilities not available to a free account** [S2]:
- **Push Notifications**
- **Time Sensitive Notifications**
- **Communication Notifications**
- **Associated Domains**. This rules out universal links and passkey/webcredentials association.
- **Sign in with Apple**
- **Siri**
- **App Attest**
- iCloud (CloudKit, documents, key-value)
- Apple Pay, In-App Purchase, Network Extensions, WeatherKit, Wallet, Push to Talk, and others

**What this means for Veltic.** These points are inferences from the table and Apple's ActivityKit docs.
- No APNs means no remote push. It also means no push-updated or push-started Live Activities, because those use APNs [S57].
- A Live Activity started locally while the app runs, and updated locally, needs no listed entitlement. It can be shown, but it can't be driven from the server.
- Widgets are app extensions. App Groups is allowed on free accounts, so a widget can read shared data. Each extension needs its own App ID, which uses up the budget of 10 per 7 days. Whether extensions count toward "3 apps per device" is **unverified**.
- No Associated Domains means a native passkey login can't bind to `veltic.dev`. Use a dev-token login instead.

**Developer Mode** [S3] (P):
- It is required for direct Xcode or IPA installation, but not App Store or TestFlight use.
- Apple described the Settings toggle as appearing after device pairing begins or after a previous pairing with a Mac.
- To turn it on: Settings → Privacy & Security → Developer Mode → restart → confirm with passcode.
- Expo documents an on-device path that needs no Mac: install the internal or development build first, tap it, then the toggle appears [S17] (F).

**Re-signing.** Use Xcode's automatic signing with the Personal Team, then rebuild and run it again on the device before day 7 [S1]. Xcode 27 shipped on 2026-09-14 [S14] (S). Apple's Developer Mode doc now refers to **Device Hub** for pairing [S3]. AltStore and SideStore automate the same 7-day re-signing with a free certificate (section 1.5).

**Verdict (opinion).** This is fine for a day or two of exploring layout and gestures, but it can't test notifications. Push → answer → acknowledged continuation is the companion's main story. The weekly reinstall also gets old fast.

### 1.2 Paid Apple Developer Program ($99/yr)

- **Price:** "$99 per year". It includes TestFlight with up to 10,000 external testers [S11] (F).
- **Device registration:**
  - "up to 100 devices per product family, per membership year". Disabling a device "doesn't increase your available count". You can reset the list at renewal [S4] (F).
  - Expo adds that a newly registered device can take "up to 24–72 hours" to become installable on new or renewed memberships [S16] (F).
- **Development and ad hoc profile lifetime:** **conflicting evidence.**
  - Older third-party guidance and Apple forum answers say profiles last 12 months, capped at the membership expiry date [S7] (S).
  - An Apple DTS engineer wrote in August 2025 that ad hoc profiles last "90 days" (in-house one year, personal 7 days) [S6] (F). No Apple release note announces such a change.
  - **Check the `ExpirationDate` in your own profile.** If it says 90 days, ad hoc becomes a quarterly rebuild, which is still fine for dogfooding.
- **PPQ check-in.** For memberships created after 2021-06-06, development- and ad-hoc-signed apps must reach Apple's PPQ service on first launch, so the device needs internet [S5] (F).
- **TestFlight internal testing:**
  - "up to 100 App Store Connect users" [S8] (F). Eligible roles are Account Holder, Admin, App Manager, Developer and Marketing [S9] (F).
  - Each tester can install on "up to 30 devices" [S9] (F).
  - Builds become unavailable "after 90 days" [S8] (F).
  - Apple ties review to external groups. Expo's table says internal builds are available "Immediately after processing", which typically takes about 5–10 minutes and isn't guaranteed [S19] (F).
  - You can upload builds as "TestFlight Internal Only", which can't be sent to external groups or the App Store [S10] (S).
  - **No Developer Mode and no UDID registration** are needed [S3].
- **TestFlight external testing:** up to 10,000 testers. The first build goes to Beta App Review; "Subsequent builds may not require a full review" [S8] (F). Expo's table says review is required for "the first build of every app version" [S19].
- **Why TestFlight beats ad hoc for daily use (opinion):**
  - There are no device registrations or profile renewals.
  - Push uses the production APNs environment, as it would after launch.
  - Combined with EAS Update, most changes go over the air without a rebuild [S56].
  - Ad hoc remains the right choice for the *development client*, the build you run Metro against.

### 1.3 Building iOS from Linux

| Route | What it does | Limits and cost | Needs a Mac? |
|---|---|---|---|
| **EAS Build + EAS Submit (Expo)** | Cloud macOS builds. Expo manages certificates and profiles after you log in with an Apple ID or App Store Connect API key. `distribution: internal` gives an ad hoc build with an install URL or QR [S16]. `npx testflight` or `eas build -p ios --auto-submit` uploads to TestFlight [S18][S19] (S for the `npx testflight` doc). "EAS Submit works on macOS, Linux, and Windows" [S18] (F). | Free plan: 15 iOS + 15 Android builds, low-priority queue, 45-minute timeout. Starter: $19/mo with $45 build credit. Production: $199/mo. iOS builds cost $2 (medium) or $4 (large) after credit. EAS Update: 1,000 monthly active users free [S20] (F). | **No.** |
| **Xcode Cloud** | Apple CI. Can distribute to TestFlight. | 25 compute hours/month included with the Program. 100 h costs $49.99/mo, and so on [S12] (F). | **Yes for setup:** "Use Xcode to initially configure your project … to use Xcode Cloud" [S13] (P). |
| **GitHub Actions macOS runners** | `macos-26` arm64 standard runner, generally available 2026-02-26 [S22] (S). | $0.062/min in private repos [S22] (F). Third-party summaries say macOS minutes use the included quota 10× faster; GitHub's pricing page didn't state the multiplier. Free in public repos [S22] (S). | No, but you write the Fastlane/xcodebuild signing scripts yourself. |
| **Codemagic** | Hosted CI on Mac minis. | 500 free M2 minutes a month for personal accounts. $0.095/min (M2), $0.114/min (M4) [S23] (F). | No. |

**What still needs a Mac** (opinion, based on the sources above):
- Free provisioning, which is Xcode-only [S1].
- First-time Xcode Cloud setup [S13].
- Local Simulator and Device Hub.
- Interactively debugging Swift extensions: widget and Live Activity UI, App Intents, the Notification Service Extension. Without a Mac each native change costs a 10–30-minute cloud build. Behaviour is also harder to inspect: no Xcode debugger, no Console.app.
- Instruments profiling.

**What doesn't need a Mac:**
- JavaScript/TypeScript development against a development client. Metro runs on Linux and the phone connects over LAN or tunnel.
- Signing, TestFlight upload and OTA updates.

Veltic's 2026-10-09 note mentions EAS cloud simulators that stream to Windows/Linux. I did **not** re-verify that.

### 1.4 App Store guideline risk (relevant later, not for internal dogfooding)

- Apple removed the vibe-coding app "Anything" on 2026-03-26 under **Guideline 2.5.2**, which covers downloading or executing code that changes functionality. Its update had moved previews of generated apps into a web browser. The app returned on 2026-04-03 [S68] (F).
- Guideline 4.2 requires apps to be "beyond a repackaged website" [S64] (F).
- The dated sources described a lighter review path for internal TestFlight. That is not evidence that store policies or distribution terms do not apply; confirm requirements for the intended channel.
- For an eventual App Store release (dated design proposal): keep execution server-side, and open previews in SFSafariViewController or Safari rather than a custom in-app runtime. Native push actions, Live Activities and biometrics were proposed for utility; this does not establish review eligibility.

### 1.5 Sideloading alternatives

- **AltStore Classic:**
  - Worldwide. Uses a free Apple ID certificate, so "apps expire after 7 days" with a "3-app install limit".
  - Limited capabilities. Install docs cover only macOS and Windows AltServer [S24] (F).
  - Inference from [S2]: the same push restriction applies.
- **SideStore:**
  - iOS/iPadOS 15+. A computer is needed only for the first install; Windows, macOS, **64-bit Linux** and Chromebooks are supported.
  - On-device refresh needs **LocalDevVPN**: "required to be turned on any time you wish to install, update, or refresh apps" [S25] (F).
  - Free-certificate limits apply: 7 days, 3 apps, no push. That's my inference; SideStore's page doesn't state the limits.
- **AltStore PAL:**
  - EU, Japan and Brazil only. Apps don't expire and there is no install limit.
  - Apps must be **notarized by Apple**, and you need a paid developer account [S24] (F).
- **EU web distribution:**
  - Eligibility: two continuous years of membership plus an app with more than 1M first annual installs, *or* a financial or credit qualification such as a D&B rating, a USD 1M standby letter of credit, or listing.
  - There is a 5% Core Technology Commission.
  - New unified EU terms (Attachment 14) took effect on **2026-10-01** [S26] (F). Apple's DMA page says the EU app-installation experience changes in iOS 27.2 [S26] (F).
- **Verdict (opinion):** these routes add distribution work to a small development project. Free-certificate sideloading has the same no-push limitation as Xcode with less control. PAL and web distribution need the paid account anyway and add notarization or eligibility hoops. TestFlight internal is simpler on every count.

### 1.6 Android

- **Direct APK:**
  - `distribution: internal` in EAS produces an APK. Install over USB or download it; the user accepts a warning [S16] (F).
  - **Developer verification:**
    - Protections start on **2026-09-30** for installs on certified Android 7+ devices in Brazil, Indonesia, Singapore and Thailand. Global rollout follows in 2027 [S27] (F).
    - **ADB installs are exempt**: "you are free to install apps without verification with ADB", and the 24-hour advanced-flow wait doesn't apply [S27 FAQ] (F).
    - Limited-distribution accounts let students and hobbyists share apps with up to 20 devices with no fee. A full Android Developer Console account costs $25 [S27] (F).
  - The dated documentation described `adb install` as a route for local development testing.
- **Play internal testing:** "up to 100 testers per app", "available to testers within minutes", and "might not be subject to standard Play policy or security reviews" [S28] (F).
- **Firebase App Distribution:** distributes APK, AAB and IPA. AAB goes through Play internal app sharing. Tooling includes CLI, Gradle and fastlane. The page was last updated 2026-10-07 [S29] (F). Pricing and tester limits weren't on the page I checked.

### 1.7 PWA on iOS as the zero-friction path

| Fact | Source |
|---|---|
| Web Push on iOS/iPadOS 16.4+ works only for Home Screen web apps, and permission must come from a user gesture. Badging and Focus integration are supported. | [S30] (F, pub 2023-02-16) |
| Declarative Web Push (Safari/iOS 18.4) needs no service worker for display, using a `web_push: 8030` JSON payload | [S31] (F, pub 2025-03-27) |
| iOS 26: "By default, every website added to the Home Screen opens as a web app" (users can turn this off) | [S32] (F, pub 2025-06-09) |
| Safari 27.0 (iOS 27, shipped 2026-09-14) adds Service Worker static routing, with **no** changes to Home Screen web apps, Web Push, Badging or WebAuthn | [S33] (F, pub 2026-09-17) |
| **Notification actions are unsupported on Safari iOS in every version through 27.2**. Chrome Android supports them. | [S34] (F) |
| Background Sync is unsupported on iOS. `setAppBadge` works from 16.4. Web Speech recognition is partial on iOS. | [S35] (F) |
| Storage: Home Screen web apps have separate ITP counters, and `persist()` grants consider Home Screen status | [S36] (F, pub 2023-08-10) |
| EU: Apple reversed the iOS 17.4 plan and kept Home Screen web apps, still WebKit-based | [S37] (F, pub 2024-03-01). Apple's current DMA page doesn't mention web apps [S26]. |

**Verdict (opinion).**
- A Home Screen web app is the cheapest *interruption* test: push arrives, you tap, you answer inside the app.
- It cannot answer from the notification on iOS. It has no Live Activity, widget or Shortcuts, and no background refresh.
- Keep it as the universal fallback, especially for Android and desktop, with native surfaces evaluated separately.
- At the research date, the companion was a static mockup with no backend or push. Installation at that point tested visual feel only; this is not a description of the current app.

### 1.8 Recommended dogfood path per scenario (opinion)

**A. Has a Mac and a paid account (best).**
1. Use Expo as described in section 4. Run `npx expo run:ios --device` locally for native work: Swift widget and Live Activity intents with the Xcode debugger and Device Hub.
2. Use Metro for daily JavaScript work.
3. For the daily driver, install a **production build on TestFlight internal** via `npx testflight`. Ship JavaScript changes through **EAS Update** on a `dogfood` channel.
4. Keep the development client under a separate bundle ID, for example `dev.veltic.companion.dev`, so both builds can live side by side.

**B. Has a Mac, free account.**
1. Use Xcode or `expo run:ios --device` for 1–2 days of UI and gesture exploration. Remove the `aps-environment` entitlement, meaning the expo-notifications push config; free signing rejects Push [S2].
2. Re-run it every 7 days.
3. Test interruptions with the PWA on the Home Screen, which supports Web Push without actions.
4. Testing native APNs requires an eligible paid membership; use the PWA for Web Push testing otherwise.

**C. Linux development machine, paid account.**
1. `eas device:create`: open the URL on the iPhone and register its UDID.
2. `eas build -p ios --profile development` (ad hoc), install from the QR code, then enable Developer Mode on the device [S16][S17].
3. Run `npx expo start` on Linux, over LAN or `--tunnel`, for live-reload development on the phone.
4. For daily use, `npx testflight` to TestFlight internal, plus EAS Update.
5. Native Swift changes cost a cloud build each, about 15 iOS builds a month on the free tier [S20]. Batch them. Rent Mac time (GitHub Actions or Codemagic) only for debugging native extensions.

**C′. Linux development machine, free account.** There's no practical native iOS path. SideStore has the same 7-day and no-push limits [S25][S2]. Use the PWA with Web Push. If you have an Android phone, use an APK via `adb install`, which exempts it from verification [S27].

---

## 2. Implementation technology

### 2.1 Platform baselines (Oct 2026)

- **iOS 27** shipped on 2026-09-14 [S15] (S/F).
- **Xcode 27** shipped on 2026-09-14 and introduced **Device Hub** [S14] (S/F).
- **iOS 27 developer changes** [S60] (F):
  - Siri gets deeper App Intents integration: schemas, a View Annotations API and an App Intents Testing framework.
  - Widgets can be customised through App Intents and dynamic styling.
  - The Foundation Models framework can target cloud models, explicitly "Claude and Gemini".
- **Android 16** introduced `Notification.ProgressStyle` [S61] (F, updated 2026-03-03).
- **Android Live Updates** are promoted ongoing notifications [S61] (F, updated 2026-10-07).
  - Requirements: the `POST_PROMOTED_NOTIFICATIONS` permission, `setRequestPromotedOngoing`, a qualifying style, and no `RemoteViews`.
  - **Policy:** the activity must be "actively in progress, with a distinct start and end" and "explicitly triggered by the user". It must not be used for chat messages or alerts.
  - Android 17 adds semantic colours [S61] (F).

### 2.2 Option status

**Expo / React Native**
- **Versions:**
  - Latest stable: **SDK 57**, with React Native 0.86 and React 19.2.3. Minimums are iOS 16.4 (Xcode 26.4+) and Android 7 [S40] (F, spot-checked).
  - **SDK 58 beta** began 2026-09-15 on React Native 0.88 RC, "built for iOS 27". Stable follows the React Native 0.88 release [S45] (F, spot-checked). It wasn't stable as of 2026-10-10.
- **New Architecture:** SDK 54 was the last with Legacy Architecture [S41]. From SDK 55 Legacy can't be used [S42]. Hermes V1 is the default from SDK 56 [S43] (F).
- **Expo Router:**
  - Versions now match the SDK number [S43/S45].
  - From SDK 56 it no longer depends on react-navigation [S43] (F).
  - SDK 58 beta reworks the navigation core and stabilises loaders, SSR, native tabs and toolbars [S45] (F).
- **Development builds and Expo Go:**
  - Development builds are "your own version of Expo Go" that can use any native libraries [S56] (F).
  - Expo Go for SDK 56 wasn't in the stores [S43] (F).
  - Push is unavailable in Expo Go on Android from SDK 53 [S48] (F).
  - **Plan on development builds from day 1.**
- **EAS Update** ships JavaScript and assets over the air, not native changes, gated by runtime version [S56] (F).
- **React Compiler** is on in the default template since SDK 54 [S41] (F).
- **DOM components (`'use dom'`):**
  - They render React DOM inside a WebView, using `@expo/dom-webview` from SDK 56.
  - Props must be serializable and go over an async bridge, and there are no children.
  - Expo recommends them for auxiliary content, not the primary UI [S47] (F).
  - This is the clean way to reuse xterm.js and the web diff renderer.
- **Expo UI:** SwiftUI and Jetpack Compose components have been stable since SDK 56 [S43] (F).
- **`expo-widgets`:**
  - Stable in SDK 56 [S43] (F), iOS-only in SDK 57 [S46] (F). SDK 58 beta adds Android widgets on a dedicated Hermes runtime and a Live Activity `staleDate` [S45] (F).
  - Supports Lock Screen and Dynamic Island Live Activities, APNs updates and push-to-start (iOS 17.2+), and interactive buttons (iOS 17+) [S46] (F).
  - **Key limitation:** widget code "can't do asynchronous work, import modules, or access app state". A button's `onPress` can only return new props [S46] (F, spot-checked).
  - So a Pause button on a Live Activity that calls Veltic's API needs a Swift `LiveActivityIntent` or `AppIntent`.
- **`expo-app-intents`:** alpha in SDK 58 [S45] (F).
- **`@bacons/apple-targets`** (Evan Bacon) generates Swift targets via Continuous Native Generation [S54] (F):
  - widget, Live Activity, watch app, watch widget, app-intent, share extension, notification-content, and Control Center controls.
  - The author warns that not all targets are tested.
- **`expo-notifications`** [S48] (F):
  - Categories support a `textInput` action that delivers `userText`.
  - `getDevicePushTokenAsync` gives the native APNs or FCM token, for sending directly.
  - Expo's push service supports `categoryId` and `interruptionLevel` and doesn't mention Live Activities. Live Activity pushes go straight to APNs with `apns-push-type: liveactivity` [S46].
  - **Unverified:** how iOS action responses reach JavaScript when the app has been terminated. Test this in the spike.
- **Biometrics and secure storage:** `expo-local-authentication` handles Face ID and Class-3 biometrics. `expo-secure-store` uses Keychain/Keystore, with `requireAuthentication` [S49] (F).
- **Speech:** the community package `expo-speech-recognition` offers on-device recognition on iOS 17+ and Android 13+ [S55] (F).
- **Background work:** `expo-background-task` uses BGTaskScheduler on iOS ("the system decides") and WorkManager on Android (15 minutes minimum) [S50] (F).
- **Monorepo and tRPC:**
  - Metro configures monorepos automatically from SDK 52. pnpm isolated installs are supported from SDK 54. Duplicate React copies break the app [S51] (F).
  - tRPC v11 `wsLink` supports a WebSocket ponyfill and `connectionParams` for auth [S52] (F).
  - Using WebSockets avoids the stream and EventSource polyfills that SSE links need on React Native [S52] (S for the SSE caveats).
- **Embedded preview:**
  - `expo-web-browser` uses SFSafariViewController and Android Custom Tabs, and doesn't share Safari's cookies [S53] (F). That suits short-lived preview-grant URLs.
  - `react-native-webview` is the alternative for an in-app preview.

**Native Swift + Kotlin**
- **Live Activities (ActivityKit)** [S57] (P/F):
  - Push-to-start needs iOS 17.2. iOS 18 added broadcast channel pushes.
  - Priority-10 pushes have an hourly budget.
  - Activities stay active for up to 8 hours and up to 12 hours on the Lock Screen, with 4 KB of data.
  - Buttons go through App Intents.
  - They appear on the Lock Screen, in the Dynamic Island, in the Watch Smart Stack, in the Mac menu bar and in CarPlay.
- **Interactive widgets** are inactive while the device is locked until the user authenticates, and have no text input [S58] (P/F).
- **Controls** in Control Center, on the Lock Screen and on the Action button are backed by AppIntents [S58].
- **Notifications:** `UNTextInputNotificationAction` lets the user "enter or dictate the text". Choosing an action "launches your app in the background" [S59] (P/F).
- **Android widgets:** Jetpack Glance [S62] (F).
- **Polish benchmark:** Linear is "Built with native Swift and Kotlin" [C35] (F).
- **Cost:** two codebases with no TypeScript sharing, and Swift work effectively needs a Mac.

**Capacitor**
- Stable is 8.5.3 (2026-10-07). Version 9 is forecast for the end of November 2026 [S63] (F).
- It reuses the Vite/React web app almost unchanged.
- Push gives APNs and FCM tokens, but no iOS silent push. Text-input local-notification actions are "Only available for iOS" [S63] (F).
- Biometrics come through Capawesome's paid tier or community plugins. A community Live Activity plugin still needs a Swift widget extension [S63] (F).
- App Store risk under guideline 4.2 [S64].

**Tauri 2 mobile**
- v2.12.x [S65] (F).
- At 2.0 the team wrote: "not completely happy about the developer experience … On mobile not all of the official plugins are supported" [S65] (F, pub 2024-10-02).
- An official biometric plugin exists. The notification plugin is **local-only**, with no remote push [S65] (F).
- That's a poor fit for an app built around Needs you.

**Others** [S66] (F):
- Lynx 4.0 (2026-09-30) has an immature ecosystem for push and widgets (unverified).
- Flutter 3.47 is current.
- Compose Multiplatform for iOS has been stable since May 2025.
- Skip is free and open source (2026-01-21).
- Snap's Valdi is in beta.
- None reuse Veltic's React and TypeScript code as well as Expo or Capacitor.

### 2.3 Capability matrix

| Capability | Needs native? | PWA | Expo/RN | Native Swift+Kotlin | Capacitor | Tauri 2 |
|---|---|---|---|---|---|---|
| Realtime over WebSocket (foreground) | No | Yes | Yes (tRPC `wsLink`) | Yes | Yes | Yes |
| Read-only terminal | No | xterm.js | xterm.js in a DOM component | SwiftTerm on iOS [S67] | xterm.js | xterm.js |
| Diff/code glance | No | Reuse web | RN text, or the web renderer in a DOM component | Custom | Reuse web | Reuse web |
| Embedded app preview | No | Link or iframe (preview headers permitting) | SFSafariVC / Custom Tabs or WebView | WKWebView / SFSafariVC | In-app browser | Webview |
| Push with action buttons | Yes on iOS | **iOS: no** [S34]. Android Chrome: yes. | Yes (categories) | Yes | Yes | No remote push |
| Text reply from notification | Yes | No | Yes (`textInput`) | Yes (UNTextInput / RemoteInput) | iOS only | No |
| Live Activities / Dynamic Island | Yes | No | `expo-widgets`. API-calling buttons need Swift intents. | Full | Plugin + Swift | Manual Swift |
| Home Screen widgets | Yes | No | `expo-widgets` (iOS; Android in SDK 58 beta) | WidgetKit / Glance | Manual | Manual |
| App Intents / Siri / Shortcuts | Yes | URL only | `expo-app-intents` (alpha) or apple-targets | Full | Swift | Swift |
| Control Center controls | Yes | No | apple-targets (Swift) | Yes | Swift | Swift |
| Apple Watch | Yes for an app. Notification mirroring is automatic for native push. | Unverified | apple-targets `watch` (Swift) | SwiftUI | Swift | Swift |
| Android Live Updates | Yes | No | Small Kotlin module | `ProgressStyle` + promoted ongoing | Kotlin | Kotlin |
| Voice / dictation | Keyboard dictation works everywhere | Web Speech partial on iOS | `expo-speech-recognition` | SpeechAnalyzer / SpeechRecognizer | Plugin | Unverified |
| Biometric confirmation | Native gate, or WebAuthn | WebAuthn user verification | `expo-local-authentication` + `secure-store` | LocalAuthentication / BiometricPrompt | Paid or community plugin | Official plugin |
| Background refresh | Yes | iOS: none | BGTaskScheduler (system-timed) / WorkManager | Same | Limited | Limited |

**Security note (opinion).**
- A local biometric prompt only gates the client. For spending-limit changes, the server needs proof it can verify.
- Option one: a WebAuthn/passkey assertion. In a native app this needs Associated Domains, which requires the paid account.
- Option two: a Secure Enclave key with biometric access control that signs an expected-revision challenge.
- Either way, keep the existing server-side expected-revision and idempotency path.

---

## 3. Competitor mobile apps for coding agents (Oct 2026)

Compiled by a research sub-agent and partly spot-checked by me. I spot-checked the Claude mobile docs, the Cursor iOS changelog and the Codex changelog. Opinions from reviews, HN and issues are anecdotal.

### 3.1 Per product

- **Claude app (Code tab)** [C1][C2][C3] (F, spot-checked):
  - Claude Code "doesn't have a separate mobile app". The Code tab in the iOS/Android Claude app hosts cloud sessions, Projects, Remote Control and Dispatch [C1].
  - From the phone you can start cloud sessions (repo and branch), answer questions, steer, and "watch a pull request" to auto-fix CI and review comments [C1].
  - Projects show "which threads finished or need you" [C1].
  - Remote Control has a diff pane, forwarded permission prompts, and two push toggles. Push is skipped while you're active at the terminal (presence-aware) [C2].
  - Trusted Devices asks for biometric re-auth [C2].
  - Bypass permissions can't be selected from mobile, and terminal-only commands don't work [C1].
  - No Live Activities, widgets, preview or terminal are documented.
  - Complaints:
    - Silent disconnects: #34255, open since 2026-03-14 [C4] (F).
    - Stop and Send share a button, so lag turned "send" into Stop mid-migration: #100239, 2026-10-07 [C5] (F).
    - Sessions vanish after about 8 hours idle: #98879 [C7] (S).
- **ChatGPT app: Codex** (changelog [C9], F, spot-checked):
  - Remote connects the phone to a Mac host from 2026-05-14 and reached general availability on 2026-06-25.
  - Optional Face ID or passcode lock (2026-06-02).
  - Spotlight and Shortcuts support (2026-05-25).
  - Voice in task composers (08-18), and voice conversations (07-27).
  - **Priority view** with running tasks, unread updates and tasks awaiting a response (2026-09-01).
  - **Live Activity** for background worktree setup on iOS 26 (2026-09-08).
  - **Home Screen widgets** for recent tasks, and **Lock Screen widgets with remaining usage and reset times** (2026-10-02).
  - Also: inline review comments, diff filters, iPad split view, and queued prompts that sync to the host.
  - HN (around May 2026, [C10]): approvals and completion notifications called "killing features". Complaints that you "direct the agent less" on a phone, the remote session "flakes out in less than 24 hrs", and worries about overwork.
- **Cursor iOS** [C12] (F, spot-checked: 2026-06-29, public beta on paid plans):
  - Start cloud agents with a model of your choice, voice dictation, slash commands.
  - Remote Control with a "keep awake" setting.
  - **Live Activities** and push when an agent finishes, needs input or is ready for review.
  - Review demos, screenshots, logs and diffs, send follow-ups, and **merge PRs**.
  - 2026-10-06: reply to local agents [C13].
  - No Android app; Android users use cursor.com/agents [C16].
  - Forum threads report it requires iOS 26 (not in the changelog), Remote Control is hard to find, and the toggle gets stuck [C14][C15].
- **GitHub Mobile** [C17]–[C23]:
  - **Live Activities (iOS 17.2+) and Android 16 Live Updates** for agent sessions (2026-02-26), covering Copilot plus Codex and Claude agents [C17] (S).
  - 2026-07-08: CLI sessions add "Waiting for user input" and "Idle" states [C18] (F).
  - One-tap "Fix with Copilot" on review comments and failing checks (July 2026) [C21] (F).
  - Model picker, and stop or steer sessions [C19][C20][C22].
  - Notifications are tap-through only.
- **Replit:**
  - Mobile app: "Create, share, and publish web apps all from the palm of your hand" [C25] (F).
  - Native app building in the web editor uses Expo, with TestFlight and App Store submission (2026-01-15) [C25].
  - What Agent can do inside the app is unverified.
- **Devin** [C26][C27]:
  - Slack/Teams-first. A PWA since 2026-03-07.
  - Voice follow-ups and live voice mode. Drafts kept on disconnect (09-30). Inbox push to the phone (10-07) [C26] (F).
  - A native iOS beta waitlist reported 2026-09-28 [C27] (S). devin.ai/ios returned 404.
- **Google Jules:** no official mobile app found; only third-party clients [C28] (S).
- **Happy** (`slopus/happy`, MIT, about 24k stars) [C29] (F):
  - **Built with Expo.**
  - End-to-end encrypted relay (AES-256-GCM / NaCl, QR key exchange).
  - ElevenLabs voice.
  - Push for completions and permission requests, with deep links. Allow/Deny that can be remembered for the session.
  - The CLI is in maintenance mode. Issues: reconnecting with the Mac lid closed, blank pushes, stale state, and a request for steer-vs-queue.
- **Omnara** [C30] (F):
  - iOS, Android and **watchOS**. Approvals, diff and terminal views, two-way voice, **live localhost previews**.
  - The company site now describes a different, Go-based managed-agent platform, so the app's future is unclear.
- **Warp:** no native app. The Oz web app works on mobile. `/remote control` session sharing [C31].
- **Conductor:**
  - iPhone app, iOS 26 required, 1.0 on 09-14.
  - 0.90.0 (2026-10-02): "chat with agents and merge PRs from your phone … cloud workspaces" [C32] (F).
  - A review asks for push when a job finishes.
- **Vibe Kanban / Terragon:** Vibe Kanban's maintainer shut down on 2026-04-10, and its mobile web was "next to impossible to navigate" (#2108) [C33] (S). Terragon shut down on 2026-02-09 [C34] (S).
- **Linear** (polish benchmark) [C35] (F):
  - Native Swift and Kotlin.
  - Inbox with swipe actions, a configurable notification schedule, share-sheet screenshot-to-issue.
  - 2026-07-30: coding sessions on mobile. Open a diff and **tap a line to add it to your message**.
- **Other offerings:**
  - **Kilo Mobile** [C36] (F): start agents and control local ones, diffs, line comments, merge. Push on **needs input or low balance**. Session cost and context usage, an "Active now" tray, dictation, share-sheet intake.
  - **Amp:** iOS app (2026-08-28) with notifications, dictation and share-in [C37] (F).
  - **Moshi:** SSH/Mosh terminal with **Live Activities, Dynamic Island and Apple Watch approvals**, on-device voice, and dev-server preview [C38] (F).
  - **Paseo:** open source, native, end-to-end encrypted [C39].
  - **v0 iOS:** React Native + Expo; about 1,000 lines of keyboard-handling logic [C43] (F, pub 2025-11-24).
  - **Rork** and **Bitrig Remote** [C41][C42].
  - **Not verified** (search budget ran out): Lovable, Bolt, Factory, OpenCode and Sculptor mobile offerings.

### 3.2 Table

Key: Y = verified, Y\* = secondary source, ? = unverified, N = not offered or not documented.

| Product | Platform / tech | Start | Answer/approve | Diffs | Merge | Preview | Terminal | Voice | Push | Live Activity | Widgets |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude (Code tab) | iOS/Android, inside the Claude app; tech ? | Y | Y | Y | N | N | N | ? | Y (tap-through) | N | N |
| ChatGPT / Codex | iOS-first, Android; tech ? | Y | Y | Y | ? | screenshots | ? | Y | Y | Y | Y (tasks, usage) |
| Cursor | iOS only (iOS 26\*); tech ? | Y | Y | Y | Y | demos/screens | ? | Y | Y | Y | ? |
| GitHub Mobile | iOS/Android; tech ? | Y | Y | Y | Y\* | N | N | ? | Y | Y + Android Live Updates | ? |
| Devin | PWA + iOS waitlist\* | Y | Y (Slack buttons) | ? | Y\* | iPad remote desktop | ? | Y | Y | N | N |
| Happy | **Expo**, open source | Y | Y | ? | N | N | session sync | Y | Y | N | N |
| Omnara | iOS/Android/watchOS | Y\* | Y | Y | ? | Y (localhost) | Y | Y | Y\* | N | N |
| Conductor | iPhone, iOS 26 | Y | Y\* | Y\* | Y | ? | ? | ? | weak | ? | ? |
| Kilo | iOS/Android/iPad | Y | Y | Y | Y | ? | ? | Y | Y (input, low balance) | ? | ? |
| Moshi | iOS/Android terminal | via terminal | Y (+Watch) | Y | ? | Y | Y | Y | Y | Y | ? |
| Linear | **Native Swift/Kotlin** | delegate | steer | Y (tap line) | ? | N | N | ? | Y + schedule | N | ? |

Notification action buttons (approve inline) **aren't documented by any major vendor**. All document tap-through only. Veltic could stand out here, but only with a safety design (section 4.4).

### 3.3 What Veltic's companion lacks that would make it attractive (ranked, opinion)

1. **A Live Activity for "agents working / N need you"**, plus an Android 16 Live Update for a run the user chooses to follow. Cursor, Codex, GitHub and Moshi have these. Respect the 8-hour limit and Android's "user-triggered, distinct start and end" policy.
2. **Lock Screen and Home Screen widgets for spending.** Codex shows remaining usage and reset times; Kilo shows per-session cost. This maps directly onto Veltic's spending limits and "understandable spend".
3. **Answer from the notification**: a text reply plus option buttons for agent questions, guarded by expected revision. No one documents this. This is the strongest differentiator in supervision.
4. **Voice:** keyboard dictation at minimum, then push-to-talk instructions. Every serious competitor has voice.
5. **Start work from the phone** through Ask Veltic's plan card: project, agent, billing source, limit, approve. This keeps PRODUCT.md's "prepare, then approve" rule.
6. **A quick diff glance with "tap a line to steer"** (Linear), and **"Fix with agent"** on a failed check (GitHub).
7. **Share-sheet intake**: a screenshot or link becomes a task or instruction (Linear, Kilo, Amp).
8. **Shortcuts, Spotlight and App Intents**: "What needs me?", "Pause all my agents" (Codex, iOS 27 Siri schemas).
9. **Presence-aware push** (Claude) and **notification schedules** (Linear), on top of quiet hours.
10. **App lock with Face ID** (Codex) and **trusted devices** (Claude).
11. Later: Apple Watch quick replies (Moshi, Omnara), iPad split view (Codex).

Veltic already has an advantage that competitors' complaints confirm: work runs in **cloud workspaces**, so the phone isn't relaying to a laptop that must stay awake. Durable cursors and honest "pending/failed" states (invariant 12) address the stale-state and disconnect complaints directly.

### 3.4 What should stay desktop-only or be done differently (opinion, grounded in complaints)

- **Desktop-only:**
  - Full code review of large diffs.
  - Merging into protected or published refs. If merge is ever allowed on the phone, require a step-up and show the exact head and checks.
  - Repository and GitHub sync setup, organization admin, terminal *write* access.
  - Discard, delete and data restore.
  - Raising permission scope.
  - Grounding: HN complaints that "you can wipe your entire desktop from your phone" and that people "direct the agent less" on a phone [C10]; terminals on a 6-inch screen are clunky [C10].
- **Do differently:**
  - Never put Stop and Send in the same spot (Claude #100239 [C5]). Keep Pause, Stop and Discard as separate, fixed controls (invariant 10).
  - Never change policy silently from the phone (Claude #100895 [C6], S).
  - Treat the in-app Needs-you list as the source of truth and push only as a hint. Competitors have blank or missing pushes (Happy #1870, Conductor review) [C29][C32].
  - Turn quiet hours and digests on by default, because of overwork anxiety [C10].
  - Ship Android near iOS, since Cursor and Conductor are iOS-only [C14][C32].

---

## 4. Recommendation

### 4.1 Technology (opinion)

**Expo / React Native for the native companion (iOS first, Android from the same code), plus the responsive web companion kept as the zero-install fallback.**

Why this choice:
- **Linux-first development works.** EAS cloud builds, ad hoc development clients, Metro on Linux, `npx testflight` and EAS Update all run from Linux [S16][S18][S19].
- **One language and one contract.**
  - zod schemas, the tRPC `AppRouter` type, query keys and TanStack Query hooks, and domain state machines (question, limit, pause) are shared from `packages/shared`.
  - Real-time uses tRPC `wsLink` with `connectionParams` [S52].
  - pnpm isolated installs work [S51].
- **Native where it matters, all reachable from Expo in 2026:**
  - Actionable push with text reply [S48].
  - Live Activities and widgets through stable `expo-widgets` [S43][S46].
  - Biometrics and Keychain [S49].
  - Swift "islands" (apple-targets or inline modules) for AppIntent-backed Live Activity and widget buttons, Control Center controls and Watch [S54].
  - A small Kotlin module for Android Live Updates.
- **Reuse of web rendering:** DOM components for the read-only terminal (xterm.js) and the diff renderer [S47].
- **Evidence it works:** comparable products ship on it. Happy and v0 are Expo [C29][C43].

What it costs:
- Tailwind and shadcn components don't transfer. Share **design tokens** (DESIGN.md colours, spacing, type) as a JSON/TS package consumed by both CSS variables and the React Native theme. Whether to use Expo UI (SwiftUI/Compose, stable) or plain RN views for controls is a design-iteration choice.
- NativeWind/Uniwind status was **not verified**.

Why not the alternatives:
- **PWA-only:** no iOS notification actions [S34], no Live Activity or widgets, no background work.
- **Capacitor:** best web reuse but feels like web. Each native surface still needs Swift, Android text replies aren't exposed [S63], and guideline 4.2 is a risk later.
- **Native Swift + Kotlin:** best polish (Linear [C35]), but two codebases, no TypeScript sharing, and it needs a Mac.
- **Tauri:** no remote push [S65].

Target **SDK 57 now** and move to SDK 58 when it's stable; SDK 58 is "built for iOS 27" [S45]. The New Architecture is mandatory, and fine for a new app [S42].

### 4.2 Phased scope

**M0: dogfood spike, about 1–2 weeks.** This is a native-feasibility spike for the companion, not product Phase 1. Record the decision in the canonical docs first.
- `apps/mobile` with Expo Router, app variants (`.dev` development client and dogfood production), and strict TypeScript.
- Screens: **Needs you**, **My agents** with a project filter, and **Agent detail**: latest progress, answer question, queue or send instruction, pause/resume, open preview.
- Data: a small mock tRPC server (Fastify + tRPC `wsLink`) with in-memory state seeded from `mockups-mvp/data.js`. It must be deterministic under `MODEL_MODE=mock`. Every mutation carries an idempotency key and expected revision.
- Offline drafts held locally and clearly marked "Draft · not sent". The reconnect path fetches current state before sending.
- Push: APNs token registration, a "QUESTION" category with option buttons plus a text "Answer…" input, and deep links that **re-fetch current authorized state**.
- Distribution: TestFlight internal.

**M1: daily-driver quality.**
- Face ID app lock, and a step-up for spending-limit changes made in-app (never from a notification).
- Notification preferences (categories, quiet hours, project subscriptions) and presence-aware suppression.
- Read-only terminal tail and diff glance (DOM components).
- Preview in SFSafariViewController with a short-lived preview grant.
- Android development build via APK/`adb`, then Play internal testing.
- Switch from the mock to the real API as Phase 1/2 endpoints land.

**M2: OS integration.**
- Live Activity "Agents · N need you" (push-to-start and update via APNs `liveactivity`; a Pause button through a Swift `LiveActivityIntent`).
- Lock Screen and Home widget "Needs you · spend today".
- Android Live Update for a run the user chose to follow.
- Voice dictation for instructions.
- Share-sheet intake to an Ask Veltic plan card.
- App Intents: "What needs me?", "Pause my agents".

**Later:**
- Apple Watch quick replies (notification mirroring first, a watch app only if it's used).
- Control Center "Pause all".
- iPad split view.
- Start agents from the phone via Ask plan cards.
- External TestFlight cohort, then the App Store (mind guideline 2.5.2 for previews [S68]).

**Desktop-only:** see section 3.4.

### 4.3 Sharing code, auth and realtime with the web app

- **Contracts:** keep `packages/shared` free of DOM code (zod, tRPC types, state machines, formatters, copy strings). The mobile app imports types only, plus a small `api-client` package with the tRPC client factory and TanStack Query helpers that both apps use.
- **Auth:**
  - Native: OAuth 2.0 authorization code with PKCE in `ASWebAuthenticationSession` (via `expo-web-browser`'s auth session) against Veltic's own auth.
  - Store a short-lived access token and a rotating refresh token in `expo-secure-store`. Each phone is a **revocable device record** (account_id, owner_user_id, platform, push token, app version, last seen).
  - Logout or membership removal revokes the refresh token, push subscription and live WebSockets (plan section 9).
  - Passkeys in the native app need Associated Domains, which requires the paid account [S2].
- **Realtime:**
  - The same owner-scoped tRPC WebSocket subscriptions as the web app, with **durable event cursors**. Reconnect on foreground and catch up from the last cursor.
  - iOS suspends sockets in the background, so push is the wake-up and the app re-queries on open.
  - Never subscribe to project-wide agent events and filter on the client (plan section 9).

### 4.4 Notifications end to end

1. **Outbox in the same transaction as the event.**
   - When a question, limit pause, failure or shared review is committed, insert `notification_outbox(account_id, recipient_user_id, event_id, decision_id, category, project_id, dedupe_key = recipient + event/decision, created_at, state)`.
   - This matches plan section 9's outbox and deduplication rule, and invariant 12.
2. **Dispatcher worker.** It loads recipient preferences:
   - categories (input/blockers on by default, completions opt-in), quiet hours in the user's timezone, project subscriptions;
   - presence (suppress if the user was active on a desktop session in the last N seconds, as Claude does [C2]).
   - It then collapses repeats and fans out to each live device subscription.
3. **Transports:**
   - **APNs:** token-based (.p8), HTTP/2, `apns-collapse-id = decision_id`, `thread-id = project`, `category`, and `interruption-level`. Use `time-sensitive` only for blockers the user opted into; it requires the paid account [S2].
   - **Live Activity pushes** go directly to APNs with `apns-push-type: liveactivity` [S46]. Use priority 5 for progress and 10 only for "needs you", because of the hourly budget [S57].
   - **FCM HTTP v1** for Android, with one notification channel per category.
   - **Web Push (VAPID)** for the PWA, using the Declarative Web Push format on Safari 18.4+ [S31].
   - The Expo push service is fine for the first afternoon. Move to direct APNs/FCM straight away, because Live Activities need direct APNs anyway [S46][S48].
4. **Payload privacy.**
   - Lock-screen text is generic by default: "An agent in Kava needs your answer". Send opaque ids and a revision number only. The app fetches detail after authentication (plan section 9).
   - Optionally, a Notification Service Extension can enrich text using a Keychain-shared token, if the user opts into lock-screen detail.
5. **Actions and safety.**
   - Question: option buttons plus a text reply (`UNTextInputNotificationAction` [S59]). The reply is sent with the idempotency key `(device, decision_id, action)` and `expected_revision`.
   - If the question changed or was already answered, the server rejects it. The app then posts "Not sent: this question changed. Open to see the current one."
   - Pause is allowed from a notification or Live Activity because it's reversible.
   - **Raising limits, merging, discarding, sharing and stopping compute are never done from a notification.** Those open the in-app dialog with a step-up. This matches PRODUCT.md's "Never from a sentence" and plan section 9's "not a channel for blindly approving work".
   - Use Apple's authentication-required action option for anything that changes state. Expo's exposure of that option is **unverified**.
6. **Feedback loop.**
   - APNs 410 or FCM `UNREGISTERED` revokes the subscription.
   - Delivery and open metrics feed the success measure: decisions resolved without a laptop, and blocked time. Notification volume is not the measure.

### 4.5 Historical Expo feasibility spike

This was a proposed sequence, not a record of completed verification. It assumes an eligible test device and distribution account chosen for the spike. The SwiftUI follow-up supersedes its Expo implementation choice.

**Preparation**
1. Reconcile the chosen client architecture in the canonical documents before implementation.
2. Confirm membership, provisioning and build-service requirements against the intended testing route [S11][S16][S20].

**Day 1: development client on the phone**
1. Scaffold `apps/mobile` (SDK 57, Expo Router) on a branch, following Expo's monorepo guide [S51].
2. `eas device:create`: open the link on the iPhone to register it.
3. `eas build -p ios --profile development`, install from the QR code, tap the app, then enable Developer Mode and restart [S16][S17].
4. `npx expo start` on Linux. The phone connects over LAN, or with `--tunnel` from elsewhere. From here JavaScript changes hot-reload with no Mac.

**Days 2–3: real flows on mock data**
1. Port the companion screens.
2. Add the mock tRPC server with `wsLink` subscriptions, idempotency keys and expected revisions, and offline drafts.
3. Test reconnects: kill the network, keep the draft, reconnect, send once.

**Days 3–4: push loop**
1. `eas credentials` to create the APNs key.
2. Register the device token with the mock server and send through APNs directly.
3. Add the QUESTION category with buttons and a text reply.
4. Verify: answer from the lock screen, see the acknowledgement, and get a stale-question rejection.
5. Verify the terminated-app case on iOS. This is unverified (section 7).

**Optional development traffic: bridge a test Claude Code session**
- Claude Code hooks include `Notification` (with `permission_prompt` and `idle_prompt` types), `Stop`, and **`PermissionRequest`**, which can return `allow`/`deny` [S69] (F).
- `http` hooks default to a 600-second timeout [S69]. So a PermissionRequest hook can POST to the mock server and wait for the test device's decision. The phone shows the exact tool and input.
- This could exercise "Needs you" traffic through official extension points; no OAuth is extracted (invariant 6).
- Treat it as a dogfood harness, not product architecture.
- Reach the server over Tailscale or another authenticated tunnel. Never expose an unauthenticated approval endpoint.

**Day 5: daily driver**
1. `npx testflight` (or `eas build -p ios --auto-submit`). Answer the export-compliance prompt. Enable the internal group [S19].
2. Install with TestFlight, then point EAS Update's `dogfood` channel at it so JavaScript changes arrive over the air.
3. Keep the `.dev` development client for iteration.

**Week 2 and after**
- Measure decisions resolved on the phone, time from push to answer, false or duplicate alerts, and quiet-hours violations.
- Then build M1. Add the Live Activity and widget (M2) once the push loop proves useful.

**Android variant (if available):** `eas build -p android --profile development`, then `adb install` (exempt from verification [S27]). For daily use, Play internal testing [S28].

**If a Mac exists:** do the same, but use `npx expo run:ios --device` and Xcode/Device Hub for the Swift Live Activity, widget and intent work in M2. That saves cloud builds and gives a real debugger.

---

## 5. Distribution trade-offs recorded at the research date

Free Xcode provisioning was useful for short UI trials, with weekly profile renewal and no native remote push in the reviewed capability table [S1][S2]. Paid membership and internal TestFlight were the proposed route for testing a notification-driven companion. Hosted build services offered a Linux development path, while local Swift debugging and profiling required macOS tooling. These were feasibility conclusions for the Expo proposal; the subsequent SwiftUI decision has different build requirements.

## 6. Mockup observations at the research date

- At the research date, `companion.js` modeled these primitives:
  - "Draft only · not sent"
  - "Hide details on the lock screen"
  - quiet hours ("Hold notifications until the next allowed time")
  - project subscriptions
  - pause that keeps app processes running
  - queued instructions
  - limit updates
- Native adds the OS surfaces in section 3.3 without changing these semantics. The behaviours that matter most are a stale notification resolving to current state and offline drafts never appearing as sent. Port them first.

## 7. Could not verify or conflicting

- **Ad hoc profile lifetime:** 12 months (traditional, third-party) versus "90 days" (Apple DTS forum reply, Aug 2025) [S6][S7]. Check `ExpirationDate`.
- **TestFlight internal review:** that internal builds need no Beta App Review comes from Expo's table and how Apple ties review to external groups. Apple's page doesn't say it outright.
- Whether app extensions count toward the free account's "3 apps per device".
- **GitHub Actions** 10× macOS multiplier on included minutes (third-party only); GitHub's pricing page lists per-minute rates only.
- **Expo:**
  - SDK 58 stable date.
  - Merge state of expo PR #50821 (Live Activity push-to-start token reporting).
  - **iOS action handling when the app is terminated** in `expo-notifications`.
  - Whether Expo exposes the authentication-required action option.
  - `expo-app-intents` details (alpha, docs pending).
- NativeWind/Uniwind status in 2026.
- Apple Developer Program enrolment processing time.
- EAS cloud simulator streaming (cited in the 2026-10-09 note, not re-checked).
- **Competitors:**
  - Implementation tech of the Claude, ChatGPT, Cursor, GitHub, Conductor, Kilo, Replit and Moshi apps.
  - Whether Codex and GitHub Mobile can merge PRs.
  - Devin's native iOS app (secondary source only).
  - Lovable, Bolt, Factory, OpenCode and Sculptor mobile offerings.
  - Cursor's iOS 26 requirement (forum and third-party guide only).
- The WebSearch budget for this session ran out partway through. Later checks used direct fetches of known primary URLs only.

---

## Sources (all checked 2026-10-10; publication date where known)

**Apple distribution and platform**
- [S1] Apple, Developer account overview / memberships. https://developer.apple.com/support/compare-memberships/ (F)
- [S2] Apple, Supported capabilities (iOS), free vs ADP vs ADEP. https://developer.apple.com/help/account/reference/supported-capabilities-ios (P, table parsed from HTML)
- [S3] Apple, Enabling Developer Mode on a device. https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device (P, JSON)
- [S4] Apple, Devices overview (100 per product family per membership year). https://developer.apple.com/help/account/devices/devices-overview/ (F)
- [S5] Apple, Provisioning profile updates (PPQ check-in, offline 7-day profile). https://developer.apple.com/help/account/provisioning-profiles/provisioning-profile-updates/ (F)
- [S6] Apple Developer Forums 796061, DTS reply Aug 2025 (in-house 1 year, ad hoc 90 days, personal 7 days). https://developer.apple.com/forums/thread/796061 (F)
- [S7] Apple QA1878 and third-party guides (profiles 1 year). https://developer.apple.com/library/archive/qa/qa1878/_index.html (S)
- [S8] Apple, TestFlight overview (100 internal, 10,000 external, 90 days, first-build review). https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/ (F)
- [S9] Apple, TestFlight (roles, 30 devices per tester, 100 builds). https://developer.apple.com/testflight/ (F)
- [S10] Apple, Add internal testers ("TestFlight Internal Only"). https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers (S)
- [S11] Apple Developer Program ($99/yr). https://developer.apple.com/programs/ (F)
- [S12] Apple, Xcode Cloud (25 compute hours a month; tiers). https://developer.apple.com/xcode-cloud/ (F)
- [S13] Apple, Configuring your first Xcode Cloud workflow ("Use Xcode to initially configure"). https://developer.apple.com/documentation/xcode/configuring-your-first-xcode-cloud-workflow (P)
- [S14] Apple, What's new in Xcode 27 (Device Hub, coding agents). https://developer.apple.com/xcode/whats-new/ (F). Xcode 27 release 2026-09-14: https://en.wikipedia.org/wiki/Xcode (S)
- [S15] iOS 27 release 2026-09-14: https://9to5mac.com/2026/09/09/apple-confirms-ios-27-release-date-september-14/ (S, pub 2026-09-09); https://www.macrumors.com/2026/09/13/ios-27-release-date-new-features/ (S)
- [S60] Apple, What's new in iOS 27 for developers. https://developer.apple.com/ios/whats-new/ (F)
- [S64] Apple, App Review Guidelines (4.2). https://developer.apple.com/app-store/review/guidelines/ (F)
- [S68] MacRumors, Apple pulls vibe-coding app "Anything" under 2.5.2 (pub 2026-03-30). https://www.macrumors.com/2026/03/30/apple-pulls-vibe-coding-app/ (F)

**Expo, EAS and CI**
- [S16] Expo, Internal distribution. https://docs.expo.dev/build/internal-distribution/ (F)
- [S17] Expo, iOS Developer Mode. https://docs.expo.dev/guides/ios-developer-mode/ (F)
- [S18] Expo, Submit to the Apple App Store ("works on macOS, Linux, and Windows"). https://docs.expo.dev/submit/ios/ (F)
- [S19] Expo, Distribute with TestFlight (internal "Immediately after processing"). https://docs.expo.dev/submit/testflight/ (F). `npx testflight`: https://docs.expo.dev/build-reference/npx-testflight/ (S); https://github.com/expo/testflight (S)
- [S20] Expo pricing. https://expo.dev/pricing (F)
- [S21] Expo, Build setup. https://docs.expo.dev/build/setup/ (F)
- [S22] GitHub, Actions runner pricing. https://docs.github.com/en/billing/reference/actions-runner-pricing (F). macos-26 GA (pub 2026-02-26): https://github.blog/changelog/2026-02-26-macos-26-is-now-generally-available-for-github-hosted-runners/ (S)
- [S23] Codemagic pricing. https://codemagic.io/pricing/ (F)
- [S40] Expo SDK reference (v57). https://docs.expo.dev/versions/latest/ (F)
- [S41] Expo SDK 54 (pub 2025-09-10). https://expo.dev/changelog/sdk-54 (F)
- [S42] Expo SDK 55 (pub 2026-02-25). https://expo.dev/changelog/sdk-55 (F)
- [S43] Expo SDK 56 (pub 2026-05-21). https://expo.dev/changelog/sdk-56 (F)
- [S44] Expo SDK 57 (pub 2026-06-30). https://expo.dev/changelog/sdk-57 (F)
- [S45] Expo SDK 58 beta (pub 2026-09-15). https://expo.dev/changelog/sdk-58-beta (F)
- [S46] expo-widgets. https://docs.expo.dev/versions/latest/sdk/widgets/ (F). Blog (pub 2026-03-04): https://expo.dev/blog/home-screen-widgets-and-live-activities-in-expo (F)
- [S47] Expo DOM components. https://docs.expo.dev/guides/dom-components/ (F)
- [S48] expo-notifications: https://docs.expo.dev/versions/latest/sdk/notifications/ ; sending: https://docs.expo.dev/push-notifications/sending-notifications/ ; custom APNs/FCM: https://docs.expo.dev/push-notifications/sending-notifications-custom/ (F)
- [S49] expo-local-authentication: https://docs.expo.dev/versions/latest/sdk/local-authentication/ ; expo-secure-store: https://docs.expo.dev/versions/latest/sdk/securestore/ (F)
- [S50] expo-background-task. https://docs.expo.dev/versions/latest/sdk/background-task/ (F)
- [S51] Expo monorepos. https://docs.expo.dev/guides/monorepos/ (F)
- [S52] tRPC wsLink. https://trpc.io/docs/client/links/wsLink (F). httpSubscriptionLink: https://trpc.io/docs/client/links/httpSubscriptionLink (S)
- [S53] expo-web-browser. https://docs.expo.dev/versions/latest/sdk/webbrowser/ (F)
- [S54] @bacons/apple-targets. https://github.com/EvanBacon/expo-apple-targets (F)
- [S55] expo-speech-recognition. https://github.com/jamsch/expo-speech-recognition (F)
- [S56] Development builds: https://docs.expo.dev/develop/development-builds/introduction/ ; EAS Update: https://docs.expo.dev/eas-update/introduction/ (F)

**Apple and Android native APIs**
- [S57] ActivityKit push: https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications ; displaying live data: https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities ; ActivityKit: https://developer.apple.com/documentation/activitykit (P/F)
- [S58] WidgetKit interactivity: https://developer.apple.com/documentation/widgetkit/adding-interactivity-to-widgets-and-live-activities ; Controls: https://developer.apple.com/documentation/widgetkit/creating-controls-to-perform-actions-across-the-system (P/F)
- [S59] UNTextInputNotificationAction: https://developer.apple.com/documentation/usernotifications/untextinputnotificationaction ; actionable types: https://developer.apple.com/documentation/usernotifications/declaring-your-actionable-notification-types (P/F)
- [S61] Android 16 progress notifications (updated 2026-03-03): https://developer.android.com/about/versions/16/features/progress-centric-notifications ; Live Updates (updated 2026-10-07): https://developer.android.com/develop/ui/views/notifications/live-update ; Android 17 features (updated 2026-10-01): https://developer.android.com/about/versions/17/features (F)
- [S62] Jetpack Glance (updated 2026-09-15). https://developer.android.com/develop/ui/compose/glance (F)
- [S67] xterm.js: https://github.com/xtermjs/xterm.js ; SwiftTerm: https://github.com/migueldeicaza/SwiftTerm (F)

**Other frameworks**
- [S63] Capacitor releases: https://github.com/ionic-team/capacitor/releases ; Road to Capacitor 9 (pub 2026-08-28): https://ionic.io/blog/the-road-to-capacitor-9 ; push: https://capacitorjs.com/docs/apis/push-notifications ; local notifications: https://capacitorjs.com/docs/apis/local-notifications ; Capawesome: https://capawesome.io/plugins/ ; community Live Activity plugin: https://github.com/kisimediaDE/capacitor-live-activity (F)
- [S65] Tauri releases: https://github.com/tauri-apps/tauri/releases ; blog: https://v2.tauri.app/blog/ ; Tauri 2.0 (pub 2024-10-02): https://v2.tauri.app/blog/tauri-20/ ; biometric plugin: https://v2.tauri.app/plugin/biometric/ ; notification plugin: https://github.com/tauri-apps/plugins-workspace/tree/v2/plugins/notification (F)
- [S66] Lynx: https://lynxjs.org/blog ; Flutter: https://docs.flutter.dev/release/whats-new ; Compose Multiplatform 1.8 (pub 2025-05): https://blog.jetbrains.com/kotlin/2025/05/compose-multiplatform-1-8-0-released-compose-multiplatform-for-ios-is-stable-and-production-ready/ ; Skip: https://skip.dev/blog/ ; Valdi: https://github.com/Snapchat/Valdi (F)

**Sideloading, EU and Android distribution**
- [S24] AltStore PAL vs Classic: https://faq.altstore.io/altstore-pal-v.-altstore-classic.md ; Distribute with AltStore PAL: https://faq.altstore.io/developers/distribute-with-altstore-pal.md (F)
- [S25] SideStore intro: https://docs.sidestore.io/docs/intro ; prerequisites: https://docs.sidestore.io/docs/installation/prerequisites (F)
- [S26] Apple, Web Distribution in the EU (Attachment 14 effective 2026-10-01; 5% CTC): https://developer.apple.com/support/web-distribution-eu/ ; DMA and apps in the EU: https://developer.apple.com/support/dma-and-apps-in-the-eu/ (F)
- [S27] Android developer verification: https://developer.android.com/developer-verification ; FAQ: https://developer.android.com/developer-verification/guides/faq (F)
- [S28] Play Console, internal testing. https://support.google.com/googleplay/android-developer/answer/9845334 (F)
- [S29] Firebase App Distribution (last updated 2026-10-07). https://firebase.google.com/docs/app-distribution (F)

**PWA**
- [S30] WebKit, Web Push for Web Apps on iOS and iPadOS (pub 2023-02-16). https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ (F)
- [S31] WebKit, Meet Declarative Web Push (pub 2025-03-27). https://webkit.org/blog/16535/ (F)
- [S32] WebKit, News from WWDC25: WebKit in Safari 26 beta (pub 2025-06-09). https://webkit.org/blog/16993/ (F)
- [S33] WebKit, Features for Safari 27.0 (pub 2026-09-17). https://webkit.org/blog/18325/ (F)
- [S34] caniuse, Notification actions. https://caniuse.com/mdn-api_notification_actions (F); MDN BCD: https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/ServiceWorkerRegistration.json (F)
- [S35] caniuse: https://caniuse.com/background-sync ; https://caniuse.com/mdn-api_navigator_setappbadge ; https://caniuse.com/web-speech ; https://caniuse.com/webauthn (F)
- [S36] WebKit storage policy (pub 2023-08-10): https://webkit.org/blog/14403/ ; ITP (pub 2020-03-24): https://webkit.org/blog/10218/ (F)
- [S37] EU Home Screen web apps reversal (pub 2024-03-01): https://9to5mac.com/2024/03/01/apple-home-screen-web-apps-ios-17-eu/ ; https://www.macrumors.com/2024/03/01/apple-walks-back-decision-to-disable-eu-web-apps/ (F)

**Claude Code**
- [S69] Claude Code hooks (Notification types, PermissionRequest decision control, 600 s http/command default timeout). https://code.claude.com/docs/en/hooks (F)

**Competitors**
- [C1] Claude Code on mobile: https://code.claude.com/docs/en/mobile (F)
- [C2] Remote Control: https://code.claude.com/docs/en/remote-control (F)
- [C3] Claude Code on the web: https://code.claude.com/docs/en/claude-code-on-the-web (F)
- [C4] https://github.com/anthropics/claude-code/issues/34255 (F)
- [C5] …/issues/100239 (F)
- [C6] …/issues/100895 (S)
- [C7] …/issues/98879 (S)
- [C8] …/issues/98504 (S)
- [C9] Codex changelog: https://learn.chatgpt.com/docs/changelog (F)
- [C10] HN: https://news.ycombinator.com/item?id=48140529 (F)
- [C11] HN: https://news.ycombinator.com/item?id=48850170 (F)
- [C12] Cursor iOS app changelog (2026-06-29): https://cursor.com/changelog/ios-mobile-app (F)
- [C13] https://cursor.com/changelog (F)
- [C14] https://forum.cursor.com/t/cursor-mobile-app-for-ios/163417 (F)
- [C15] https://forum.cursor.com/t/cursor-mobile-and-remote-control-hard-to-use/171650 (S)
- [C16] Third-party guide (updated 2026-08-22): https://learncursor.dev/guides/cursor-mobile (F)
- [C17] https://github.blog/changelog/2026-02-26-github-mobile-track-coding-agent-progress-in-real-time-with-live-notifications/ (S)
- [C18] https://github.blog/changelog/2026-07-08-github-mobile-live-notifications-for-copilot-cli-sessions/ (F)
- [C19] https://github.blog/changelog/2026-04-01-github-mobile-stay-in-flow-with-a-refreshed-copilot-tab-and-native-session-logs/ (F)
- [C20] https://github.blog/changelog/2026-04-08-github-mobile-research-and-code-with-copilot-cloud-agent-anywhere/ (F)
- [C21] https://github.blog/changelog/2026-07-23-github-mobile-fix-failing-actions-checks-with-copilot-cloud-agent/ (F)
- [C22] https://github.blog/changelog/2026-02-11-github-mobile-model-picker-for-copilot-coding-agent/ (S)
- [C23] https://github.com/github/docs/blob/main/CHANGELOG.md (F)
- [C24] https://docs.github.com/en/get-started/using-github/github-mobile (F)
- [C25] Replit: https://replit.com/mobile ; https://docs.replit.com/build/mobile-app ; https://blog.replit.com/mobile-apps (F/S)
- [C26] Devin release notes 2026: https://docs.devin.ai/release-notes/2026 (F)
- [C27] https://alphasignal.ai/news/cognition-brings-devin-mobile-to-iphone-so-developers-code-on-the-go (S)
- [C28] Jules third-party clients: https://play.google.com/store/apps/details?id=com.alhoussen.jules_skater ; https://github.com/linkalls/jules-mobile-client (S)
- [C29] Happy: https://happy.engineering/docs/features/ ; https://github.com/slopus/happy (F)
- [C30] Omnara: https://apps.apple.com/us/app/omnara-claude-codex-mobile/id6748426727 ; https://omnara.com ; https://github.com/omnara-ai/omnara (F)
- [C31] Warp: https://docs.warp.dev/platform/ (F); https://x.com/warpdotdev/status/2045253339055595649 (S)
- [C32] Conductor: https://conductor.build/changelog/0.90.0-conductor-for-ios ; https://apps.apple.com/us/app/conductor-build/id6791228564 (F)
- [C33] Vibe Kanban: https://vibekanban.com/blog/shutdown ; https://github.com/BloopAI/vibe-kanban/issues/2108 (S)
- [C34] Terragon: https://terragonlabs.com (S)
- [C35] Linear: https://linear.app/mobile ; https://linear.app/changelog/2026-07-30-coding-sessions-on-mobile (F); https://news.ycombinator.com/item?id=41620661 (S)
- [C36] Kilo: https://kilo.ai/mobile (F)
- [C37] Amp: https://ampcode.com/manual ; https://ampcode.com/news (F)
- [C38] Moshi: https://getmoshi.app (F)
- [C39] Paseo: https://paseo.sh (F)
- [C40] VibeTunnel: https://github.com/amantus-ai/vibetunnel (F)
- [C41] Bitrig: https://bitrig.com (F)
- [C42] Rork: https://rork.com (F)
- [C43] Vercel, How we built the v0 iOS app (pub 2025-11-24): https://vercel.com/blog/how-we-built-the-v0-ios-app (F)
- [C44] Claude App Store listing: https://apps.apple.com/us/app/claude-by-anthropic/id6473753684 (F)
