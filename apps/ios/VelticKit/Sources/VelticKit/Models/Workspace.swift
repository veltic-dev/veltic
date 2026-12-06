import Foundation

/// The lifecycle of a private agent workspace. Unknown future states decode as `.unknown`.
public enum WorkspaceStatus: String, Codable, Sendable, CaseIterable {
    case starting, running, waiting, paused, stopped, done, failed, unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WorkspaceStatus(rawValue: raw) ?? .unknown
    }

    public var label: String {
        switch self {
        case .starting: "Starting"
        case .running: "Working"
        case .waiting: "Needs your answer"
        case .paused: "Paused"
        case .stopped: "Stopped"
        case .done: "Done"
        case .failed: "Failed"
        case .unknown: "Unknown"
        }
    }

    /// Pause stops model calls; app processes keep running. Allowed while working or waiting.
    public var canPause: Bool { self == .running || self == .waiting }
    public var canResume: Bool { self == .paused }
    /// Stop ends workspace compute; files and app data stay.
    public var canStop: Bool { self != .stopped && self != .starting && self != .unknown }
    public var canStartWorkspace: Bool { self == .stopped }
    public var isWorking: Bool { self == .running || self == .starting }
}

/// Spend so far against the agent's limit.
public struct Usage: Sendable, Equatable {
    public var model: Double
    public var compute: Double
    public var limit: Double

    public init(model: Double, compute: Double, limit: Double) {
        self.model = model
        self.compute = compute
        self.limit = limit
    }

    public var total: Double { model + compute }
    public var fraction: Double { limit > 0 ? min(1, total / limit) : 1 }
    public var atLimit: Bool { total >= limit }
    public var nearLimit: Bool { limit > 0 && total / limit >= 0.8 }
}

/// One step of the agent's plan for the current request.
public struct PlanItem: Sendable, Equatable, Identifiable {
    public enum State: String, Sendable { case pending, active, done, dropped }
    public var id: String
    public var text: String
    public var state: State
    public var note: String?

    public init(id: String, text: String, state: State, note: String? = nil) {
        self.id = id
        self.text = text
        self.state = state
        self.note = note
    }

    static func parse(_ value: JSONValue?) -> [PlanItem] {
        guard let items = value?.array else { return [] }
        return items.enumerated().compactMap { index, item in
            guard let text = item["text"]?.string, let status = item["status"]?.string else { return nil }
            let state: State
            switch status {
            case "in_progress", "doing": state = .active
            case "done": state = .done
            case "dropped": state = .dropped
            case "pending": state = .pending
            default: return nil
            }
            return PlanItem(id: item["id"]?.string ?? "step-\(index + 1)", text: text, state: state, note: item["note"]?.string)
        }
    }
}

/// A private agent workspace (GET /v1/workspaces, /v1/workspaces/:id). The body is a JSON
/// document; the accessors below read only what the phone shows.
public struct Workspace: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var projectId: String
    public var taskId: String?
    public var slug: String?
    public var name: String
    public var status: WorkspaceStatus
    public var model: String
    public var body: JSONValue
    public var revision: Int
    public var updatedAt: String?

    public init(
        id: String, projectId: String, taskId: String? = nil, name: String, status: WorkspaceStatus,
        model: String, body: JSONValue = [:], revision: Int = 1, updatedAt: String? = nil
    ) {
        self.id = id
        self.projectId = projectId
        self.taskId = taskId
        self.slug = nil
        self.name = name
        self.status = status
        self.model = model
        self.body = body
        self.revision = revision
        self.updatedAt = updatedAt
    }

    public var progress: String { body["progress"]?.string ?? "" }

    public var usage: Usage {
        let usage = body["usage"]
        return Usage(
            model: usage?["model"]?.double ?? 0,
            compute: usage?["compute"]?.double ?? 0,
            limit: usage?["limit"]?.double ?? 10
        )
    }

    public var pauseReason: String? { body["pauseReason"]?.string }
    public var pausedAtLimit: Bool { status == .paused && pauseReason == "limit" }
    public var openQuestionText: String? { body["question"]?.string }
    public var changeCount: Int { body["changeCount"]?.int ?? 0 }
    public var isLive: Bool { body["engine"]?.string == "live" }
    public var stopPending: Bool { body["live"]?["stopPending"]?.bool ?? false }
    public var draft: String? { body["live"]?["draft"]?.string }

    /// Answers recorded per question seq.
    public func answer(toQuestion seq: Int) -> String? {
        body["answered"]?["\(seq)"]?.string
    }

    public var plan: [PlanItem] { PlanItem.parse(body["live"]?["plan"]) }
    public var planFor: Int? { body["live"]?["planFor"]?.int }

    /// The step in progress, else the progress line.
    public var currentStep: String {
        plan.first(where: { $0.state == .active })?.text ?? progress
    }

    public var needsAttention: Bool {
        status == .waiting || status == .failed || pausedAtLimit || openQuestionText != nil
    }

    /// One line describing what the workspace is doing now, matching the web's status line.
    public var statusLine: String {
        if stopPending { return "Stop pending. Compute is still running while the workspace stops." }
        switch status {
        case .stopped: return "Stopped. Files and app data are kept, and no compute is running."
        case .paused where pausedAtLimit: return "Paused at its spending limit. App processes keep running."
        case .paused: return "Paused. App processes keep running."
        default: return progress
        }
    }
}

extension Workspace {
    /// Sets one top-level body key (the mock's server-side writes).
    mutating func setBody(_ key: String, _ value: JSONValue?) {
        guard case .object(var object) = body else { return }
        object[key] = value
        body = .object(object)
    }
}
