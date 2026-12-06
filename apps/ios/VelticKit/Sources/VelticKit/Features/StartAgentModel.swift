import Foundation
import Observation

/// Start an agent: a project, an optional task, a prompt, the default model and a limit,
/// through the same operation the web uses (POST /v1/projects/:id/workspaces).
@MainActor
@Observable
public final class StartAgentModel {
    public private(set) var projectId: String?
    public private(set) var taskId: String?
    public var prompt = ""
    public var limit: Double = 10
    public private(set) var defaults: AgentDefaults?
    public private(set) var tasks: [BoardTask] = []
    public private(set) var repos: [Repository]?
    public private(set) var loading = false
    public private(set) var starting = false
    public private(set) var problem: String?
    public static let limits: [Double] = [5, 10, 20, 50]
    public static let promptLimit = 5000
    @ObservationIgnored private let session: Session
    @ObservationIgnored private var intent = PendingIntent()
    @ObservationIgnored private var limitTouched = false

    public init(session: Session, projectId: String? = nil, taskId: String? = nil, prompt: String = "") {
        self.session = session
        self.prompt = prompt
        self.projectId = projectId ?? session.projects.first?.id
        self.taskId = taskId
    }

    public var projects: [Project] { session.projects }
    public var project: Project? { session.project(projectId) }
    public var task: BoardTask? { tasks.first(where: { $0.id == taskId }) }

    public func setLimit(_ value: Double) {
        limit = value
        limitTouched = true
    }

    /// Veltic AI with your saved default, else the project's or organization's default model.
    public var model: String {
        if let saved = session.me?.aiDefault, saved.source == "veltic" { return saved.model }
        return (defaults ?? AgentDefaults()).applying(project?.agentDefaults ?? .init()).model
    }

    public var modelNote: String {
        if session.me?.runtime?.mode == "live", let served = session.me?.runtime?.model {
            return "Veltic AI · served by \(served) · billed to your organization"
        }
        return "Veltic AI · billed to your organization"
    }

    public var name: String { StartAgentInput.suggestedName(prompt: prompt, taskTitle: task?.title) }

    public var canStart: Bool {
        !starting && project != nil && !(repos ?? []).isEmpty
            && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && prompt.count <= Self.promptLimit
    }

    public func load() async {
        if defaults == nil {
            defaults = (try? await session.api.agentDefaults()) ?? AgentDefaults()
            if !limitTouched { limit = effectiveLimit }
        }
        await loadProject()
    }

    private var effectiveLimit: Double {
        (defaults ?? AgentDefaults()).applying(project?.agentDefaults ?? .init()).limit
    }

    public func selectProject(_ id: String?) {
        guard id != projectId else { return }
        projectId = id
        repos = nil
        tasks = []
        taskId = nil
        problem = nil
        Task { await loadProject() }
    }

    public func selectTask(_ id: String?) {
        taskId = id
        if let task = tasks.first(where: { $0.id == id }), prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            prompt = task.description.isEmpty ? task.title : task.description
        }
    }

    private func loadProject() async {
        guard let projectId else { return }
        loading = true
        defer { loading = false }
        do {
            async let repos = session.api.repositories(projectId: projectId)
            async let tasks = session.api.tasks(projectId: projectId)
            let (r, t) = try await (repos, tasks)
            guard projectId == self.projectId else { return }
            self.repos = r
            self.tasks = t.filter { $0.status != .done }
            if !limitTouched, defaults != nil { limit = effectiveLimit }
            problem = r.isEmpty ? "\(project?.name ?? "This project") has no repository yet. Add one on the web first." : nil
            if let taskId, prompt.isEmpty, let task = self.tasks.first(where: { $0.id == taskId }) {
                prompt = task.description.isEmpty ? task.title : task.description
            }
            session.succeeded()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled { problem = apiError.message }
        }
    }

    /// Starts the agent. The same details retry with the same key, so a lost response can't
    /// start two agents.
    public func start() async -> Workspace? {
        guard canStart, let project, let repos else { return nil }
        starting = true
        defer { starting = false }
        let taskRepos = task.map { task in repos.filter { task.repos.contains($0.slug) } } ?? []
        let input = StartAgentInput(
            projectId: project.id, taskId: task?.id, name: name, prompt: prompt.trimmingCharacters(in: .whitespacesAndNewlines),
            source: "veltic", model: model, repoIds: (taskRepos.isEmpty ? repos : taskRepos).map(\.id),
            workMode: defaults?.mode ?? "build", limit: limit)
        let signature = (try? String(decoding: input.body(), as: UTF8.self)) ?? UUID().uuidString
        let key = intent.key(for: project.id + signature)
        do {
            let workspace = try await session.api.startAgent(input, key: key)
            intent.succeeded()
            session.succeeded()
            session.show("\(workspace.name) is starting in \(project.name).", tone: .success)
            session.scheduleRefresh()
            return workspace
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled, apiError != .unauthorized {
                problem = apiError.isOffline ? "You're offline. The agent wasn't started." : apiError.message
            }
            return nil
        }
    }
}
