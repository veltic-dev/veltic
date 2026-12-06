import Foundation
import Testing
@testable import VelticKit

enum Fixture {
    struct Missing: Error { let name: String }

    static func data(_ name: String) throws -> Data {
        guard let url = Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures") else {
            throw Missing(name: name)
        }
        return try Data(contentsOf: url)
    }

    static func decode<T: Decodable>(_ name: String, as type: T.Type = T.self) throws -> T {
        try JSONDecoder().decode(T.self, from: data(name))
    }
}

@Suite("Decoding real /v1 responses")
struct DecodingTests {
    @Test func me() throws {
        let me: Me = try Fixture.decode("me")
        #expect(me.name == "Pawel Nowak")
        #expect(me.accountName == "Larkspur")
        #expect(me.roleLabel == "Owner")
        #expect(me.projects?.map(\.name) == ["Lumen", "Ferryman"])
        #expect(me.aiDefault?.model == "Claude Sonnet 5.5")
        #expect(me.runtime?.mode == "live")
        #expect(me.prefs?["today"]?.strings == ["3f6c1a2e-0b1d-4c8e-9a51-6d2f8e7a1b01"])
    }

    @Test func companionHome() throws {
        let home: CompanionHome = try Fixture.decode("companion-home")
        #expect(home.needsYou.map(\.kind) == [.question, .question, .limit, .review])
        let question = home.needsYou[0]
        #expect(question.seq == 8)
        #expect(question.workspaceRevision == 6)
        #expect(question.quickAnswers == ["Ignore unknown columns", "Reject the import"])
        #expect(question.title == "CSV validation")
        let keys = home.needsYou[1]
        #expect(keys.requiresSecureInput)
        #expect(keys.quickAnswers.isEmpty)
        #expect(keys.label == "Needs keys")
        let review = home.needsYou[3]
        #expect(review.title == "Review LUM-19 · Remember dashboard filters")
        #expect(review.agent == nil)
        #expect(home.workingNow.first?.currentPlanStep == "Connect the form to the sign-in API")
        #expect(abs((home.workingNow.first?.fraction ?? 0) - 0.226) < 0.0001)
        #expect(home.brief.newCount == 3)
        #expect(home.brief.items.first?.finding.severity == "p1")
        #expect(home.brief.items.first?.deskName == "Product watch")
        #expect(home.today.first?.summary == "2 need you · 1 working · 1 app running · 5 open tasks")
    }

    @Test func workspaces() throws {
        let list: [Workspace] = try Fixture.decode("workspaces")
        #expect(list.count == 3)
        let signin = list[0]
        #expect(signin.status == .running)
        #expect(abs(signin.usage.total - 2.26) < 0.0001)
        #expect(signin.progress == "Connecting the sign-in form to the API")
        #expect(signin.plan.map(\.state) == [.done, .active, .pending])
        #expect(signin.plan[2].id == "step-3")
        #expect(signin.currentStep == "Connect the form to the sign-in API")
        #expect(signin.draft == "Connecting the form now")
        #expect(Format.date(signin.updatedAt) != nil)
        let reading = list[1]
        #expect(reading.pausedAtLimit)
        #expect(reading.needsAttention)
        #expect(LifecycleAction.allowed(for: reading) == [.resume, .stop])
        #expect(list[2].status == .unknown)
    }

    @Test func events() throws {
        let events: [AgentEvent] = try Fixture.decode("events")
        #expect(events.count == 8)
        let read = try #require(events[2].tool)
        #expect(read.description == "Read the shipment importer")
        #expect(read.detail == "src/import/shipments.ts")
        #expect(read.durationLabel == "120 ms")
        let legacy = try #require(events[3].tool)
        #expect(legacy.description == "Run a command")
        #expect(legacy.detail == "pnpm test import")
        let running = try #require(events[4].tool)
        #expect(running.status == .running)
        #expect(running.description == "Run the checks")
        #expect(events[4].canChange)
        #expect(events[6].options == ["Ignore unknown columns", "Reject the import"])
        #expect(!events[6].requiresSecureInput)
        #expect(events[7].requiresSecureInput)
    }

    @Test func tasks() throws {
        let tasks: [BoardTask] = try Fixture.decode("tasks")
        #expect(tasks[0].status == .doing)
        #expect(tasks[0].revision == 5)
        #expect(tasks[1].status == .unknown)
        #expect(tasks[1].isHighPriority)
    }

    @Test func deviceCode() throws {
        let code: DeviceCode = try Fixture.decode("device-code")
        #expect(code.userCode == "WDJB-MJHT")
        #expect(code.interval == 5)
        #expect(code.shortVerificationURI == "app.veltic.dev/device")
        #expect(code.approvalURL?.absoluteString == "https://app.veltic.dev/device?user_code=WDJB-MJHT")
    }

    /// Responses captured from a seeded mock-mode instance of main on 2026-10-26.
    @Test func capturedServerResponses() throws {
        let me: Me = try Fixture.decode("real-me")
        #expect(me.projects?.count == 5)
        let home: CompanionHome = try Fixture.decode("real-companion-home")
        #expect(home.needsYou == home.needsYou.ordered())
        #expect(home.needsYou.filter { $0.kind == .question }.allSatisfy { $0.seq != nil && $0.agent != nil && !$0.quickAnswers.isEmpty })
        #expect(home.today.count == 2)
        let workspaces: [Workspace] = try Fixture.decode("real-workspaces")
        #expect(workspaces.count >= 6)
        #expect(workspaces.allSatisfy { $0.status != .unknown })
        let events: [AgentEvent] = try Fixture.decode("real-events")
        let entries = Timeline.build(events: events, workspace: workspaces.first { $0.name == "Email sign-in" })
        #expect(entries.count > 5)
        let tasks: [BoardTask] = try Fixture.decode("real-tasks")
        #expect(tasks.allSatisfy { $0.status != .unknown })
    }

    @Test func homeSkipsItemsItCantRead() throws {
        var json = try JSONDecoder().decode(JSONValue.self, from: Fixture.data("companion-home"))
        guard case .object(var object) = json, case .array(var needs) = object["needsYou"] else {
            Issue.record("fixture shape changed")
            return
        }
        needs.insert(["kind": "question", "text": "No project"], at: 1)
        object["needsYou"] = .array(needs)
        json = .object(object)
        let home = try JSONDecoder().decode(CompanionHome.self, from: JSONEncoder().encode(json))
        #expect(home.needsYou.count == 4)
        #expect(home.needsYou.map(\.kind) == [.question, .question, .limit, .review])
    }

    @Test func errorBodies() {
        let stale = Data(#"{"error":{"code":"STALE_REVISION","message":"This question was already answered or replaced."}}"#.utf8)
        #expect(APIError.from(status: 412, body: stale) == .stale("This question was already answered or replaced."))
        let busy = Data(#"{"error":{"code":"IN_PROGRESS","message":"Still running"}}"#.utf8)
        #expect(APIError.from(status: 409, body: busy).needsRefresh)
        #expect(APIError.from(status: 401, body: Data()) == .unauthorized)
        #expect(APIError.from(status: 402, body: Data()).message.contains("spending limit"))
        let route = Data(#"{"message":"Route GET:/v1/companion/home not found","error":"Not Found","statusCode":404}"#.utf8)
        #expect(APIError.from(status: 404, body: route).isNotFound)
        let refused = Data(#"{"error":{"code":"BAD_REQUEST","message":"The agent is paused, so there is nothing to pause."}}"#.utf8)
        #expect(APIError.from(status: 400, body: refused).message == "The agent is paused, so there is nothing to pause.")
        #expect(APIError.from(URLError(.notConnectedToInternet)) == .offline)
        let reused = Data(#"{"error":{"code":"IDEMPOTENCY_MISMATCH","message":"This idempotency key was already used for a different request."}}"#.utf8)
        #expect(APIError.from(status: 422, body: reused).needsRefresh)
    }

    @Test func instanceAddresses() {
        #expect(InstanceURL.normalize("app.veltic.dev")?.absoluteString == "https://app.veltic.dev")
        #expect(InstanceURL.normalize(" https://app.veltic.dev/ ")?.absoluteString == "https://app.veltic.dev")
        #expect(InstanceURL.normalize("192.168.1.20:8787")?.absoluteString == "http://192.168.1.20:8787")
        #expect(InstanceURL.normalize("ftp://example.com") == nil)
        #expect(InstanceURL.normalize("") == nil)
        #expect(InstanceURL.label(URL(string: "http://192.168.1.20:8787")!) == "192.168.1.20:8787")
    }
}
