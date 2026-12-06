import Foundation

/// A deterministic in-memory Veltic for previews, screenshots and `-VelticMock`. It applies
/// the same rules as the server where the phone depends on them: revisions guard changes,
/// an answered question can't be answered again, and keys questions never take an answer.
public actor MockAPI: VelticAPI {
    private var workspaceList: [Workspace]
    private var eventLog: [String: [AgentEvent]]
    private var taskBoard: [String: [BoardTask]]
    private var reviews: [ReviewWaiting]
    private var changeCounter = 0
    private let latency: Duration

    public init(now: Date = Date(), latency: Duration = .milliseconds(250)) {
        workspaceList = MockData.workspaces(now: now)
        eventLog = MockData.events(now: now)
        taskBoard = MockData.tasks(now: now)
        reviews = MockData.reviews
        self.latency = latency
    }

    private func wait() async throws {
        if latency > .zero { try await Task.sleep(for: latency) }
    }

    private func stamp() -> String { MockData.ago(0, from: Date()) }

    private func index(of id: String) throws -> Int {
        guard let index = workspaceList.firstIndex(where: { $0.id == id }) else { throw APIError.notFound("Workspace") }
        return index
    }

    private func guardRevision(_ index: Int, _ revision: Int?) throws {
        if let revision, workspaceList[index].revision != revision {
            throw APIError.stale("This agent changed. It now shows the latest.")
        }
    }

    private func append(_ workspaceId: String, kind: String, text: String, data: JSONValue = [:]) {
        let next = (eventLog[workspaceId]?.last?.seq ?? 0) + 1
        eventLog[workspaceId, default: []].append(AgentEvent(seq: next, kind: kind, text: text, data: data, createdAt: stamp()))
    }

    private func update(_ index: Int, _ change: (inout Workspace) -> Void) -> Workspace {
        change(&workspaceList[index])
        workspaceList[index].revision += 1
        workspaceList[index].updatedAt = stamp()
        changeCounter += 1
        return workspaceList[index]
    }

    // MARK: Reads

    public func me() async throws -> Me {
        try await wait()
        return MockData.me
    }

    public func projects() async throws -> [Project] {
        try await wait()
        return MockData.projects
    }

    public func home() async throws -> CompanionHome {
        try await wait()
        let open = taskBoard.mapValues { $0.filter { $0.status != .done }.count }
        return HomeComposer.compose(.init(
            projects: MockData.projects.map(\.ref), workspaces: workspaceList, events: eventLog, reviews: reviews,
            brief: MockData.brief, pins: MockData.me.prefs?["today"]?.strings ?? [], openTasks: open))
    }

    public func workspaces(projectId: String?) async throws -> [Workspace] {
        try await wait()
        return workspaceList.filter { projectId == nil || $0.projectId == projectId }
    }

    public func workspace(id: String) async throws -> Workspace {
        try await wait()
        return workspaceList[try index(of: id)]
    }

    public func events(workspaceId: String, after: Int) async throws -> [AgentEvent] {
        try await wait()
        return Array((eventLog[workspaceId] ?? []).filter { $0.seq > after }.prefix(500))
    }

    public func changes(workspaceId: String) async throws -> WorkspaceChanges {
        try await wait()
        return MockData.changes[workspaceId] ?? WorkspaceChanges(changes: [])
    }

    public func livePreview(workspaceId: String) async throws -> LivePreview {
        try await wait()
        let w = workspaceList[try index(of: workspaceId)]
        if w.body["appRunning"]?.bool == true {
            return LivePreview(url: "https://veltic.dev", message: "")
        }
        return LivePreview(url: nil, message: "The app isn't running. Ask the agent to start it, or start it on the web.")
    }

    public func tasks(projectId: String) async throws -> [BoardTask] {
        try await wait()
        return taskBoard[projectId] ?? []
    }

    public func taskAgents(projectId: String) async throws -> [TaskAgent] {
        try await wait()
        return workspaceList.filter { $0.projectId == projectId && $0.taskId != nil }.map { w in
            TaskAgent(
                workspaceId: w.id, taskId: w.taskId ?? "", name: w.name, status: w.status.rawValue,
                attention: w.status == .waiting ? "waiting" : w.pausedAtLimit ? "limit" : w.status == .failed ? "failed" : nil,
                changes: w.changeCount)
        }
    }

    public func repositories(projectId: String) async throws -> [Repository] {
        try await wait()
        return MockData.repositories[projectId] ?? []
    }

    public func agentDefaults() async throws -> AgentDefaults {
        try await wait()
        return AgentDefaults(model: "GPT-6 Astra", limit: 10, mode: "build")
    }

    public func overview() async throws -> [ProjectOverview] {
        try await wait()
        return MockData.projects.map { project in
            ProjectOverview(
                projectId: project.id, repositories: MockData.repositories[project.id]?.count ?? 0,
                openTasks: taskBoard[project.id]?.filter { $0.status != .done }.count ?? 0)
        }
    }

    // MARK: Mutations

    public func answer(workspaceId: String, seq: Int, answer: String, revision: Int?, key: String) async throws -> Workspace {
        try await wait()
        let i = try index(of: workspaceId)
        guard let question = eventLog[workspaceId]?.first(where: { $0.seq == seq && $0.isQuestion }) else {
            throw APIError.stale("This question was already answered or replaced.")
        }
        if question.requiresSecureInput {
            throw APIError.invalid("Add the requested key in the web Keys panel, then confirm it to continue.")
        }
        if workspaceList[i].answer(toQuestion: seq) != nil {
            throw APIError.stale("This question was already answered or replaced. It now shows the latest.")
        }
        try guardRevision(i, revision)
        append(workspaceId, kind: "user", text: answer, data: ["answers": .number(Double(seq))])
        append(workspaceId, kind: "agent", text: "Thanks. Continuing with: \(answer.lowercased()).")
        return update(i) { w in
            var answered = w.body["answered"]?.object ?? [:]
            answered[String(seq)] = .string(answer)
            w.setBody("answered", .object(answered))
            w.setBody("question", nil)
            w.setBody("progress", .string("Applying your answer: \(answer)"))
            w.status = .running
        }
    }

    public func send(workspaceId: String, message: String, timing: String, revision: Int?, key: String) async throws -> Workspace {
        try await wait()
        let i = try index(of: workspaceId)
        try guardRevision(i, revision)
        append(workspaceId, kind: "user", text: message)
        let wasStopped = workspaceList[i].status == .stopped
        if wasStopped { append(workspaceId, kind: "system", text: "Workspace started for your message.") }
        let paused = workspaceList[i].status == .paused
        append(workspaceId, kind: "agent", text: paused ? "Got it. I'll pick this up when you resume me." : "On it.")
        return update(i) { w in
            if wasStopped || w.status == .done { w.status = .running }
            if !paused { w.setBody("progress", .string("Working on your message")) }
        }
    }

    public func pause(workspaceId: String, revision: Int, key: String) async throws -> Workspace {
        try await wait()
        let i = try index(of: workspaceId)
        try guardRevision(i, revision)
        guard workspaceList[i].status.canPause else {
            throw APIError.invalid("The agent is \(workspaceList[i].status.label.lowercased()), so there is nothing to pause.")
        }
        append(workspaceId, kind: "system", text: "Agent paused. App processes keep running.")
        return update(i) { w in
            w.status = .paused
            w.setBody("pauseReason", "user")
        }
    }

    public func resume(workspaceId: String, revision: Int, key: String) async throws -> Workspace {
        try await wait()
        let i = try index(of: workspaceId)
        try guardRevision(i, revision)
        guard workspaceList[i].status == .paused else { throw APIError.invalid("The agent isn't paused, so there is nothing to resume.") }
        if workspaceList[i].usage.atLimit { throw APIError.limit("Raise the spending limit to resume this agent.") }
        append(workspaceId, kind: "system", text: "Agent resumed.")
        return update(i) { w in
            w.status = w.openQuestionText == nil ? .running : .waiting
            w.setBody("pauseReason", nil)
        }
    }

    public func stop(workspaceId: String, revision: Int, key: String) async throws -> Workspace {
        try await wait()
        let i = try index(of: workspaceId)
        try guardRevision(i, revision)
        guard workspaceList[i].status.canStop else { throw APIError.invalid("The workspace isn't running.") }
        append(workspaceId, kind: "system", text: "Workspace stopped. Files and app data are kept.")
        return update(i) { w in
            w.status = .stopped
            w.setBody("pauseReason", nil)
            w.setBody("progress", "Stopped · files and app data retained")
        }
    }

    public func startWorkspace(workspaceId: String, revision: Int, key: String) async throws -> Workspace {
        try await wait()
        let i = try index(of: workspaceId)
        try guardRevision(i, revision)
        guard workspaceList[i].status == .stopped else { throw APIError.invalid("The workspace is already running.") }
        append(workspaceId, kind: "system", text: "Workspace started from its kept files and app data.")
        return update(i) { w in
            w.status = .running
            w.setBody("progress", "Starting where it left off")
        }
    }

    public func moveTask(taskId: String, to status: TaskStatus, revision: Int, key: String) async throws -> BoardTask {
        try await wait()
        for (projectId, tasks) in taskBoard {
            guard let i = tasks.firstIndex(where: { $0.id == taskId }) else { continue }
            guard tasks[i].revision == revision else {
                throw APIError.stale("Someone moved this task first. The board shows where it is now.")
            }
            taskBoard[projectId]?[i].status = status
            taskBoard[projectId]?[i].revision += 1
            taskBoard[projectId]?[i].updatedAt = stamp()
            changeCounter += 1
            return taskBoard[projectId]![i]
        }
        throw APIError.notFound("Task")
    }

    public func startAgent(_ input: StartAgentInput, key: String) async throws -> Workspace {
        try await wait()
        let id = UUID().uuidString.lowercased()
        let w = Workspace(
            id: id, projectId: input.projectId, taskId: input.taskId, name: input.name, status: .starting, model: input.model,
            body: [
                "progress": "Starting a private workspace",
                "usage": ["model": 0, "compute": 0, "limit": .number(input.limit)],
                "changeCount": 0,
            ], revision: 1, updatedAt: stamp())
        workspaceList.append(w)
        eventLog[id] = [AgentEvent(seq: 1, kind: "user", text: input.prompt, createdAt: stamp())]
        changeCounter += 1
        return w
    }

    // MARK: Ask, realtime and session

    /// A scripted answer, streamed a few words at a time like the live one.
    public nonisolated func ask(_ request: AskRequest) -> AsyncThrowingStream<AskEvent, any Error> {
        let reply = MockData.askReply(for: request.question)
        return AsyncThrowingStream { continuation in
            let task = Task {
                try? await Task.sleep(for: .milliseconds(700))
                let visible = reply.pieces.map { piece -> String in
                    switch piece {
                    case .text(let text): text
                    case .bold(let text): "**\(text)**"
                    case .ref(let ref): ref.label
                    }
                }.joined()
                var words = visible.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
                var first = true
                while !words.isEmpty, !Task.isCancelled {
                    let chunk = words.prefix(3).joined(separator: " ")
                    words.removeFirst(min(3, words.count))
                    continuation.yield(.text((first ? "" : " ") + chunk))
                    first = false
                    try? await Task.sleep(for: .milliseconds(90))
                }
                continuation.yield(.reply(reply))
                continuation.yield(.finished)
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// A ready frame, then quiet; screens still poll every 20 seconds.
    public nonisolated func liveEvents(scope: EventScope, lastEventId: String?) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                continuation.yield(.comment("connected"))
                if lastEventId == nil {
                    continuation.yield(ServerSentEvent(id: "1", event: "change", data: #"{"cursor":"1","topic":"ready","sourceSeq":null}"#))
                }
                while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func signOut() async {}
}

/// A mock device sign-in: pending for a few polls, then approved.
public struct MockDeviceAuth: DeviceAuthService {
    private let approveAfter: Int
    private let polls = Counter()

    public init(approveAfter: Int = 3) {
        self.approveAfter = approveAfter
    }

    public func requestCode() async throws -> DeviceCode {
        try await Task.sleep(for: .milliseconds(400))
        return DeviceCode(
            deviceCode: "mock-device-code", userCode: "WDJB-MJHT", verificationURI: "https://app.veltic.dev/device",
            verificationURIComplete: "https://app.veltic.dev/device?user_code=WDJB-MJHT", expiresIn: 600, interval: 5)
    }

    public func poll(deviceCode: String) async throws -> DevicePollResult {
        await polls.increment() > approveAfter ? .approved(token: "mock-session-token") : .pending
    }

    actor Counter {
        var value = 0
        func increment() -> Int {
            value += 1
            return value
        }
    }
}
