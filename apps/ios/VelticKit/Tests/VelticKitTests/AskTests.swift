import Foundation
import Testing
@testable import VelticKit

@Suite("Ask Veltic stream")
struct AskTests {
    @Test func agUIEvents() {
        #expect(AskEvent.parse(#"{"type":"RUN_STARTED","threadId":"t","runId":"r"}"#) == nil)
        #expect(AskEvent.parse(#"{"type":"TEXT_MESSAGE_CONTENT","messageId":"m","delta":"Two decisions"}"#) == .text("Two decisions"))
        #expect(AskEvent.parse(#"{"type":"RUN_FINISHED","threadId":"t","runId":"r"}"#) == .finished)
        #expect(AskEvent.parse(#"{"type":"RUN_ERROR","message":"Ask could not finish the answer."}"#) == .failed("Ask could not finish the answer."))
        #expect(AskEvent.parse("[DONE]") == nil)
        #expect(AskEvent.parse("not json") == nil)
    }

    @Test func replyWithRefsFollowupsAndPlan() throws {
        let frame = #"""
        {"type":"CUSTOM","name":"ask.reply","value":{"text":"**Two** wait: [agent:a1] and [task:LUM-19] then [agent:gone].","refs":{"[agent:a1]":{"kind":"agent","id":"8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c01","label":"CSV validation","status":"waiting","projectId":"p","key":null},"[task:LUM-19]":{"kind":"task","id":"t","label":"Remember filters","status":"review","projectId":"p","key":"LUM-19"}},"followups":[{"label":"What else?","q":"What else needs me?"}],"plan":{"kind":"answer","id":"plan-1","workspaceId":"w","agentName":"CSV validation","seq":8,"question":"Ignore or reject?","options":["Ignore","Reject"],"answer":"Reject"},"handoff":null,"navigate":null,"live":true,"ms":1400}}
        """#
        guard case .reply(let reply) = AskEvent.parse(frame) else {
            Issue.record("expected a reply")
            return
        }
        #expect(reply.live)
        #expect(reply.followups == [AskFollowup(label: "What else?", q: "What else needs me?")])
        #expect(reply.plan == .answer(id: "plan-1", workspaceId: "w", agentName: "CSV validation", seq: 8, question: "Ignore or reject?", answer: "Reject"))
        #expect(reply.plan?.action == "Send answer")
        #expect(reply.pieces.count == 8)
        #expect(reply.pieces.first == .bold("Two"))
        #expect(reply.pieces[2] == .ref(reply.refs["[agent:a1]"]!))
        #expect(reply.pieces[5] == .text(" then "))
        #expect(reply.pieces[6] == .text("gone"))
        #expect(reply.pieces.last == .text("."))
    }

    @Test func plansDecodeEveryKind() throws {
        func plan(_ json: String) throws -> AskPlan { try JSONDecoder().decode(AskPlan.self, from: Data(json.utf8)) }
        let start = try plan(#"{"kind":"start","id":"s","projectId":"p","taskId":null,"name":"CSV export","prompt":"Add it","source":"veltic","model":"GPT-6 Astra","target":"managed","limit":10,"repoIds":["r1"]}"#)
        #expect(start == .start(id: "s", input: StartAgentInput(projectId: "p", taskId: nil, name: "CSV export", prompt: "Add it", source: "veltic", model: "GPT-6 Astra", repoIds: ["r1"], limit: 10)))
        #expect(try plan(#"{"kind":"instruct","id":"i","workspaceId":"w","agentName":"A","text":"Add tests","deliver":"queue"}"#).action == "Queue instruction")
        #expect(try plan(#"{"kind":"pause","id":"p","workspaceId":"w","agentName":"A","revision":4}"#) == .pause(id: "p", workspaceId: "w", agentName: "A", revision: 4))
        #expect(try plan(#"{"kind":"move","id":"m","taskId":"t","projectId":"p","from":"todo","to":"doing","revision":2}"#).rows.map(\.1) == ["To do", "In progress"])
        #expect(throws: DecodingError.self) { try plan(#"{"kind":"launch","id":"x"}"#) }
    }

    @Test func requestBodyMatchesAskChatInput() throws {
        let request = AskRequest(question: "What needs me?", projectId: nil, history: [(q: "Hi", a: "Hello")], threadId: "thread-1", runId: "run-1")
        let body = try JSONDecoder().decode(JSONValue.self, from: request.body())
        #expect(body["threadId"] == "thread-1")
        #expect(body["runId"] == "run-1")
        #expect(body["messages"] == [["role": "user", "content": "What needs me?"]])
        #expect(body["forwardedProps"]?["projectId"] == .null)
        #expect(body["forwardedProps"]?["history"] == [["q": "Hi", "a": "Hello"]])
    }

    @MainActor
    @Test func mockAskStreamsThenApprovesOnce() async throws {
        let api = MockAPI(latency: .zero)
        let session = Session(api: api, instance: InstanceURL.hosted, isMock: true) {}
        let ask = AskModel(session: session)
        ask.ask("What needs me?")
        for _ in 0..<100 where ask.busy { try await Task.sleep(for: .milliseconds(50)) }
        let turn = try #require(ask.turns.first)
        #expect(turn.status == .done)
        #expect(turn.text.contains("[agent:csv]"))
        await ask.approve(turn)
        #expect(ask.turns.first?.plan == .done("Answered: Ignore unknown columns"))
        await ask.approve(try #require(ask.turns.first))
        #expect(ask.turns.first?.plan == .done("Answered: Ignore unknown columns"))
    }
}
