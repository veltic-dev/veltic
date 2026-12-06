import Foundation

/// The code to show while you approve this phone in a browser (POST /api/auth/device/code).
public struct DeviceCode: Codable, Sendable, Equatable {
    public var deviceCode: String
    public var userCode: String
    public var verificationURI: String
    public var verificationURIComplete: String?
    public var expiresIn: Int
    public var interval: Int

    enum CodingKeys: String, CodingKey {
        case deviceCode = "device_code"
        case userCode = "user_code"
        case verificationURI = "verification_uri"
        case verificationURIComplete = "verification_uri_complete"
        case expiresIn = "expires_in"
        case interval
    }

    public init(
        deviceCode: String, userCode: String, verificationURI: String, verificationURIComplete: String?,
        expiresIn: Int, interval: Int
    ) {
        self.deviceCode = deviceCode
        self.userCode = userCode
        self.verificationURI = verificationURI
        self.verificationURIComplete = verificationURIComplete
        self.expiresIn = expiresIn
        self.interval = interval
    }

    /// "app.veltic.dev/device", the page to open on a computer.
    public var shortVerificationURI: String {
        guard let url = URL(string: verificationURI), let host = url.host() else { return verificationURI }
        let port = url.port.map { ":\($0)" } ?? ""
        return host + port + url.path()
    }

    /// The link that opens the approval page with the code filled in.
    public var approvalURL: URL? {
        URL(string: verificationURIComplete ?? "") ?? URL(string: verificationURI)
    }
}

/// One answer from POST /api/auth/device/token.
public enum DevicePollResult: Sendable, Equatable {
    case approved(token: String)
    case pending
    case slowDown
    case expired
    case denied
    case failed(String)

    /// Maps the RFC 8628 error codes the server returns with a 400.
    public static func from(status: Int, body: Data) -> DevicePollResult {
        if status == 429 { return .slowDown }
        let json = try? JSONDecoder().decode(JSONValue.self, from: body)
        if (200..<300).contains(status) {
            guard let token = json?["access_token"]?.string, !token.isEmpty else {
                return .failed("The server approved the sign-in but sent no session.")
            }
            return .approved(token: token)
        }
        let code = (json?["error"]?.string ?? json?["error"]?["code"]?.string ?? json?["code"]?.string ?? "").lowercased()
        switch code {
        case "authorization_pending": return .pending
        case "slow_down": return .slowDown
        case "expired_token", "invalid_grant": return .expired
        case "access_denied": return .denied
        default:
            let message = json?["error_description"]?.string ?? json?["message"]?.string
            return .failed(message ?? "Sign-in failed (error \(status)). Request a new code.")
        }
    }
}

public protocol DeviceAuthService: Sendable {
    func requestCode() async throws -> DeviceCode
    func poll(deviceCode: String) async throws -> DevicePollResult
}

public struct HTTPDeviceAuth: DeviceAuthService {
    public static let clientId = "veltic-ios"
    let client: HTTPClient

    public init(instance: URL) {
        client = HTTPClient(baseURL: instance, token: { nil })
    }

    public func requestCode() async throws -> DeviceCode {
        let body = try JSONEncoder.sorted.encode(["client_id": Self.clientId])
        return try await client.send(APIRequest(.post, "/api/auth/device/code", body: body, authenticated: false))
    }

    public func poll(deviceCode: String) async throws -> DevicePollResult {
        let body = try JSONEncoder.sorted.encode([
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            "device_code": deviceCode,
            "client_id": Self.clientId,
        ])
        let (data, status) = try await client.response(APIRequest(.post, "/api/auth/device/token", body: body, authenticated: false))
        if status >= 500 { throw APIError.server(status: status, message: "") }
        return DevicePollResult.from(status: status, body: data)
    }
}

/// The device sign-in state machine: show the code, poll at the server's interval, add five
/// seconds on slow_down, stop on approval, denial or expiry. Pure, so tests drive it directly.
public struct DeviceFlow: Sendable, Equatable {
    public enum Phase: Sendable, Equatable {
        case idle
        case requesting
        case waiting(DeviceCode)
        case approved(token: String)
        case expired
        case denied
        case failed(String)
    }

    public private(set) var phase: Phase = .idle
    public private(set) var interval: TimeInterval = 5
    public private(set) var deadline: Date?
    /// Consecutive polls that couldn't reach the server.
    public private(set) var unreachable = 0
    /// The code this flow received, kept after it ends.
    public private(set) var issued: DeviceCode?

    public init() {}

    public var code: DeviceCode? {
        if case .waiting(let code) = phase { return code }
        return nil
    }

    public mutating func start() {
        phase = .requesting
        deadline = nil
        unreachable = 0
    }

    public mutating func received(_ code: DeviceCode, now: Date) {
        phase = .waiting(code)
        issued = code
        interval = TimeInterval(max(1, code.interval))
        deadline = now.addingTimeInterval(TimeInterval(max(1, code.expiresIn)))
    }

    public mutating func failed(_ message: String) {
        phase = .failed(message)
    }

    /// Applies one poll result and returns the delay before the next poll, or nil to stop.
    public mutating func handle(_ result: DevicePollResult, now: Date) -> TimeInterval? {
        guard case .waiting = phase else { return nil }
        unreachable = 0
        switch result {
        case .approved(let token):
            phase = .approved(token: token)
            return nil
        case .pending:
            break
        case .slowDown:
            interval += 5
        case .expired:
            phase = .expired
            return nil
        case .denied:
            phase = .denied
            return nil
        case .failed(let message):
            phase = .failed(message)
            return nil
        }
        return expireIfDue(now: now) ? nil : interval
    }

    /// The server couldn't be reached: keep the code and try again, more slowly.
    public mutating func unreachable(now: Date) -> TimeInterval? {
        guard case .waiting = phase else { return nil }
        unreachable += 1
        return expireIfDue(now: now) ? nil : interval * Double(min(4, unreachable + 1))
    }

    /// Marks the code expired once its lifetime has passed.
    @discardableResult
    public mutating func expireIfDue(now: Date) -> Bool {
        guard case .waiting = phase, let deadline, now >= deadline else { return false }
        phase = .expired
        return true
    }
}

/// Runs the flow against a service: request a code, then poll until it ends or the task is
/// cancelled. Sleeping and the clock are injected so tests run instantly.
public struct DeviceSignIn: Sendable {
    let service: any DeviceAuthService
    let sleep: @Sendable (TimeInterval) async throws -> Void
    let now: @Sendable () -> Date

    public init(
        service: any DeviceAuthService,
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.service = service
        self.sleep = sleep
        self.now = now
    }

    @discardableResult
    public func run(onChange: @escaping @Sendable (DeviceFlow) async -> Void) async -> DeviceFlow {
        var flow = DeviceFlow()
        flow.start()
        await onChange(flow)
        let code: DeviceCode
        do {
            code = try await service.requestCode()
        } catch {
            flow.failed(APIError.from(error) == .offline
                ? "You're offline. Connect to the internet and try again."
                : "Couldn't get a sign-in code. Check the instance address under Advanced and try again.")
            await onChange(flow)
            return flow
        }
        flow.received(code, now: now())
        await onChange(flow)
        var delay = flow.interval
        while true {
            do { try await sleep(delay) } catch { return flow }
            if Task.isCancelled { return flow }
            if flow.expireIfDue(now: now()) {
                await onChange(flow)
                return flow
            }
            let next: TimeInterval?
            do {
                next = flow.handle(try await service.poll(deviceCode: code.deviceCode), now: now())
            } catch {
                if Task.isCancelled { return flow }
                next = flow.unreachable(now: now())
            }
            await onChange(flow)
            guard let next else { return flow }
            delay = next
        }
    }
}
