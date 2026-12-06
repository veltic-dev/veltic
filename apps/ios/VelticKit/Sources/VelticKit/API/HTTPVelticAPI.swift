import Foundation

/// The companion's /v1 client: a small hand-written Codable layer over the operations listed
/// in apps/api/COMPANION_API.md (see apps/ios/README.md for why it isn't generated).
public final class HTTPVelticAPI: VelticAPI {
    public let client: HTTPClient

    public init(client: HTTPClient) {
        self.client = client
    }

    public convenience init(instance: URL, token: @escaping @Sendable () -> String?) {
        let configuration = URLSessionConfiguration.default
        configuration.waitsForConnectivity = false
        configuration.timeoutIntervalForRequest = 30
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.init(client: HTTPClient(baseURL: instance, session: URLSession(configuration: configuration), token: token))
    }

    private func path(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? id
    }

    // MARK: Reads

    public func me() async throws -> Me { try await client.send(.get("/v1/me")) }
    public func projects() async throws -> [Project] { try await client.send(.get("/v1/projects")) }
    public func home() async throws -> CompanionHome { try await client.send(.get("/v1/companion/home")) }

    public func workspaces(projectId: String?) async throws -> [Workspace] {
        try await client.send(.get("/v1/workspaces", query: projectId.map { [URLQueryItem(name: "projectId", value: $0)] } ?? []))
    }

    public func workspace(id: String) async throws -> Workspace {
        try await client.send(.get("/v1/workspaces/\(path(id))"))
    }

    public func events(workspaceId: String, after: Int) async throws -> [AgentEvent] {
        try await client.send(.get("/v1/workspaces/\(path(workspaceId))/events", query: [URLQueryItem(name: "after", value: String(after))]))
    }

    public func changes(workspaceId: String) async throws -> WorkspaceChanges {
        try await client.send(.get("/v1/workspaces/\(path(workspaceId))/changes"))
    }

    public func livePreview(workspaceId: String) async throws -> LivePreview {
        try await client.send(.get("/v1/workspaces/\(path(workspaceId))/live-preview"))
    }

    public func tasks(projectId: String) async throws -> [BoardTask] {
        try await client.send(.get("/v1/projects/\(path(projectId))/tasks"))
    }

    public func taskAgents(projectId: String) async throws -> [TaskAgent] {
        try await client.send(.get("/v1/projects/\(path(projectId))/my-task-agents"))
    }

    public func repositories(projectId: String) async throws -> [Repository] {
        try await client.send(.get("/v1/projects/\(path(projectId))/repositories"))
    }

    public func agentDefaults() async throws -> AgentDefaults {
        let policy: OrgPolicy = try await client.send(.get("/v1/organization/policy"))
        return policy.defaults
    }

    public func overview() async throws -> [ProjectOverview] {
        try await client.send(.get("/v1/overview"))
    }

    // MARK: Mutations

    public func answer(workspaceId: String, seq: Int, answer: String, revision: Int?, key: String) async throws -> Workspace {
        try await client.send(.mutation(
            "/v1/workspaces/\(path(workspaceId))/questions/\(seq)/answer", body: ["answer": .string(answer)], key: key,
            ifMatch: revision))
    }

    public func send(workspaceId: String, message: String, timing: String, revision: Int?, key: String) async throws -> Workspace {
        try await client.send(.mutation(
            "/v1/workspaces/\(path(workspaceId))/messages", body: ["message": .string(message), "timing": .string(timing)],
            key: key, ifMatch: revision))
    }

    public func pause(workspaceId: String, revision: Int, key: String) async throws -> Workspace {
        try await client.send(.mutation("/v1/workspaces/\(path(workspaceId))/pause", key: key, ifMatch: revision))
    }

    public func resume(workspaceId: String, revision: Int, key: String) async throws -> Workspace {
        try await client.send(.mutation("/v1/workspaces/\(path(workspaceId))/resume", key: key, ifMatch: revision))
    }

    public func stop(workspaceId: String, revision: Int, key: String) async throws -> Workspace {
        try await client.send(.mutation("/v1/workspaces/\(path(workspaceId))/stop", key: key, ifMatch: revision))
    }

    public func startWorkspace(workspaceId: String, revision: Int, key: String) async throws -> Workspace {
        try await client.send(.mutation("/v1/workspaces/\(path(workspaceId))/start", key: key, ifMatch: revision))
    }

    public func moveTask(taskId: String, to status: TaskStatus, revision: Int, key: String) async throws -> BoardTask {
        try await client.send(.mutation("/v1/tasks/\(path(taskId))/move", body: ["to": .string(status.rawValue)], key: key, ifMatch: revision))
    }

    public func startAgent(_ input: StartAgentInput, key: String) async throws -> Workspace {
        let request = APIRequest(.post, "/v1/projects/\(path(input.projectId))/workspaces", body: try input.body(), idempotencyKey: key)
        return try await client.send(request)
    }

    // MARK: Ask, realtime and session

    public func ask(_ request: AskRequest) -> AsyncThrowingStream<AskEvent, any Error> {
        let body = (try? request.body()) ?? Data("{}".utf8)
        let events = client.events(APIRequest(.post, "/ask/chat", body: body, accept: "text/event-stream"))
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await event in events where !event.isComment {
                        guard let parsed = AskEvent.parse(event.data) else { continue }
                        continuation.yield(parsed)
                        if case .finished = parsed { break }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func liveEvents(scope: EventScope, lastEventId: String?) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        client.events(APIRequest(.get, "/v1/events", query: scope.query, lastEventId: lastEventId, accept: "text/event-stream"))
    }

    /// Better Auth's sign-out first; if the server refuses a bearer sign-out, revoke this
    /// session through /v1/me/sessions instead.
    public func signOut() async {
        let signOut = APIRequest(.post, "/api/auth/sign-out", body: Data("{}".utf8))
        if (try? await client.data(signOut)) != nil { return }
        guard let sessions: [SignedSession] = try? await client.send(.get("/v1/me/sessions")),
            let current = sessions.first(where: \.current)
        else { return }
        _ = try? await client.data(.mutation(
            "/v1/me/sessions/\(path(current.id))/revoke", key: IdempotencyKey.fresh(), ifMatch: current.revision))
    }
}
