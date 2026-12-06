import Foundation

/// One entry in an agent's private conversation (GET /v1/workspaces/:id/events).
public struct AgentEvent: Codable, Sendable, Equatable, Identifiable {
    public var seq: Int
    public var kind: String
    public var text: String
    public var data: JSONValue
    public var createdAt: String

    public var id: Int { seq }

    public init(seq: Int, kind: String, text: String, data: JSONValue = [:], createdAt: String) {
        self.seq = seq
        self.kind = kind
        self.text = text
        self.data = data
        self.createdAt = createdAt
    }

    public var isQuestion: Bool { kind == "question" }
    public var options: [String] { data["options"]?.strings ?? [] }

    /// A question that asks for keys or network access: answered in the web Keys panel only.
    public var requiresSecureInput: Bool {
        isQuestion && (data["kind"]?.string == "secret" || !(data["network"]?.array ?? []).isEmpty)
    }

    /// A user message that answers a question carries that question's seq.
    public var answersSeq: Int? { data["answers"]?.int }
    public var stepId: String? { data["stepId"]?.string ?? tool?.stepId }
    public var tool: ToolActivity? { ToolActivity(event: self) }
    public var planSnapshot: [PlanItem]? {
        data["plan"]?.array == nil ? nil : PlanItem.parse(data["plan"])
    }

    public var isPlanUpdate: Bool {
        if ["plan", "plan-update", "plan_update"].contains(kind) { return true }
        if data["planUpdate"]?.bool == true || data["plan"]?.array != nil { return true }
        let name = data["tool"]?["name"]?.string ?? ""
        return ["plan", "update_plan", "mcp__veltic__plan"].contains(name)
    }

    /// Housekeeping the timeline skips: startup rows and network bookkeeping.
    public var isHousekeeping: Bool {
        data["startup"] != nil || (data["destination"] != nil && data["networkError"]?.bool != true)
    }

    /// The clock time: a seeded time when present, else when it was recorded.
    public var time: String { data["time"]?.string ?? Format.clock(createdAt) }

    /// Events whose content can still change (a running tool), refetched on refresh.
    public var canChange: Bool {
        tool?.status == .running || data["destination"] != nil || data["backupAlert"] != nil
    }
}

/// A tool the agent ran, as a readable row: a short description, never the raw command first.
public struct ToolActivity: Sendable, Equatable {
    public enum Status: String, Sendable { case running, completed, failed, interrupted }
    public var id: String
    public var stepId: String?
    public var description: String
    public var kind: String
    public var name: String
    public var input: String
    public var status: Status
    public var durationMs: Double?
    public var output: String

    init?(event: AgentEvent) {
        if let tool = event.data["tool"], let name = tool["name"]?.string, let rawStatus = tool["status"]?.string {
            id = tool["id"]?.string ?? "tool-\(event.seq)"
            stepId = tool["stepId"]?.string ?? event.data["stepId"]?.string
            kind = tool["kind"]?.string ?? "other"
            self.name = name
            input = tool["input"]?.string ?? tool["label"]?.string ?? ""
            status = Status(rawValue: rawStatus) ?? .completed
            durationMs = tool["durationMs"]?.double
            output = tool["output"]?.string ?? ""
            description = ToolActivity.describe(
                given: tool["description"]?.string, kind: kind, name: name, input: input)
        } else if event.kind == "command", let command = event.data["command"]?.string {
            id = "legacy-\(event.seq)"
            stepId = nil
            kind = "command"
            name = "bash"
            input = command
            status = .completed
            durationMs = nil
            output = ""
            description = "Run a command"
        } else {
            return nil
        }
    }

    public init(
        id: String, description: String, kind: String = "other", name: String = "tool", input: String = "",
        status: Status = .completed, durationMs: Double? = nil, stepId: String? = nil
    ) {
        self.id = id
        self.stepId = stepId
        self.description = description
        self.kind = kind
        self.name = name
        self.input = input
        self.status = status
        self.durationMs = durationMs
        self.output = ""
    }

    /// The web's toolDescription: the agent's own short description, else a plain guess.
    static func describe(given: String?, kind: String, name: String, input: String) -> String {
        if let given = given?.trimmingCharacters(in: .whitespacesAndNewlines), !given.isEmpty {
            return given.prefix(1).uppercased() + given.dropFirst()
        }
        if kind == "browse" || name.contains("browser") || name.contains("screenshot") { return "Check the app in the browser" }
        if kind == "start" || name == "start_app" { return "Start the app service" }
        if kind == "read" || name == "read" { return "Read the file" }
        if kind == "edit" || ["edit", "write", "patch"].contains(where: name.contains) { return "Update the file" }
        if input.contains("install") || input.contains("npm ci") { return "Install dependencies" }
        let words = Set(input.split(whereSeparator: { $0 == " " || $0 == "\n" }).map(String.init))
        if !words.isDisjoint(with: ["test", "typecheck", "lint", "check"]) { return "Run the checks" }
        return name == "bash" || kind == "command" ? "Run a command" : "Run the tool"
    }

    /// A short detail under the description: the file, URL or command.
    public var detail: String {
        if kind == "command" || name == "bash" { return input }
        if let data = input.data(using: .utf8),
            let object = try? JSONDecoder().decode(JSONValue.self, from: data),
            let value = object["path"]?.string ?? object["command"]?.string ?? object["url"]?.string
        {
            return value
        }
        return input
    }

    public var durationLabel: String? {
        guard let ms = durationMs else { return nil }
        if ms < 1000 { return "\(Int(ms)) ms" }
        return ms < 10_000 ? String(format: "%.1f s", ms / 1000) : "\(Int(ms / 1000)) s"
    }
}
