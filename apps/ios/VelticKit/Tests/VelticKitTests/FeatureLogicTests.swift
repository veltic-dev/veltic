import Foundation
import Testing
@testable import VelticKit

@Suite("Home, timeline and diff logic")
struct FeatureLogicTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func needsYouOrderIsQuestionFailureLimitReview() {
        let home = HomeComposer.compose(.init(
            projects: MockData.projects.map(\.ref), workspaces: MockData.workspaces(now: now), events: MockData.events(now: now),
            reviews: MockData.reviews, brief: MockData.brief, pins: [MockData.ID.lumen], openTasks: [MockData.ID.lumen: 5]))
        #expect(home.needsYou.map(\.kind) == [.question, .failure, .limit, .review])
        let question = home.needsYou[0]
        #expect(question.agent?.name == "CSV validation")
        #expect(question.seq == 8)
        #expect(question.quickAnswers == ["Ignore unknown columns", "Reject the import"])
        #expect(home.workingNow.map(\.name) == ["Email sign-in", "Auth API", "Review navigation"])
        #expect(home.workingNow[0].currentPlanStep == "Connect the form to the sign-in API")
        #expect(home.today.first?.facts.openTasks == 5)
        #expect(home.today.first?.facts.working == 2)
    }

    @Test func orderingIsStableWithinAKind() {
        let lumen = ProjectRef(id: "p", name: "Lumen")
        let needs: [CompanionHome.Need] = [
            .init(kind: .review, project: lumen, text: "r1", reviewId: "r1"),
            .init(kind: .question, project: lumen, agent: .init(id: "a", name: "A", status: .waiting, revision: 1), text: "q1", seq: 1),
            .init(kind: .limit, project: lumen, agent: .init(id: "b", name: "B", status: .paused, revision: 1), text: "l"),
            .init(kind: .question, project: lumen, agent: .init(id: "c", name: "C", status: .waiting, revision: 1), text: "q2", seq: 2),
            .init(kind: .failure, project: lumen, agent: .init(id: "d", name: "D", status: .failed, revision: 1), text: "f"),
        ]
        #expect(needs.ordered().map(\.text) == ["q1", "q2", "f", "l", "r1"])
    }

    @Test func secureQuestionsOfferNoQuickAnswers() {
        let ws = Workspace(id: "w", projectId: "p", name: "Auth API", status: .waiting, model: "m", body: ["question": "Keys?"])
        let events = [
            AgentEvent(seq: 3, kind: "question", text: "Add RESEND_API_KEY", data: ["kind": "secret", "options": ["Skip"]], createdAt: "2026-10-25T10:00:00Z"),
        ]
        let home = HomeComposer.compose(.init(projects: [ProjectRef(id: "p", name: "Lumen")], workspaces: [ws], events: ["w": events]))
        #expect(home.needsYou.first?.requiresSecureInput == true)
        #expect(home.needsYou.first?.quickAnswers == [])
    }

    @Test func timelineGroupsToolsUnderPlanSteps() throws {
        let workspace = try #require(MockData.workspaces(now: now).first(where: { $0.id == MockData.ID.signin }))
        let events = try #require(MockData.events(now: now)[MockData.ID.signin])
        let entries = Timeline.build(events: events, workspace: workspace)
        let steps = entries.compactMap { entry -> StepGroup? in
            if case .step(let group) = entry { return group }
            return nil
        }
        #expect(steps.map(\.item.text) == [
            "Add the email field and validation", "Connect the form to the sign-in API", "Send the magic link email",
            "Check the flow in the browser",
        ])
        #expect(steps.map(\.item.state) == [.done, .active, .pending, .pending])
        #expect(steps[0].toolCount == 3)
        #expect(steps[1].toolCount == 4)
        #expect(steps[2].entries.isEmpty)
        guard case .message(let first, let fromUser) = entries.first else {
            Issue.record("expected the request first")
            return
        }
        #expect(fromUser)
        #expect(first.seq == 1)
        #expect(entries.contains(where: {
            if case .notice(let event) = $0 { return event.seq == 9 }
            return false
        }))
        #expect(!entries.contains(where: { $0.id == "e3" || $0.id == "e8" }))
    }

    @Test func answeredQuestionShowsItsAnswerOnce() {
        let ws = Workspace(id: "w", projectId: "p", name: "CSV", status: .running, model: "m", body: ["answered": ["2": "Reject the import"]])
        let events = [
            AgentEvent(seq: 1, kind: "user", text: "Validate CSV files", createdAt: "2026-10-25T10:00:00Z"),
            AgentEvent(seq: 2, kind: "question", text: "Ignore or reject?", data: ["options": ["Ignore", "Reject the import"]], createdAt: "2026-10-25T10:01:00Z"),
            AgentEvent(seq: 3, kind: "user", text: "Reject the import", data: ["answers": 2], createdAt: "2026-10-25T10:02:00Z"),
            AgentEvent(seq: 4, kind: "agent", text: "Rejecting files with unknown columns.", createdAt: "2026-10-25T10:03:00Z"),
        ]
        #expect(Timeline.openQuestion(events: events, workspace: ws) == nil)
        let entries = Timeline.build(events: events, workspace: ws)
        #expect(entries.count == 3)
        #expect(entries[1] == .question(events[1], answer: "Reject the import", isOpen: false))
    }

    @Test func openQuestionIsTheLatestUnanswered() {
        let events = [
            AgentEvent(seq: 1, kind: "question", text: "Old?", data: ["options": ["Yes"]], createdAt: "2026-10-25T10:00:00Z"),
            AgentEvent(seq: 2, kind: "user", text: "Yes", data: ["answers": 1], createdAt: "2026-10-25T10:01:00Z"),
            AgentEvent(seq: 3, kind: "question", text: "New?", data: ["options": ["A", "B"]], createdAt: "2026-10-25T10:02:00Z"),
        ]
        let ws = Workspace(id: "w", projectId: "p", name: "W", status: .waiting, model: "m")
        #expect(Timeline.openQuestion(events: events, workspace: ws)?.seq == 3)
        let entries = Timeline.build(events: events, workspace: ws)
        #expect(entries.last == .question(events[2], answer: nil, isOpen: true))
        #expect(entries.first == .question(events[0], answer: "Yes", isOpen: false))
    }

    @Test func unifiedDiffFoldsUnchangedLines() throws {
        let base = (1...20).map { "line \($0)" }.joined(separator: "\n")
        var changed = (1...20).map { "line \($0)" }
        changed[9] = "line ten"
        changed.append("line 21")
        let lines = try #require(UnifiedDiff.lines(base: base, content: changed.joined(separator: "\n"), context: 2))
        #expect(lines.first?.kind == .gap)
        #expect(lines.first?.text == "7 unchanged lines")
        let stats = UnifiedDiff.stats(lines)
        #expect(stats.added == 2)
        #expect(stats.removed == 1)
        #expect(lines.contains(DiffLine(id: lines.first(where: { $0.kind == .removed })!.id, kind: .removed, text: "line 10", oldNumber: 10, newNumber: nil)))
        #expect(lines.last?.kind == .added)
        #expect(lines.last?.newNumber == 21)
        #expect(UnifiedDiff.lines(base: "same", content: "same") == [])
    }

    @Test func newFileIsAllAdded() throws {
        let lines = try #require(UnifiedDiff.lines(base: "", content: "a\nb\n"))
        #expect(lines.map(\.kind) == [.added, .added])
    }

    @Test func startAgentNames() {
        #expect(StartAgentInput.suggestedName(prompt: "add a CSV export for the selected date range. Then a toast.", taskTitle: nil) == "Add a CSV export for the selected date range")
        #expect(StartAgentInput.suggestedName(prompt: "anything", taskTitle: "Email sign-in") == "Email sign-in")
        #expect(StartAgentInput.suggestedName(prompt: "   ", taskTitle: nil) == "New agent")
        #expect(StartAgentInput.suggestedName(prompt: "Add a CSV export for the selected date range and show a toast when the file is ready.", taskTitle: nil) == "Add a CSV export for the selected date range")
        #expect(StartAgentInput.suggestedName(prompt: "fix login, then deploy", taskTitle: nil) == "Fix login, then deploy")
        #expect(StartAgentInput.suggestedName(prompt: "make the onboarding checklist remember which steps each teammate finished", taskTitle: nil) == "Make the onboarding checklist remember which")
    }

    @Test func lifecycleActionsKeepPauseAndStopSeparate() {
        func actions(_ status: WorkspaceStatus, body: JSONValue = [:]) -> [LifecycleAction] {
            LifecycleAction.allowed(for: Workspace(id: "w", projectId: "p", name: "W", status: status, model: "m", body: body))
        }
        #expect(actions(.running) == [.pause, .stop])
        #expect(actions(.waiting) == [.pause, .stop])
        #expect(actions(.paused) == [.resume, .stop])
        #expect(actions(.stopped) == [.start])
        #expect(actions(.starting) == [])
        #expect(actions(.running, body: ["live": ["stopPending": true]]) == [.pause])
    }
}
