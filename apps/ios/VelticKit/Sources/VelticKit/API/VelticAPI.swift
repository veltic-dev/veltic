import Foundation

/// Which change stream to follow: your personal account stream (your agents, reviews for
/// you), one project (its shared board) or one of your workspaces.
public enum EventScope: Sendable, Equatable, Hashable {
    case account
    case project(String)
    case workspace(String)

    var query: [URLQueryItem] {
        switch self {
        case .account: [URLQueryItem(name: "scope", value: "account")]
        case .project(let id): [URLQueryItem(name: "scope", value: "project"), URLQueryItem(name: "projectId", value: id)]
        case .workspace(let id):
            [URLQueryItem(name: "scope", value: "workspace"), URLQueryItem(name: "workspaceId", value: id)]
        }
    }
}

/// Everything the companion reads and changes, as /v1 operations. `HTTPVelticAPI` talks to an
/// instance; `MockAPI` serves deterministic data for previews and screenshots.
public protocol VelticAPI: Sendable {
    func me() async throws -> Me
    func projects() async throws -> [Project]
    func home() async throws -> CompanionHome
    func workspaces(projectId: String?) async throws -> [Workspace]
    func workspace(id: String) async throws -> Workspace
    func events(workspaceId: String, after: Int) async throws -> [AgentEvent]
    func changes(workspaceId: String) async throws -> WorkspaceChanges
    func livePreview(workspaceId: String) async throws -> LivePreview
    func tasks(projectId: String) async throws -> [BoardTask]
    func taskAgents(projectId: String) async throws -> [TaskAgent]
    func repositories(projectId: String) async throws -> [Repository]
    func agentDefaults() async throws -> AgentDefaults
    func overview() async throws -> [ProjectOverview]

    func answer(workspaceId: String, seq: Int, answer: String, revision: Int?, key: String) async throws -> Workspace
    /// `timing` is "now" (steer now) or "next" (wait in the agent's queue).
    func send(workspaceId: String, message: String, timing: String, revision: Int?, key: String) async throws -> Workspace
    func pause(workspaceId: String, revision: Int, key: String) async throws -> Workspace
    func resume(workspaceId: String, revision: Int, key: String) async throws -> Workspace
    func stop(workspaceId: String, revision: Int, key: String) async throws -> Workspace
    func startWorkspace(workspaceId: String, revision: Int, key: String) async throws -> Workspace
    func moveTask(taskId: String, to status: TaskStatus, revision: Int, key: String) async throws -> BoardTask
    func startAgent(_ input: StartAgentInput, key: String) async throws -> Workspace

    /// Ask Veltic: streams the answer to one question (POST /ask/chat).
    func ask(_ request: AskRequest) -> AsyncThrowingStream<AskEvent, any Error>

    /// One connection to `/v1/events`; reconnecting is `LiveFeed`'s job.
    func liveEvents(scope: EventScope, lastEventId: String?) -> AsyncThrowingStream<ServerSentEvent, any Error>

    /// Ends this session on the server. Errors are ignored; the token is deleted regardless.
    func signOut() async
}

extension VelticAPI {
    /// The whole conversation after `after`, following the API's 500-event pages.
    public func allEvents(workspaceId: String, after: Int = 0) async throws -> [AgentEvent] {
        var all: [AgentEvent] = []
        var cursor = after
        while true {
            let page = try await events(workspaceId: workspaceId, after: cursor)
            all.append(contentsOf: page)
            guard page.count >= 500, let last = page.last?.seq, last > cursor else { return all }
            cursor = last
        }
    }
}
