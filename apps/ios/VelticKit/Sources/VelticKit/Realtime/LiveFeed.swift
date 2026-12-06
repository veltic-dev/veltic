import Foundation
import Observation

/// What a followed scope tells the screen.
public enum LiveSignal: Sendable, Equatable {
    /// A fresh subscription is ready: refetch to close the query/subscribe race.
    case ready
    /// Something in the scope changed (its topic, such as "workspaces" or "tasks").
    case changed(topic: String)
    /// The server skipped past retained events: refetch everything.
    case resync
    /// No live stream right now: the 20 second foreground poll.
    case poll
    /// Access ended (session revoked or the resource is gone).
    case revoked
    /// The session is no longer valid.
    case unauthorized
}

/// Follows one `/v1/events` scope while its view is on screen and the app is in the
/// foreground. It resumes with Last-Event-ID after drops, backs off with jitter, and polls
/// every 20 seconds whenever the stream isn't connected.
@MainActor
@Observable
public final class LiveFeed {
    public enum Connection: Sendable, Equatable { case idle, connecting, live, polling }

    public private(set) var connection: Connection = .idle
    public private(set) var lastEventId: String?
    @ObservationIgnored private let api: any VelticAPI
    @ObservationIgnored public let scope: EventScope
    @ObservationIgnored private let pollInterval: TimeInterval

    public init(api: any VelticAPI, scope: EventScope, pollInterval: TimeInterval = 20) {
        self.api = api
        self.scope = scope
        self.pollInterval = pollInterval
    }

    /// Runs until the calling task is cancelled (use it from SwiftUI's `.task`).
    public func run(_ onSignal: @escaping @MainActor (LiveSignal) -> Void) async {
        let interval = pollInterval
        let poller = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(interval))
                guard let self, !Task.isCancelled else { return }
                if self.connection != .live { onSignal(.poll) }
            }
        }
        defer {
            poller.cancel()
            connection = .idle
        }
        var failures = 0
        while !Task.isCancelled {
            connection = failures == 0 ? .connecting : .polling
            do {
                for try await event in api.liveEvents(scope: scope, lastEventId: lastEventId) {
                    if connection != .live {
                        connection = .live
                        failures = 0
                    }
                    guard let signal = handle(event) else { continue }
                    onSignal(signal)
                    if signal == .revoked { return }
                }
            } catch let error as APIError where error == .unauthorized {
                onSignal(.unauthorized)
                return
            } catch {}
            if Task.isCancelled { return }
            failures += 1
            connection = .polling
            let delay = min(30, pow(2, Double(min(failures, 5)))) * Double.random(in: 0.8...1.2)
            try? await Task.sleep(for: .seconds(delay))
        }
    }

    /// Maps one frame to a signal and remembers its cursor for resuming.
    func handle(_ event: ServerSentEvent) -> LiveSignal? {
        switch event.event {
        case "change":
            guard let frame = try? JSONDecoder().decode(ScopeEvent.self, from: Data(event.data.utf8)) else {
                return .changed(topic: "unknown")
            }
            lastEventId = frame.cursor
            switch frame.topic {
            case "ready": return .ready
            case "resync": return .resync
            default: return .changed(topic: frame.topic)
            }
        case "revoked":
            return .revoked
        default:
            if let id = event.id, !event.isComment { lastEventId = id }
            return nil
        }
    }
}
