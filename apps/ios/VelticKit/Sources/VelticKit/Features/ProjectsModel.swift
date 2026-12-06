import Foundation
import Observation

/// Projects: each shared board with a line of facts.
@MainActor
@Observable
public final class ProjectsModel {
    public struct Row: Identifiable, Sendable {
        public var project: Project
        public var needsYou: Int
        public var working: Int
        public var openTasks: Int?
        public var id: String { project.id }

        public var facts: String {
            [
                needsYou > 0 ? "\(needsYou) need\(needsYou == 1 ? "s" : "") you" : nil,
                working > 0 ? "\(working) working" : nil,
                openTasks.map { Format.count($0, "open task") },
            ].compactMap { $0 }.joined(separator: " · ")
        }
    }

    public private(set) var rows: [Row]?
    public private(set) var error: APIError?
    @ObservationIgnored private let session: Session
    @ObservationIgnored private let coalescer = Coalescer()

    public init(session: Session) {
        self.session = session
    }

    public var isLoading: Bool { rows == nil && error == nil }

    public func refresh() async {
        await coalescer.run { [weak self] in await self?.fetch() }
    }

    private func fetch() async {
        do {
            async let projects = session.api.projects()
            async let workspaces = session.api.workspaces(projectId: nil)
            async let overview = session.api.overview()
            let (p, w) = try await (projects, workspaces)
            let counts = (try? await overview) ?? []
            rows = p.map { project in
                let mine = w.filter { $0.projectId == project.id }
                return Row(
                    project: project, needsYou: mine.filter(\.needsAttention).count,
                    working: mine.filter { $0.status.isWorking && !$0.needsAttention }.count,
                    openTasks: counts.first(where: { $0.projectId == project.id })?.openTasks)
            }
            error = nil
            session.succeeded()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled, rows == nil { self.error = apiError }
        }
    }
}

/// A project's shared board: column chips, task rows and the task sheet's actions.
@MainActor
@Observable
public final class BoardModel {
    public let projectId: String
    public private(set) var tasks: [BoardTask]?
    public private(set) var agents: [TaskAgent] = []
    public private(set) var error: APIError?
    public var column: TaskStatus = .doing
    public private(set) var moving: String?
    /// The conflict message for a task whose move was refused, by task id.
    public private(set) var conflict: [String: String] = [:]
    public let feed: LiveFeed
    @ObservationIgnored private let session: Session
    @ObservationIgnored private let coalescer = Coalescer()
    @ObservationIgnored private var chosenColumn = false
    @ObservationIgnored private var intents: [String: PendingIntent] = [:]

    public init(session: Session, projectId: String) {
        self.session = session
        self.projectId = projectId
        feed = LiveFeed(api: session.api, scope: .project(projectId))
    }

    public var project: Project? { session.project(projectId) }
    public var isLoading: Bool { tasks == nil && error == nil }

    public func count(_ status: TaskStatus) -> Int { (tasks ?? []).filter { $0.status == status }.count }
    public var visible: [BoardTask] { (tasks ?? []).filter { $0.status == column } }
    public func task(_ id: String) -> BoardTask? { tasks?.first(where: { $0.id == id }) }
    public func agent(for task: BoardTask) -> TaskAgent? { agents.first(where: { $0.taskId == task.id }) }
    public var myUserId: String? { session.me?.userId }

    public func choose(_ column: TaskStatus) {
        self.column = column
        chosenColumn = true
    }

    public func refresh() async {
        await coalescer.run { [weak self] in await self?.fetch() }
    }

    private func fetch() async {
        do {
            async let tasks = session.api.tasks(projectId: projectId)
            async let agents = session.api.taskAgents(projectId: projectId)
            self.tasks = try await tasks
            self.agents = (try? await agents) ?? self.agents
            if !chosenColumn {
                column = count(.doing) > 0 ? .doing : count(.todo) > 0 ? .todo : count(.review) > 0 ? .review : .doing
            }
            error = nil
            session.succeeded()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled, tasks == nil { self.error = apiError }
        }
    }

    public func follow() async {
        await feed.run { [weak self] signal in
            guard let self else { return }
            if signal == .unauthorized { self.session.handle(APIError.unauthorized, quietly: true) } else { Task { await self.refresh() } }
        }
    }

    /// Moves a task, checking nobody moved it first. Offers Undo, which is itself a guarded move.
    @discardableResult
    public func move(_ task: BoardTask, to status: TaskStatus, undo: Bool = false) async -> Bool {
        guard moving == nil, task.status != status else { return false }
        moving = task.id
        defer { moving = nil }
        conflict[task.id] = nil
        var intent = intents[task.id] ?? PendingIntent()
        let key = intent.key(for: "\(status.rawValue):\(task.revision)")
        intents[task.id] = intent
        do {
            let updated = try await session.api.moveTask(taskId: task.id, to: status, revision: task.revision, key: key)
            intents[task.id] = nil
            if let index = tasks?.firstIndex(where: { $0.id == task.id }) { tasks?[index] = updated }
            session.succeeded()
            if undo {
                session.show("Moved \(task.key) back to \(status.label).", tone: .success)
            } else {
                let from = task.status
                session.show("Moved \(task.key) to \(status.label).", tone: .success, actionLabel: "Undo") { [weak self] in
                    guard let self, let current = self.task(task.id) else { return }
                    Task { await self.move(current, to: from, undo: true) }
                }
            }
            return true
        } catch {
            let apiError = session.handle(error, quietly: true)
            intents[task.id] = nil
            if apiError.needsRefresh {
                await refresh()
                let now = self.task(task.id)
                conflict[task.id] =
                    now.map { "Someone moved this task first. It's in \($0.status.label) now. Nothing was changed." }
                    ?? "This task was removed or isn't shared with you anymore."
            } else if apiError != .cancelled, apiError != .unauthorized {
                session.show(apiError.message, tone: .error)
            }
            return false
        }
    }
}
