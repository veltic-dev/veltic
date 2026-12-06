import Foundation
import Observation

/// Home: Needs you first, then Working now, the Morning brief and Today pins.
@MainActor
@Observable
public final class HomeModel {
    public enum AnswerState: Equatable, Sendable {
        case sending(String)
        case sent(String)
        /// The question changed or was answered elsewhere; the card shows the latest.
        case superseded
    }

    public private(set) var home: CompanionHome?
    public private(set) var error: APIError?
    public private(set) var answers: [String: AnswerState] = [:]
    @ObservationIgnored private let session: Session
    @ObservationIgnored private let coalescer = Coalescer()

    public init(session: Session) {
        self.session = session
    }

    public var isLoading: Bool { home == nil && error == nil }
    public var needsYou: [CompanionHome.Need] { home?.needsYou ?? [] }

    public var subtitle: String {
        let count = needsYou.count
        if count == 0 { return "Your agents have what they need." }
        return count == 1 ? "One decision to keep work moving." : "\(count) decisions to keep work moving."
    }

    public func refresh() async {
        await coalescer.run { [weak self] in await self?.fetch() }
    }

    private func fetch() async {
        do {
            let next = try await session.api.home()
            let open = Set(next.needsYou.map(\.id))
            answers = answers.filter { id, state in
                if case .sending = state { return true }
                return open.contains(id)
            }
            home = next
            error = nil
            session.succeeded()
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError != .cancelled, home == nil { self.error = apiError }
        }
    }

    public func state(of need: CompanionHome.Need) -> AnswerState? { answers[need.id] }

    /// Answers a question with one of its options. The key is derived from the agent, the
    /// question's seq and the answer, so a retry after a lost response can't answer twice;
    /// a changed question is refused by the server and the card shows the latest state.
    public func answer(_ need: CompanionHome.Need, with option: String) async {
        guard need.kind == .question, !need.requiresSecureInput, let seq = need.seq, let agent = need.agent else { return }
        switch answers[need.id] {
        case .sending, .sent: return
        default: break
        }
        answers[need.id] = .sending(option)
        do {
            _ = try await session.api.answer(
                workspaceId: agent.id, seq: seq, answer: option, revision: need.workspaceRevision,
                key: IdempotencyKey.derived(agent.id, String(seq), option))
            answers[need.id] = .sent(option)
            session.succeeded()
            session.show("Answer sent. \(agent.name) is continuing.", tone: .success)
            session.scheduleRefresh(after: .seconds(1.5))
        } catch {
            let apiError = session.handle(error, quietly: true)
            if apiError.needsRefresh {
                answers[need.id] = .superseded
                session.show("This question changed or was already answered. Home shows the latest now.", tone: .warning)
                await refresh()
            } else {
                answers[need.id] = nil
                if apiError != .cancelled, apiError != .unauthorized {
                    session.show(apiError.isOffline ? "You're offline. Your answer wasn't sent." : apiError.message, tone: .error)
                }
            }
        }
    }
}
