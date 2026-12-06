import Foundation
import Testing
@testable import VelticKit

/// A scripted device endpoint and a fake clock that only moves when the flow sleeps.
final class ScriptedDevice: DeviceAuthService, @unchecked Sendable {
    let lock = NSLock()
    var code: DeviceCode
    var results: [Result<DevicePollResult, APIError>]
    var codeError: APIError?
    private(set) var polls = 0
    private(set) var sleeps: [TimeInterval] = []
    private(set) var clock = Date(timeIntervalSince1970: 1_000_000)

    init(results: [Result<DevicePollResult, APIError>], expiresIn: Int = 600, interval: Int = 5, codeError: APIError? = nil) {
        code = DeviceCode(
            deviceCode: "dc", userCode: "WDJB-MJHT", verificationURI: "https://app.veltic.dev/device",
            verificationURIComplete: "https://app.veltic.dev/device?user_code=WDJB-MJHT", expiresIn: expiresIn, interval: interval)
        self.results = results
        self.codeError = codeError
    }

    func requestCode() async throws -> DeviceCode {
        if let codeError { throw codeError }
        return code
    }

    func poll(deviceCode: String) async throws -> DevicePollResult {
        let next: Result<DevicePollResult, APIError> = lock.withLock {
            polls += 1
            return results.isEmpty ? .success(.pending) : results.removeFirst()
        }
        return try next.get()
    }

    func sleep(_ seconds: TimeInterval) {
        lock.withLock {
            sleeps.append(seconds)
            clock = clock.addingTimeInterval(seconds)
        }
    }

    func now() -> Date { lock.withLock { clock } }

    func runner() -> DeviceSignIn {
        DeviceSignIn(service: self, sleep: { [self] in self.sleep($0) }, now: { [self] in self.now() })
    }
}

actor Phases {
    var seen: [DeviceFlow.Phase] = []
    func add(_ phase: DeviceFlow.Phase) { seen.append(phase) }
}

@Suite("Device sign-in polling")
struct DeviceFlowTests {
    @Test func pendingThenSlowDownThenApproved() async {
        let device = ScriptedDevice(results: [.success(.pending), .success(.pending), .success(.slowDown), .success(.approved(token: "tok"))])
        let phases = Phases()
        let flow = await device.runner().run { await phases.add($0.phase) }
        #expect(flow.phase == .approved(token: "tok"))
        #expect(device.sleeps == [5, 5, 5, 10])
        #expect(device.polls == 4)
        #expect(flow.issued?.userCode == "WDJB-MJHT")
        let seen = await phases.seen
        #expect(seen.first == .requesting)
        #expect(seen.contains(.waiting(device.code)))
    }

    @Test func expiresWhenTheCodeRunsOut() async {
        let device = ScriptedDevice(results: [], expiresIn: 12, interval: 5)
        let flow = await device.runner().run { _ in }
        #expect(flow.phase == .expired)
        #expect(device.polls == 2)
    }

    @Test func serverSaysExpired() async {
        let device = ScriptedDevice(results: [.success(.pending), .success(.expired)])
        let flow = await device.runner().run { _ in }
        #expect(flow.phase == .expired)
        #expect(device.polls == 2)
    }

    @Test func denied() async {
        let device = ScriptedDevice(results: [.success(.denied)])
        let flow = await device.runner().run { _ in }
        #expect(flow.phase == .denied)
        #expect(device.polls == 1)
    }

    @Test func offlineWhileWaitingKeepsTheCodeAndBacksOff() async {
        let device = ScriptedDevice(results: [.failure(.offline), .failure(.offline), .success(.approved(token: "tok"))])
        let flow = await device.runner().run { _ in }
        #expect(flow.phase == .approved(token: "tok"))
        #expect(device.sleeps == [5, 10, 15])
    }

    @Test func noCodeWhenOffline() async {
        let device = ScriptedDevice(results: [], codeError: .offline)
        let flow = await device.runner().run { _ in }
        guard case .failed(let message) = flow.phase else {
            Issue.record("expected failure, got \(flow.phase)")
            return
        }
        #expect(message.contains("offline"))
        #expect(device.polls == 0)
    }

    @Test func slowDownAccumulates() {
        var flow = DeviceFlow()
        let start = Date(timeIntervalSince1970: 0)
        flow.start()
        flow.received(ScriptedDevice(results: []).code, now: start)
        #expect(flow.handle(.slowDown, now: start) == 10)
        #expect(flow.handle(.slowDown, now: start) == 15)
        #expect(flow.handle(.pending, now: start) == 15)
        #expect(flow.handle(.approved(token: "t"), now: start) == nil)
        #expect(flow.handle(.pending, now: start) == nil)
    }

    @Test func pollResponses() {
        func result(_ status: Int, _ json: String) -> DevicePollResult {
            DevicePollResult.from(status: status, body: Data(json.utf8))
        }
        #expect(result(400, #"{"error":"authorization_pending","error_description":"Waiting"}"#) == .pending)
        #expect(result(400, #"{"error":"slow_down","error_description":"Slow down"}"#) == .slowDown)
        #expect(result(400, #"{"error":"expired_token","error_description":"Expired"}"#) == .expired)
        #expect(result(400, #"{"error":"invalid_grant","error_description":"Used"}"#) == .expired)
        #expect(result(400, #"{"error":"access_denied","error_description":"Denied"}"#) == .denied)
        #expect(result(200, #"{"access_token":"abc.def","token_type":"Bearer","expires_in":604800}"#) == .approved(token: "abc.def"))
        #expect(result(400, #"{"error":"invalid_client","error_description":"Unknown client"}"#) == .failed("Unknown client"))
        #expect(result(429, "Too many requests") == .slowDown)
    }
}
