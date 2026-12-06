import Foundation
import Observation

/// One agent: its Progress conversation with the composer, its Changes and its Preview.
@MainActor
@Observable
public final class AgentDetailModel {
    public enum Tab: String, CaseIterable, Identifiable, Sendable {
        case progress = "Progress", changes = "Changes", preview = "Preview"
        public var id: String { rawValue }
    }

    public struct FileDiff: Identifiable, Sendable {
        public var change: WorkspaceChanges.Change
        public var lines: [DiffLine]?
        public var id: String { change.id }
        public var added: Int { lines.map { UnifiedDiff.stats($0).added } ?? 0 }
        public var removed: Int { lines.map { UnifiedDiff.stats($0).removed } ?? 0 }
    }

    public let workspaceId: String
    public var tab: Tab = .progress
    public private(set) var workspace: Workspace?
    public private(set) var events: [AgentEvent] = []
    public private(set) var timeline: [TimelineEntry] = []
    public private(set) var error: APIError?
    public private(set) var diffs: [FileDiff]?
    public private(set) var changesError: APIError?
    public private(set) var preview: LivePreview?
    public private(set) var previewError: APIError?
    public private(set) var loadingPreview = false
    public var draft = ""
    public private(set) var sending = false
    public private(set) var busyAction: LifecycleAction?
    public private(set) var answering: Int?
    /// A question that changed while you were answering it, by seq.
    public private(set) var supersededQuestion: Int?
    public let feed: LiveFeed
    @ObservationIgnored private let session: Session
    @ObservationIgnored private let coalescer = Coalescer()
    @ObservationIgnored private var sendIntent = PendingIntent()
    @ObservationIgnored private var actionIntent = PendingIntent()

    public init(session: Session, workspaceId: String, initial: Workspace? = nil) {
        self.session = session
        self.workspaceId = workspaceId
        workspace = initial
        feed = LiveFeed(api: session.api, scope: .workspace(workspaceId))
    }

    public var isLoading: Bool { workspace == nil && error == nil }
    public var projectName: String { session.projectName(workspace?.projectId) }
    public var openQuestion: AgentEvent? { Timeline.openQuestion(events: events, workspace: workspace) }
    public var actions: [LifecycleAction] { workspace.map(LifecycleAction.allowed(for:)) ?? [] }
    public var agentURL: URL { session.agentURL(workspaceId) }

    public var composerPlaceholder: String {
        guard let workspace else { return "Message your agent" }
        if let question = openQuestion, !question.requiresSecureInput { return "Answer \(workspace.name)" }
        return "Message \(workspace.name)"
    }

    /// What sending will do right now, under the composer.
    public var composerHint: String {
        guard let workspace else { return "" }
        switch workspace.status {
        case .stopped: return "Sending starts the workspace again."
        case .starting: return "The workspace is starting. Your message waits for it."
        case .paused: return "Paused. Your message waits until you resume."
        default:
            if let question = openQuestion, question.requiresSecureInput {
                return "Add the requested keys on the web. Never paste keys into a message."
            }
            return "Only to \(workspace.name)."
        }
    }

    public var canSend: Bool {
        !sending && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && workspace != nil
    }

    // MARK: Loading

    public func refresh() async {
        await coalescer.run { [weak self] in await self?.fetch() }
    }

    private func fetch() async {
        do {
            async let workspace = session.api.workspace(id: workspaceId)
            // New events, plus recent ones that can still change (a running tool).
            let changing = events.suffix(200).first(where: \.canChange)?.seq ?? Int.max
            let after = events.isEmpty ? 0 : max(0, min(events.last?.seq ?? 0, changing - 1))
            async let page = session.api.allEvents(workspaceId: workspaceId, after: after)
            let (w, newEvents) = try await (workspace, page)
            self.workspace = w
            merge(newEvents)
            error = nil
            session.succeeded()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled, workspace == nil || apiError.isNotFound { self.error = apiError }
        }
    }

    func merge(_ newEvents: [AgentEvent]) {
        var bySeq = Dictionary(uniqueKeysWithValues: events.map { ($0.seq, $0) })
        for event in newEvents { bySeq[event.seq] = event }
        events = bySeq.values.sorted { $0.seq < $1.seq }
        timeline = Timeline.build(events: events, workspace: workspace)
    }

    /// Follows this workspace's private stream while the screen is visible.
    public func follow() async {
        await feed.run { [weak self] signal in
            guard let self else { return }
            switch signal {
            case .unauthorized: self.session.handle(APIError.unauthorized, quietly: true)
            default: Task { await self.refresh() }
            }
        }
    }

    public func loadChanges() async {
        do {
            let changes = try await session.api.changes(workspaceId: workspaceId)
            diffs = changes.changes.map { change in
                FileDiff(change: change, lines: change.isBinary ? nil : UnifiedDiff.lines(base: change.base, content: change.content))
            }
            changesError = nil
            session.succeeded()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled { changesError = apiError }
        }
    }

    /// Asks for a short-lived preview link (bound to this session on the server).
    public func loadPreview() async -> URL? {
        loadingPreview = true
        defer { loadingPreview = false }
        do {
            let preview = try await session.api.livePreview(workspaceId: workspaceId)
            self.preview = preview
            previewError = nil
            session.succeeded()
            return preview.url.flatMap(URL.init(string:))
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled { previewError = apiError }
            return nil
        }
    }

    // MARK: Actions

    /// Sends the composer text. Works when the workspace is stopped: the server wakes it.
    public func send() async {
        let message = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let workspace, !message.isEmpty, !sending else { return }
        sending = true
        defer { sending = false }
        let key = sendIntent.key(for: "\(workspaceId):\(message)")
        do {
            let updated = try await session.api.send(workspaceId: workspaceId, message: message, timing: "now", revision: workspace.revision, key: key)
            sendIntent.succeeded()
            if draft.trimmingCharacters(in: .whitespacesAndNewlines) == message { draft = "" }
            self.workspace = updated
            session.succeeded()
            await refresh()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError.needsRefresh {
                sendIntent.succeeded()
                await refresh()
                session.show("\(workspace.name) changed while you were writing. Your message is still here; check the latest and send it again.", tone: .warning)
            } else if apiError != .cancelled, apiError != .unauthorized {
                session.show(apiError.isOffline ? "You're offline. Your message wasn't sent; it's still in the box." : apiError.message, tone: .error)
            }
        }
    }

    /// A quick answer to the open question, guarded by its seq and the workspace revision.
    public func answer(_ question: AgentEvent, with option: String) async {
        guard let workspace, answering == nil, !question.requiresSecureInput else { return }
        answering = question.seq
        defer { answering = nil }
        do {
            let updated = try await session.api.answer(
                workspaceId: workspaceId, seq: question.seq, answer: option, revision: workspace.revision,
                key: IdempotencyKey.derived(workspaceId, String(question.seq), option))
            self.workspace = updated
            supersededQuestion = nil
            session.succeeded()
            session.show("Answer sent. \(workspace.name) is continuing.", tone: .success)
            await refresh()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError.needsRefresh {
                supersededQuestion = question.seq
                await refresh()
                session.show("This question changed or was already answered. The latest is shown now.", tone: .warning)
            } else if apiError != .cancelled, apiError != .unauthorized {
                session.show(apiError.isOffline ? "You're offline. Your answer wasn't sent." : apiError.message, tone: .error)
            }
        }
    }

    public func perform(_ action: LifecycleAction) async {
        guard let workspace, busyAction == nil else { return }
        busyAction = action
        defer { busyAction = nil }
        let key = actionIntent.key(for: "\(action.rawValue):\(workspace.revision)")
        do {
            let updated = try await session.api.perform(action, on: workspace, key: key)
            actionIntent.succeeded()
            self.workspace = updated
            session.succeeded()
            session.show(action.done, tone: .success)
            await refresh()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError.needsRefresh {
                actionIntent.succeeded()
                await refresh()
                session.show("\(workspace.name) changed since you opened it. Nothing was changed; the latest is shown now.", tone: .warning)
            } else if apiError != .cancelled, apiError != .unauthorized {
                session.show(apiError.message, tone: .error)
            }
        }
    }
}
