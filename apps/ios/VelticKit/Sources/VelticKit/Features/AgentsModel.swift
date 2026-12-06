import Foundation
import Observation

/// Which lifecycle change you asked for. Pause and Stop keep separate meanings: pausing stops
/// model calls while apps keep running; stopping ends compute and keeps files and app data.
public enum LifecycleAction: String, Sendable, CaseIterable {
    case pause, resume, stop, start

    public var label: String {
        switch self {
        case .pause: "Pause"
        case .resume: "Resume"
        case .stop: "Stop workspace"
        case .start: "Start workspace"
        }
    }

    public var done: String {
        switch self {
        case .pause: "Paused. App processes keep running."
        case .resume: "Resumed within its spending limit."
        case .stop: "Workspace stopped. Files and app data are kept."
        case .start: "Workspace starting from its kept files."
        }
    }

    public static func allowed(for workspace: Workspace) -> [LifecycleAction] {
        var actions: [LifecycleAction] = []
        if workspace.status.canPause { actions.append(.pause) }
        if workspace.status.canResume { actions.append(.resume) }
        if workspace.status.canStartWorkspace { actions.append(.start) }
        if workspace.status.canStop && !workspace.stopPending { actions.append(.stop) }
        return actions
    }
}

extension VelticAPI {
    func perform(_ action: LifecycleAction, on workspace: Workspace, key: String) async throws -> Workspace {
        switch action {
        case .pause: try await pause(workspaceId: workspace.id, revision: workspace.revision, key: key)
        case .resume: try await resume(workspaceId: workspace.id, revision: workspace.revision, key: key)
        case .stop: try await stop(workspaceId: workspace.id, revision: workspace.revision, key: key)
        case .start: try await startWorkspace(workspaceId: workspace.id, revision: workspace.revision, key: key)
        }
    }
}

/// My agents: your private workspaces across projects, grouped by what they need.
@MainActor
@Observable
public final class AgentsModel {
    public struct Group: Identifiable, Sendable {
        public var title: String
        public var agents: [Workspace]
        public var id: String { title }
    }

    public private(set) var workspaces: [Workspace]?
    public private(set) var error: APIError?
    public private(set) var busy: Set<String> = []
    public var projectFilter: String?
    @ObservationIgnored private let session: Session
    @ObservationIgnored private let coalescer = Coalescer()
    @ObservationIgnored private var intents: [String: PendingIntent] = [:]

    public init(session: Session) {
        self.session = session
    }

    public var isLoading: Bool { workspaces == nil && error == nil }
    public var workingCount: Int { (workspaces ?? []).filter { $0.status.isWorking }.count }

    public var groups: [Group] {
        let all = (workspaces ?? []).filter { projectFilter == nil || $0.projectId == projectFilter }
        let needs = all.filter(\.needsAttention)
        let working = all.filter { !$0.needsAttention && $0.status.isWorking }
        let resting = all.filter { !$0.needsAttention && ($0.status == .paused || $0.status == .stopped) }
        let done = all.filter { !$0.needsAttention && ($0.status == .done || $0.status == .unknown) }
        return [
            Group(title: "Needs you", agents: needs),
            Group(title: "Working", agents: working),
            Group(title: "Paused and stopped", agents: resting),
            Group(title: "Done", agents: done),
        ].filter { !$0.agents.isEmpty }
    }

    public func refresh() async {
        await coalescer.run { [weak self] in await self?.fetch() }
    }

    private func fetch() async {
        do {
            workspaces = try await session.api.workspaces(projectId: nil)
            error = nil
            session.succeeded()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled, workspaces == nil { self.error = apiError }
        }
    }

    /// Swipe Pause or Resume. The revision guards it: if the agent moved on, nothing changes
    /// and the list shows the latest.
    public func perform(_ action: LifecycleAction, on workspace: Workspace) async {
        guard !busy.contains(workspace.id) else { return }
        busy.insert(workspace.id)
        defer { busy.remove(workspace.id) }
        var intent = intents[workspace.id] ?? PendingIntent()
        let key = intent.key(for: "\(action.rawValue):\(workspace.revision)")
        intents[workspace.id] = intent
        do {
            let updated = try await session.api.perform(action, on: workspace, key: key)
            intents[workspace.id] = nil
            replace(updated)
            session.succeeded()
            session.show("\(workspace.name): \(action.done)", tone: .success)
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError.needsRefresh {
                session.show("\(workspace.name) changed since the list loaded. It shows the latest now.", tone: .warning)
                await refresh()
            } else if apiError != .cancelled, apiError != .unauthorized {
                session.show(apiError.message, tone: .error)
            }
        }
    }

    func replace(_ workspace: Workspace) {
        guard let index = workspaces?.firstIndex(where: { $0.id == workspace.id }) else { return }
        workspaces?[index] = workspace
    }
}
