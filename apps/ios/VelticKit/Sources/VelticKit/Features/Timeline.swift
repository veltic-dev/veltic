import Foundation

/// The Progress tab's conversation: messages, questions, readable tool rows and Veltic's
/// notices, grouped under the agent's plan steps when a plan exists (the web's
/// conversationRuns and stepAssignments, simplified for a phone).
public enum TimelineEntry: Sendable, Equatable, Identifiable {
    case message(AgentEvent, fromUser: Bool)
    case question(AgentEvent, answer: String?, isOpen: Bool)
    case tool(AgentEvent, ToolActivity)
    case notice(AgentEvent)
    case step(StepGroup)

    public var id: String {
        switch self {
        case .message(let e, _), .question(let e, _, _), .tool(let e, _), .notice(let e): "e\(e.seq)"
        case .step(let group): "s\(group.run)-\(group.item.id)"
        }
    }
}

public struct StepGroup: Sendable, Equatable {
    public var run: Int
    public var item: PlanItem
    public var entries: [TimelineEntry]

    public var toolCount: Int {
        entries.reduce(0) { count, entry in
            if case .tool = entry { return count + 1 }
            return count
        }
    }
}

public enum Timeline {
    /// Builds the entries for a workspace's events, oldest first.
    public static func build(events: [AgentEvent], workspace: Workspace?) -> [TimelineEntry] {
        let openSeq = openQuestion(events: events, workspace: workspace)?.seq
        let answers = answerTexts(events: events, workspace: workspace)
        var result: [TimelineEntry] = []
        let runs = splitRuns(events)
        for (index, run) in runs.enumerated() {
            let isLast = index == runs.count - 1
            var plan = run.events.last(where: { $0.planSnapshot != nil })?.planSnapshot ?? []
            if let workspace, !workspace.plan.isEmpty, workspace.planFor.map({ $0 == run.key }) ?? isLast {
                plan = workspace.plan
            }
            let assigned = assignments(run: run.events, plan: plan)
            var groups: [String: [TimelineEntry]] = [:]
            var planPosition: Int?
            var entries: [TimelineEntry] = []
            for event in run.events {
                guard let entry = entry(for: event, openSeq: openSeq, answers: answers) else { continue }
                if let stepId = assigned[event.seq], !isTopLevel(entry) {
                    groups[stepId, default: []].append(entry)
                    if planPosition == nil { planPosition = entries.count }
                } else {
                    entries.append(entry)
                }
            }
            if !plan.isEmpty {
                let steps = plan.map { TimelineEntry.step(StepGroup(run: run.key, item: $0, entries: groups[$0.id] ?? [])) }
                entries.insert(contentsOf: steps, at: min(planPosition ?? entries.count, entries.count))
            }
            result.append(contentsOf: entries)
        }
        return result
    }

    /// The latest question nobody has answered: no recorded answer and no reply after it.
    public static func openQuestion(events: [AgentEvent], workspace: Workspace?) -> AgentEvent? {
        guard let index = events.lastIndex(where: \.isQuestion) else { return nil }
        let question = events[index]
        if workspace?.answer(toQuestion: question.seq) != nil { return nil }
        if question.data["answered"]?.bool == true { return nil }
        let later = events[(index + 1)...]
        if later.contains(where: { $0.answersSeq == question.seq || $0.kind == "answer" }) { return nil }
        return question
    }

    static func answerTexts(events: [AgentEvent], workspace: Workspace?) -> [Int: String] {
        var answers: [Int: String] = [:]
        for event in events where event.kind == "user" {
            if let seq = event.answersSeq { answers[seq] = event.text }
        }
        for event in events where event.isQuestion {
            if let text = workspace?.answer(toQuestion: event.seq) { answers[event.seq] = text }
        }
        return answers
    }

    struct Run {
        var key: Int
        var events: [AgentEvent]
    }

    /// A new request (a user message that isn't an answer) starts a new run.
    static func splitRuns(_ events: [AgentEvent]) -> [Run] {
        var runs: [Run] = []
        var current = Run(key: 0, events: [])
        for event in events {
            if event.kind == "user", event.answersSeq == nil, !current.events.isEmpty {
                runs.append(current)
                current = Run(key: event.seq, events: [])
            } else if event.kind == "user", current.events.isEmpty {
                current.key = event.seq
            }
            current.events.append(event)
        }
        if !current.events.isEmpty { runs.append(current) }
        return runs
    }

    /// Which plan step each event belongs to: its own step id, else the step in progress
    /// when a tool ran.
    static func assignments(run: [AgentEvent], plan: [PlanItem]) -> [Int: String] {
        guard !plan.isEmpty else { return [:] }
        var assigned: [Int: String] = [:]
        var active: String?
        for event in run {
            if let snapshot = event.planSnapshot {
                let step = snapshot.first(where: { $0.state == .active })
                active = step.flatMap { step in plan.first(where: { $0.id == step.id || $0.text == step.text })?.id }
            }
            if let stepId = event.stepId, let match = plan.first(where: { $0.id == stepId || $0.text == stepId }) {
                assigned[event.seq] = match.id
            } else if event.stepId == nil, let active, event.tool != nil, !event.isPlanUpdate {
                assigned[event.seq] = active
            }
        }
        return assigned
    }

    static func isTopLevel(_ entry: TimelineEntry) -> Bool {
        switch entry {
        case .question, .notice: true
        case .message(_, let fromUser): fromUser
        default: false
        }
    }

    static func entry(for event: AgentEvent, openSeq: Int?, answers: [Int: String]) -> TimelineEntry? {
        if event.isPlanUpdate || event.isHousekeeping { return nil }
        if let tool = event.tool { return .tool(event, tool) }
        if event.isQuestion {
            return .question(event, answer: answers[event.seq], isOpen: event.seq == openSeq)
        }
        if event.kind == "user", event.answersSeq != nil { return nil }
        if ["system", "check", "handoff", "suggestions", "next"].contains(event.kind) { return .notice(event) }
        guard !event.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return .message(event, fromUser: event.kind == "user")
    }
}
