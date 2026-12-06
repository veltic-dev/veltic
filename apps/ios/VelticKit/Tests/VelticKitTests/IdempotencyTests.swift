import Foundation
import Testing
@testable import VelticKit

/// Captures requests HTTPVelticAPI sends and answers with a canned response.
final class CaptureProtocol: URLProtocol, @unchecked Sendable {
    struct Reply: Sendable {
        var status: Int
        var body: String
    }

    nonisolated(unsafe) static var requests: [URLRequest] = []
    nonisolated(unsafe) static var reply = Reply(status: 200, body: "{}")
    static let lock = NSLock()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var captured = request
        if captured.httpBody == nil, let stream = request.httpBodyStream {
            stream.open()
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
            stream.close()
            captured.httpBody = data
        }
        let reply = Self.lock.withLock {
            Self.requests.append(captured)
            return Self.reply
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    static func api(token: String = "session-token") -> HTTPVelticAPI {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CaptureProtocol.self]
        let client = HTTPClient(baseURL: URL(string: "https://app.veltic.dev")!, session: URLSession(configuration: configuration), token: { token })
        return HTTPVelticAPI(client: client)
    }

    static func reset(_ reply: Reply) {
        lock.withLock {
            requests = []
            self.reply = reply
        }
    }
}

let workspaceJSON = #"{"id":"w1","projectId":"p1","taskId":null,"slug":"w","name":"CSV validation","status":"running","model":"GPT-6 Astra","body":{},"revision":7,"updatedAt":"2026-10-25T14:00:00.000Z"}"#

@Suite("Idempotency keys and revision headers", .serialized)
struct IdempotencyTests {
    @Test func mutationHeaders() throws {
        let request = APIRequest.mutation("/v1/workspaces/w1/pause", key: "key-12345678", ifMatch: 7)
            .urlRequest(baseURL: URL(string: "https://app.veltic.dev")!, token: "tok")
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://app.veltic.dev/v1/workspaces/w1/pause")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok")
        #expect(request.value(forHTTPHeaderField: "Idempotency-Key") == "key-12345678")
        #expect(request.value(forHTTPHeaderField: "If-Match") == "7")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(request.httpBody == Data("{}".utf8))
    }

    @Test func readsCarryNoKey() {
        let request = APIRequest.get("/v1/workspaces", query: [URLQueryItem(name: "projectId", value: "p1")])
            .urlRequest(baseURL: URL(string: "http://192.168.1.20:8787")!, token: nil)
        #expect(request.httpMethod == "GET")
        #expect(request.url?.absoluteString == "http://192.168.1.20:8787/v1/workspaces?projectId=p1")
        #expect(request.value(forHTTPHeaderField: "Idempotency-Key") == nil)
        #expect(request.value(forHTTPHeaderField: "If-Match") == nil)
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(request.httpBody == nil)
    }

    @Test func derivedKeysAreStablePerDecision() {
        let a = IdempotencyKey.derived("w1", "8", "Reject the import")
        let again = IdempotencyKey.derived("w1", "8", "Reject the import")
        let other = IdempotencyKey.derived("w1", "8", "Ignore unknown columns")
        let laterQuestion = IdempotencyKey.derived("w1", "9", "Reject the import")
        #expect(a == again)
        #expect(a != other)
        #expect(a != laterQuestion)
        #expect((8...128).contains(a.count))
        #expect(IdempotencyKey.fresh() != IdempotencyKey.fresh())
        #expect((8...128).contains(IdempotencyKey.fresh().count))
    }

    @Test func pendingIntentReusesItsKeyUntilItSucceeds() {
        var intent = PendingIntent()
        let first = intent.key(for: "pause:7")
        #expect(intent.key(for: "pause:7") == first)
        let changed = intent.key(for: "resume:7")
        #expect(changed != first)
        intent.succeeded()
        #expect(intent.key(for: "resume:7") != changed)
    }

    @Test func answerSendsSeqKeyRevisionAndBody() async throws {
        CaptureProtocol.reset(.init(status: 200, body: workspaceJSON))
        let api = CaptureProtocol.api()
        let key = IdempotencyKey.derived("w1", "8", "Reject the import")
        let workspace = try await api.answer(workspaceId: "w1", seq: 8, answer: "Reject the import", revision: 6, key: key)
        #expect(workspace.revision == 7)
        let request = try #require(CaptureProtocol.requests.first)
        #expect(request.url?.path == "/v1/workspaces/w1/questions/8/answer")
        #expect(request.value(forHTTPHeaderField: "Idempotency-Key") == key)
        #expect(request.value(forHTTPHeaderField: "If-Match") == "6")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer session-token")
        let body = try JSONDecoder().decode(JSONValue.self, from: request.httpBody ?? Data())
        #expect(body == ["answer": "Reject the import"])
    }

    @Test func moveTaskAndStartAgent() async throws {
        CaptureProtocol.reset(.init(status: 200, body: #"{"id":"t1","projectId":"p1","key":"LUM-1","title":"A","description":"","status":"review","priority":"normal","assigneeUserId":null,"repos":[],"blockedBy":[],"extras":{},"revision":4,"updatedAt":"2026-10-25T14:00:00.000Z"}"#))
        let api = CaptureProtocol.api()
        let moved = try await api.moveTask(taskId: "t1", to: .review, revision: 3, key: "move-key-1")
        #expect(moved.status == .review)
        let move = try #require(CaptureProtocol.requests.first)
        #expect(move.url?.path == "/v1/tasks/t1/move")
        #expect(move.value(forHTTPHeaderField: "If-Match") == "3")
        #expect(try JSONDecoder().decode(JSONValue.self, from: move.httpBody ?? Data()) == ["to": "review"])

        CaptureProtocol.reset(.init(status: 200, body: workspaceJSON))
        let input = StartAgentInput(
            projectId: "p1", taskId: nil, name: "CSV export", prompt: "Add a CSV export.", source: "veltic", model: "GPT-6 Astra",
            repoIds: ["r1"], limit: 10)
        _ = try await api.startAgent(input, key: "start-key-1")
        let start = try #require(CaptureProtocol.requests.first)
        #expect(start.url?.path == "/v1/projects/p1/workspaces")
        #expect(start.value(forHTTPHeaderField: "Idempotency-Key") == "start-key-1")
        #expect(start.value(forHTTPHeaderField: "If-Match") == nil)
        let body = try JSONDecoder().decode(JSONValue.self, from: start.httpBody ?? Data())
        #expect(body["projectId"] == nil)
        #expect(body["repoIds"] == ["r1"])
        #expect(body["limit"] == 10)
        #expect(body["target"] == "managed")
    }

    @Test func staleAnswerIsAConflictNotASuccess() async {
        CaptureProtocol.reset(.init(status: 412, body: #"{"error":{"code":"STALE_REVISION","message":"This question was already answered or replaced. It now shows the latest."}}"#))
        let api = CaptureProtocol.api()
        await #expect(throws: APIError.stale("This question was already answered or replaced. It now shows the latest.")) {
            try await api.answer(workspaceId: "w1", seq: 8, answer: "Reject the import", revision: 6, key: "k-12345678")
        }
    }

    @Test func mockRefusesASecondAnswer() async throws {
        let api = MockAPI(latency: .zero)
        let home = try await api.home()
        let question = try #require(home.needsYou.first(where: { $0.kind == .question }))
        let agent = try #require(question.agent)
        let seq = try #require(question.seq)
        _ = try await api.answer(workspaceId: agent.id, seq: seq, answer: "Reject the import", revision: question.workspaceRevision, key: "k-1")
        await #expect(throws: APIError.self) {
            try await api.answer(workspaceId: agent.id, seq: seq, answer: "Ignore unknown columns", revision: nil, key: "k-2")
        }
        let after = try await api.home()
        #expect(!after.needsYou.contains(where: { $0.kind == .question && $0.agent?.id == agent.id }))
    }

    @Test func mockMoveChecksTheRevision() async throws {
        let api = MockAPI(latency: .zero)
        let task = try #require(try await api.tasks(projectId: MockData.ID.lumen).first)
        _ = try await api.moveTask(taskId: task.id, to: .review, revision: task.revision, key: "k-1")
        await #expect(throws: APIError.stale("Someone moved this task first. The board shows where it is now.")) {
            try await api.moveTask(taskId: task.id, to: .done, revision: task.revision, key: "k-2")
        }
    }
}
