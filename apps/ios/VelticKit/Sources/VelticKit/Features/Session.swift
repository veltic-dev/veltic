import Foundation
import Observation

/// A short message over the current screen. Success and info fade on their own.
public struct Notice: Identifiable, Equatable, Sendable {
    public enum Tone: Sendable { case info, success, warning, error }
    public let id = UUID()
    public var message: String
    public var tone: Tone
    public var actionLabel: String?
    public var action: (@MainActor @Sendable () -> Void)?

    public init(_ message: String, tone: Tone = .info, actionLabel: String? = nil, action: (@MainActor @Sendable () -> Void)? = nil) {
        self.message = message
        self.tone = tone
        self.actionLabel = actionLabel
        self.action = action
    }

    public static func == (a: Notice, b: Notice) -> Bool { a.id == b.id }
}

/// Everything a signed-in screen needs: the API, who you are, your projects, the account
/// stream that keeps screens fresh, and one place that turns errors into plain words.
@MainActor
@Observable
public final class Session {
    public let api: any VelticAPI
    public let instance: URL
    public let webOrigin: URL
    public let isMock: Bool
    public private(set) var me: Me?
    public private(set) var projects: [Project] = []
    public private(set) var loadError: APIError?
    public var notice: Notice?
    public private(set) var isOffline = false
    /// Bumped (debounced) whenever the account stream or the foreground poll says something
    /// changed; screens refresh with `.task(id: session.refreshGeneration)`.
    public private(set) var refreshGeneration = 0
    public let feed: LiveFeed
    @ObservationIgnored private var pendingRefresh: Task<Void, Never>?
    @ObservationIgnored private let onSessionEnded: @MainActor () -> Void

    public init(api: any VelticAPI, instance: URL, webOrigin: URL? = nil, isMock: Bool = false, onSessionEnded: @escaping @MainActor () -> Void) {
        self.api = api
        self.instance = instance
        self.webOrigin = webOrigin ?? instance
        self.isMock = isMock
        self.onSessionEnded = onSessionEnded
        feed = LiveFeed(api: api, scope: .account)
    }

    public func load() async {
        do {
            async let me = api.me()
            async let projects = api.projects()
            self.me = try await me
            self.projects = try await projects
            loadError = nil
            succeeded()
        } catch {
            loadError = handle(error, quietly: true)
        }
    }

    public func project(_ id: String?) -> Project? {
        guard let id else { return nil }
        return projects.first(where: { $0.id == id })
    }

    public func projectName(_ id: String?) -> String {
        project(id)?.name ?? me?.projects?.first(where: { $0.id == id })?.name ?? ""
    }

    /// Follows the account stream while the app is in the foreground.
    public func follow() async {
        await feed.run { [weak self] signal in self?.receive(signal) }
    }

    func receive(_ signal: LiveSignal) {
        switch signal {
        case .unauthorized:
            onSessionEnded()
        case .revoked:
            Task { await load() }
        case .ready, .changed, .resync, .poll:
            scheduleRefresh()
        }
    }

    /// Coalesces bursts of changes into one refresh.
    public func scheduleRefresh(after delay: Duration = .milliseconds(350)) {
        guard pendingRefresh == nil else { return }
        pendingRefresh = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard let self else { return }
            self.pendingRefresh = nil
            self.refreshGeneration += 1
        }
    }

    /// Maps any error to an APIError. Signs out on 401, marks offline, and shows a notice
    /// unless `quietly` (when the screen shows the error itself).
    @discardableResult
    public func handle(_ error: any Error, quietly: Bool = false) -> APIError {
        let apiError = APIError.from(error)
        switch apiError {
        case .cancelled:
            return apiError
        case .unauthorized:
            onSessionEnded()
            return apiError
        case .offline:
            isOffline = true
        default:
            break
        }
        if !quietly { notice = Notice(apiError.message, tone: apiError.isOffline ? .warning : .error) }
        return apiError
    }

    /// Any successful call clears the offline banner.
    public func succeeded() {
        if isOffline { isOffline = false }
    }

    public func show(_ message: String, tone: Notice.Tone = .info, actionLabel: String? = nil, action: (@MainActor @Sendable () -> Void)? = nil) {
        notice = Notice(message, tone: tone, actionLabel: actionLabel, action: action)
    }

    // MARK: Links to the web app

    public func webURL(_ path: String, query: [URLQueryItem] = []) -> URL {
        var components = URLComponents(url: webOrigin, resolvingAgainstBaseURL: false) ?? URLComponents()
        components.path = path
        components.queryItems = query.isEmpty ? nil : query
        return components.url ?? webOrigin
    }

    public func agentURL(_ workspaceId: String) -> URL { webURL("/agents/\(workspaceId)") }

    public func taskURL(projectId: String, taskId: String?) -> URL {
        webURL("/projects/\(projectId)", query: taskId.map { [URLQueryItem(name: "task", value: $0)] } ?? [])
    }
}
