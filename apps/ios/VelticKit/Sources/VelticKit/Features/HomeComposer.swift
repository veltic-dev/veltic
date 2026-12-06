import Foundation

/// Builds Home the way /v1/companion/home does: questions, failures, limits, then reviews;
/// working agents; the brief; and Today pins with their facts. The mock uses it, and tests
/// pin the ordering.
public enum HomeComposer {
    public struct Input: Sendable {
        public var projects: [ProjectRef]
        public var workspaces: [Workspace]
        public var events: [String: [AgentEvent]]
        public var reviews: [ReviewWaiting]
        public var brief: CompanionHome.Brief
        public var pins: [String]
        public var openTasks: [String: Int]

        public init(
            projects: [ProjectRef], workspaces: [Workspace], events: [String: [AgentEvent]], reviews: [ReviewWaiting] = [],
            brief: CompanionHome.Brief = CompanionHome.empty.brief, pins: [String] = [], openTasks: [String: Int] = [:]
        ) {
            self.projects = projects
            self.workspaces = workspaces
            self.events = events
            self.reviews = reviews
            self.brief = brief
            self.pins = pins
            self.openTasks = openTasks
        }
    }

    public static func compose(_ input: Input) -> CompanionHome {
        func project(_ id: String) -> ProjectRef {
            input.projects.first(where: { $0.id == id }) ?? ProjectRef(id: id, name: "Project")
        }
        var needs: [CompanionHome.Need] = []
        for w in input.workspaces {
            let agent = CompanionHome.AgentRef(id: w.id, name: w.name, status: w.status, revision: w.revision)
            if w.status == .waiting || w.openQuestionText != nil,
                let question = Timeline.openQuestion(events: input.events[w.id] ?? [], workspace: w)
            {
                needs.append(CompanionHome.Need(
                    kind: .question, project: project(w.projectId), agent: agent, text: question.text,
                    options: question.requiresSecureInput ? [] : question.options, seq: question.seq,
                    workspaceRevision: w.revision, requiresSecureInput: question.requiresSecureInput))
            }
            if w.status == .failed {
                needs.append(CompanionHome.Need(
                    kind: .failure, project: project(w.projectId), agent: agent,
                    text: w.progress.isEmpty ? "This agent needs attention." : w.progress, workspaceRevision: w.revision))
            }
            if w.pausedAtLimit {
                needs.append(CompanionHome.Need(
                    kind: .limit, project: project(w.projectId), agent: agent,
                    text: "\(Format.money(w.usage.total)) used of \(Format.money(w.usage.limit)). Raise the limit or leave it paused; app processes keep running.",
                    workspaceRevision: w.revision))
            }
        }
        for review in input.reviews {
            needs.append(CompanionHome.Need(
                kind: .review, project: project(review.projectId),
                task: CompanionHome.TaskRef(id: review.taskId, key: review.taskKey, title: review.taskTitle),
                text: "\(review.authorName) shared \(Format.count(review.files, "file")) for your review.", reviewId: review.id))
        }
        let working = input.workspaces.filter { $0.status.isWorking }.map { w in
            CompanionHome.Working(
                id: w.id, name: w.name, status: w.status, revision: w.revision, project: project(w.projectId),
                currentPlanStep: w.currentStep.isEmpty ? nil : w.currentStep, spend: w.usage.total, limit: w.usage.limit)
        }
        let ordered = needs.ordered()
        let pins = input.pins.compactMap { id -> CompanionHome.Pin? in
            guard input.projects.contains(where: { $0.id == id }) else { return nil }
            let mine = input.workspaces.filter { $0.projectId == id }
            return CompanionHome.Pin(
                project: project(id),
                facts: .init(
                    needsYou: ordered.filter { $0.project.id == id }.count,
                    working: mine.filter { $0.status.isWorking }.count,
                    waiting: mine.filter { $0.status == .waiting }.count,
                    appsRunning: mine.filter { $0.status == .running && $0.body["appRunning"]?.bool == true }.count,
                    openTasks: input.openTasks[id] ?? 0))
        }
        return CompanionHome(needsYou: ordered, workingNow: working, brief: input.brief, today: pins)
    }
}
