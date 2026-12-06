import Foundation
import Observation

/// Ask Veltic on the phone: questions stream answers that only use what you can see, and a
/// prepared change runs only when you approve it, through the same operation the app uses.
@MainActor
@Observable
public final class AskModel {
    public struct Turn: Identifiable, Sendable {
        public enum Status: Sendable, Equatable { case thinking, streaming, done, failed(String) }
        public enum PlanState: Sendable, Equatable { case waiting, applying, done(String), notApplied(String) }
        public let id = UUID()
        public var question: String
        public var text = ""
        public var reply: AskReply?
        public var status: Status = .thinking
        public var plan: PlanState = .waiting
    }

    public private(set) var turns: [Turn] = []
    public var draft = ""
    public var projectId: String?
    public private(set) var busy = false
    @ObservationIgnored private let session: Session
    @ObservationIgnored private var threadId = UUID().uuidString.lowercased()
    @ObservationIgnored private var task: Task<Void, Never>?

    public init(session: Session) {
        self.session = session
    }

    public var canAsk: Bool { !busy && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    public func ask(_ text: String? = nil) {
        let question = (text ?? draft).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !busy else { return }
        if text == nil { draft = "" }
        let history = turns.compactMap { turn -> (q: String, a: String)? in
            turn.reply.map { (turn.question, $0.text) }
        }.suffix(2)
        turns.append(Turn(question: String(question.prefix(400))))
        let index = turns.count - 1
        busy = true
        let request = AskRequest(question: question, projectId: projectId, history: Array(history), threadId: threadId)
        let stream = session.api.ask(request)
        task = Task { [weak self] in
            do {
                for try await event in stream {
                    guard let self, self.turns.indices.contains(index) else { return }
                    switch event {
                    case .text(let delta):
                        self.turns[index].text += delta
                        self.turns[index].status = .streaming
                    case .reply(let reply):
                        self.turns[index].reply = reply
                        self.turns[index].text = reply.text
                        self.turns[index].status = .done
                    case .failed(let message):
                        self.turns[index].status = .failed(message)
                    case .finished:
                        break
                    }
                }
                self?.finish(index)
            } catch {
                guard let self else { return }
                let apiError = self.session.handle(error, quietly: true)
                if self.turns.indices.contains(index), self.turns[index].reply == nil {
                    self.turns[index].status = apiError == .cancelled
                        ? .failed("Stopped. Ask again when you're ready.")
                        : .failed(apiError.isOffline ? "You're offline. Ask again when you're connected." : "Ask couldn't answer just now. Try again.")
                }
                self.busy = false
            }
        }
    }

    private func finish(_ index: Int) {
        if turns.indices.contains(index), turns[index].reply == nil, case .streaming = turns[index].status {
            turns[index].status = .failed("The answer was cut off. Ask again.")
        } else if turns.indices.contains(index), turns[index].status == .thinking {
            turns[index].status = .failed("Ask couldn't answer just now. Try again.")
        }
        busy = false
    }

    public func stop() {
        task?.cancel()
        task = nil
        busy = false
    }

    public func newConversation() {
        stop()
        turns = []
        threadId = UUID().uuidString.lowercased()
    }

    /// Runs a plan with a key derived from it, so approving twice can't apply it twice.
    public func approve(_ turn: Turn) async {
        guard let index = turns.firstIndex(where: { $0.id == turn.id }), let plan = turns[index].reply?.plan,
            turns[index].plan == .waiting
        else { return }
        turns[index].plan = .applying
        let key = "ask-\(plan.id)"
        let api = session.api
        do {
            let note: String
            switch plan {
            case .start(_, let input):
                let workspace = try await api.startAgent(input, key: key)
                note = "\(workspace.name) is starting."
            case .instruct(_, let workspaceId, let agent, let text, let queue):
                _ = try await api.send(workspaceId: workspaceId, message: text, timing: queue ? "next" : "now", revision: nil, key: key)
                note = queue ? "Queued for \(agent)." : "Sent to \(agent)."
            case .answer(_, let workspaceId, _, let seq, _, let answer):
                _ = try await api.answer(workspaceId: workspaceId, seq: seq, answer: answer, revision: nil, key: key)
                note = "Answered: \(answer)"
            case .pause(_, let workspaceId, _, let revision):
                _ = try await api.pause(workspaceId: workspaceId, revision: revision, key: key)
                note = "Paused. App processes keep running."
            case .resume(_, let workspaceId, _, let revision):
                _ = try await api.resume(workspaceId: workspaceId, revision: revision, key: key)
                note = "Resumed."
            case .move(_, let taskId, _, _, let to, let revision):
                _ = try await api.moveTask(taskId: taskId, to: to, revision: revision, key: key)
                note = "Moved to \(to.label)."
            }
            set(turn.id, .done(note))
            session.succeeded()
            session.scheduleRefresh()
        } catch {
            let apiError = session.handle(error, quietly: true)
            let note: String =
                switch apiError {
                case .stale, .conflict: "Not applied. It changed since this plan was made; ask again for a fresh one."
                case .notFound: "Not applied. It's no longer there, or no longer yours."
                case .offline: "Not applied. You're offline."
                default: "Not applied. \(apiError.message)"
                }
            set(turn.id, .notApplied(note))
        }
    }

    private func set(_ id: UUID, _ state: Turn.PlanState) {
        if let index = turns.firstIndex(where: { $0.id == id }) { turns[index].plan = state }
    }
}
