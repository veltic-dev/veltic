import Foundation
import Observation

/// A screen the mock app opens on launch, for previews and simulator screenshots
/// (`-VelticMock -VelticRoute agent`). Ignored outside mock mode.
public enum DemoRoute: String, Sendable, CaseIterable {
    case signin, signinCode = "signin-code", home, homeBrief = "home-brief", answer, agents, agent, agentTop = "agent-top",
        agentQuestion = "agent-question", changes, preview, projects, board, task, start, ask, you

    public static func parse(_ arguments: [String]) -> DemoRoute? {
        guard let index = arguments.firstIndex(of: "-VelticRoute"), arguments.indices.contains(index + 1) else { return nil }
        return DemoRoute(rawValue: arguments[index + 1])
    }
}

/// The app's root state: which instance, signed in or not, and the signed-in session.
@MainActor
@Observable
public final class AppModel {
    public enum Phase: Equatable {
        case launching
        case signedOut(notice: String?)
        case signedIn
    }

    public private(set) var phase: Phase = .launching
    public private(set) var instance: URL
    public private(set) var session: Session?
    public let isMock: Bool
    public let demoRoute: DemoRoute?
    @ObservationIgnored private let tokens: any TokenStore
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let makeAPI: @MainActor (URL, any TokenStore) -> any VelticAPI
    @ObservationIgnored private let makeDeviceAuth: @MainActor (URL) -> any DeviceAuthService

    private static let instanceKey = "instanceURL"
    private static func webOriginKey(_ instance: URL) -> String { "webOrigin." + InstanceURL.label(instance) }

    public init(
        isMock: Bool, demoRoute: DemoRoute? = nil, tokens: any TokenStore, defaults: UserDefaults = .standard,
        makeAPI: @escaping @MainActor (URL, any TokenStore) -> any VelticAPI,
        makeDeviceAuth: @escaping @MainActor (URL) -> any DeviceAuthService
    ) {
        self.isMock = isMock
        self.demoRoute = isMock ? demoRoute : nil
        self.tokens = tokens
        self.defaults = defaults
        self.makeAPI = makeAPI
        self.makeDeviceAuth = makeDeviceAuth
        instance = defaults.string(forKey: Self.instanceKey).flatMap(InstanceURL.normalize) ?? InstanceURL.hosted
    }

    /// The real app: the Keychain and the /v1 API.
    public static func live() -> AppModel {
        AppModel(
            isMock: false, tokens: KeychainTokenStore(),
            makeAPI: { instance, tokens in HTTPVelticAPI(instance: instance, token: { tokens.read(instance: instance) }) },
            makeDeviceAuth: { HTTPDeviceAuth(instance: $0) })
    }

    /// The demo app: in-memory data that behaves like the server.
    public static func mock(route: DemoRoute? = nil) -> AppModel {
        let signedOut = route == .signin || route == .signinCode
        let tokens = MemoryTokenStore(signedOut ? [:] : [InstanceURL.hosted.absoluteString: "mock-session-token"])
        let defaults = UserDefaults(suiteName: "dev.veltic.companion.mock") ?? .standard
        defaults.removeObject(forKey: instanceKey)
        let api = MockAPI()
        return AppModel(
            isMock: true, demoRoute: route, tokens: tokens, defaults: defaults,
            makeAPI: { _, _ in api },
            makeDeviceAuth: { _ in MockDeviceAuth(approveAfter: route == .signinCode ? 10_000 : 2) })
    }

    public func launch() {
        guard phase == .launching else { return }
        if tokens.read(instance: instance) != nil {
            startSession()
        } else {
            phase = .signedOut(notice: nil)
        }
    }

    public func setInstance(_ url: URL) {
        guard url != instance else { return }
        instance = url
        defaults.set(url.absoluteString, forKey: Self.instanceKey)
        // Switching back to an instance this phone is still signed in to resumes that session.
        if phase != .signedIn, tokens.read(instance: url) != nil { startSession() }
    }

    public func makeSignIn() -> SignInModel {
        SignInModel(app: self)
    }

    func deviceAuth() -> any DeviceAuthService { makeDeviceAuth(instance) }

    /// Called once the browser approved this phone.
    func signedIn(token: String, webOrigin: URL?) throws {
        try tokens.save(token, instance: instance)
        if let webOrigin { defaults.set(webOrigin.absoluteString, forKey: Self.webOriginKey(instance)) }
        startSession()
    }

    private func startSession() {
        let api = makeAPI(instance, tokens)
        let web = defaults.string(forKey: Self.webOriginKey(instance)).flatMap(URL.init(string:))
        session = Session(api: api, instance: instance, webOrigin: web, isMock: isMock) { [weak self] in
            self?.sessionEnded()
        }
        phase = .signedIn
    }

    /// Sign out: end the session on the server, then forget the token here.
    public func signOut() async {
        let api = session?.api
        await api?.signOut()
        tokens.delete(instance: instance)
        session = nil
        phase = .signedOut(notice: "You're signed out. This phone no longer has access.")
    }

    /// A 401 from anywhere: the session was revoked or expired.
    public func sessionEnded() {
        guard phase == .signedIn else { return }
        tokens.delete(instance: instance)
        session = nil
        phase = .signedOut(notice: "Your session ended. Sign in again to continue.")
    }
}

/// The sign-in screen: an editable instance, then the device code flow.
@MainActor
@Observable
public final class SignInModel {
    public var instanceText: String
    public private(set) var flow = DeviceFlow()
    public private(set) var instanceError: String?
    public private(set) var now = Date()
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var run = 0

    init(app: AppModel) {
        self.app = app
        instanceText = app.instance.absoluteString
    }

    public var instanceLabel: String { InstanceURL.label(app?.instance ?? InstanceURL.hosted) }
    public var isDefaultInstance: Bool { app?.instance == InstanceURL.hosted }
    public var isRunning: Bool { task != nil }

    /// Seconds left on the current code.
    public var secondsLeft: Int? {
        guard case .waiting = flow.phase, let deadline = flow.deadline else { return nil }
        return max(0, Int(deadline.timeIntervalSince(now).rounded(.up)))
    }

    public func applyInstance() -> Bool {
        guard let url = InstanceURL.normalize(instanceText) else {
            instanceError = "Enter an address like https://app.veltic.dev or http://192.168.1.20:8787."
            return false
        }
        instanceError = nil
        instanceText = url.absoluteString
        app?.setInstance(url)
        return true
    }

    public func resetInstance() {
        instanceText = InstanceURL.hosted.absoluteString
        _ = applyInstance()
    }

    public func start() {
        guard task == nil, applyInstance(), let app, app.phase != .signedIn else { return }
        let runner = DeviceSignIn(service: app.deviceAuth())
        run += 1
        let current = run
        task = Task {
            let final = await runner.run { [weak self] flow in await self?.update(flow, run: current) }
            guard current == run else { return }
            task = nil
            guard case .approved(let token) = final.phase else { return }
            do {
                try self.app?.signedIn(token: token, webOrigin: Self.origin(of: final.issued))
            } catch {
                flow.failed("Couldn't save the session on this phone. Try again.")
            }
        }
    }

    private func update(_ flow: DeviceFlow, run: Int) {
        guard run == self.run else { return }
        self.flow = flow
    }

    /// The web app's origin, from the approval page the server named.
    static func origin(of code: DeviceCode?) -> URL? {
        guard let code, var components = URLComponents(string: code.verificationURI) else { return nil }
        components.path = ""
        components.query = nil
        return components.url
    }

    public func cancel() {
        run += 1
        task?.cancel()
        task = nil
        flow = DeviceFlow()
    }

    public func tick() { now = Date() }
}
