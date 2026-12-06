import Foundation

/// One Ask Veltic question (POST /ask/chat, which streams AG-UI events as SSE).
public struct AskRequest: Sendable, Equatable {
    public var question: String
    public var projectId: String?
    public var history: [(q: String, a: String)]
    public var threadId: String
    public var runId: String

    public init(question: String, projectId: String?, history: [(q: String, a: String)], threadId: String, runId: String = UUID().uuidString.lowercased()) {
        self.question = question
        self.projectId = projectId
        self.history = history
        self.threadId = threadId
        self.runId = runId
    }

    public static func == (a: AskRequest, b: AskRequest) -> Bool {
        a.question == b.question && a.projectId == b.projectId && a.threadId == b.threadId && a.runId == b.runId
            && a.history.map(\.q) == b.history.map(\.q) && a.history.map(\.a) == b.history.map(\.a)
    }

    /// The body the server parses with askChatInput: the question is the last user message.
    func body() throws -> Data {
        let history: [JSONValue] = history.suffix(4).map {
            ["q": .string(String($0.q.prefix(400))), "a": .string(String($0.a.prefix(4000)))]
        }
        let body: JSONValue = [
            "threadId": .string(threadId),
            "runId": .string(runId),
            "messages": [["role": "user", "content": .string(String(question.prefix(400)))]],
            "forwardedProps": ["projectId": projectId.map(JSONValue.string) ?? .null, "history": .array(history)],
        ]
        return try JSONEncoder.sorted.encode(body)
    }
}

/// What the Ask stream says.
public enum AskEvent: Sendable, Equatable {
    case text(String)
    case reply(AskReply)
    case finished
    case failed(String)

    /// Maps one SSE data payload (an AG-UI event) to an Ask event.
    public static func parse(_ data: String) -> AskEvent? {
        guard data != "[DONE]", let json = try? JSONDecoder().decode(JSONValue.self, from: Data(data.utf8)) else { return nil }
        switch json["type"]?.string {
        case "TEXT_MESSAGE_CONTENT":
            return json["delta"]?.string.map(AskEvent.text)
        case "CUSTOM" where json["name"]?.string == "ask.reply":
            guard let value = json["value"],
                let data = try? JSONEncoder().encode(value),
                let reply = try? JSONDecoder().decode(AskReply.self, from: data)
            else { return .failed("Ask sent an answer this version can't read.") }
            return .reply(reply)
        case "RUN_FINISHED":
            return .finished
        case "RUN_ERROR":
            return .failed(json["message"]?.string ?? "Ask couldn't finish the answer.")
        default:
            return nil
        }
    }
}

public struct AskRef: Codable, Sendable, Equatable {
    public var kind: String
    public var id: String
    public var label: String
    public var status: String?
    public var projectId: String
    public var key: String?

    public init(kind: String, id: String, label: String, status: String? = nil, projectId: String, key: String? = nil) {
        self.kind = kind
        self.id = id
        self.label = label
        self.status = status
        self.projectId = projectId
        self.key = key
    }
}

public struct AskFollowup: Codable, Sendable, Equatable, Hashable {
    public var label: String
    public var q: String
    public var agentId: String?

    public init(label: String, q: String, agentId: String? = nil) {
        self.label = label
        self.q = q
        self.agentId = agentId
    }
}

public struct AskHandoff: Codable, Sendable, Equatable {
    public var title: String
    public var body: String
    public var button: String
    public var link: JSONValue
}

/// A change Ask prepared. Nothing runs until you approve it.
public enum AskPlan: Sendable, Equatable {
    case start(id: String, input: StartAgentInput)
    case instruct(id: String, workspaceId: String, agentName: String, text: String, queue: Bool)
    case answer(id: String, workspaceId: String, agentName: String, seq: Int, question: String, answer: String)
    case pause(id: String, workspaceId: String, agentName: String, revision: Int)
    case resume(id: String, workspaceId: String, agentName: String, revision: Int)
    case move(id: String, taskId: String, projectId: String, from: TaskStatus, to: TaskStatus, revision: Int)

    public var id: String {
        switch self {
        case .start(let id, _), .instruct(let id, _, _, _, _), .answer(let id, _, _, _, _, _), .pause(let id, _, _, _),
            .resume(let id, _, _, _), .move(let id, _, _, _, _, _):
            id
        }
    }

    public var title: String {
        switch self {
        case .start: "Start an agent"
        case .instruct: "Instruct an agent"
        case .answer: "Answer a question"
        case .pause: "Pause an agent"
        case .resume: "Resume an agent"
        case .move: "Move a task"
        }
    }

    public var action: String {
        switch self {
        case .start: "Start agent"
        case .instruct(_, _, _, _, let queue): queue ? "Queue instruction" : "Send instruction"
        case .answer: "Send answer"
        case .pause: "Pause agent"
        case .resume: "Resume agent"
        case .move: "Move task"
        }
    }

    /// The plan's facts as label and value rows.
    public var rows: [(String, String)] {
        switch self {
        case .start(_, let input):
            [("Agent", input.name), ("Model", input.model), ("Runs on", "Veltic Cloud"), ("Spending limit", Format.money(input.limit))]
        case .instruct(_, _, let agent, let text, let queue):
            [("Agent", agent), ("Instruction", text), ("Delivery", queue ? "Waits in its queue" : "Sent now")]
        case .answer(_, _, let agent, _, let question, let answer):
            [("Agent", agent), ("Question", question), ("Answer", answer)]
        case .pause(_, _, let agent, _): [("Agent", agent), ("Effect", "Model calls stop. App processes keep running.")]
        case .resume(_, _, let agent, _): [("Agent", agent), ("Effect", "Continues within its spending limit.")]
        case .move(_, _, _, let from, let to, _): [("From", from.label), ("To", to.label)]
        }
    }
}

extension AskPlan: Decodable {
    public init(from decoder: Decoder) throws {
        let json = try JSONValue(from: decoder)
        func string(_ key: String) throws -> String {
            guard let value = json[key]?.string else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Missing \(key)"))
            }
            return value
        }
        let id = try string("id")
        switch json["kind"]?.string {
        case "start":
            self = .start(id: id, input: StartAgentInput(
                projectId: try string("projectId"), taskId: json["taskId"]?.string, name: try string("name"),
                prompt: try string("prompt"), source: try string("source"), model: try string("model"),
                repoIds: json["repoIds"]?.strings ?? [], limit: json["limit"]?.double ?? 10,
                target: json["target"]?.string ?? "managed"))
        case "instruct":
            self = .instruct(
                id: id, workspaceId: try string("workspaceId"), agentName: try string("agentName"), text: try string("text"),
                queue: json["deliver"]?.string == "queue")
        case "answer":
            self = .answer(
                id: id, workspaceId: try string("workspaceId"), agentName: try string("agentName"),
                seq: json["seq"]?.int ?? 0, question: try string("question"), answer: try string("answer"))
        case "pause", "resume":
            let workspaceId = try string("workspaceId")
            let agent = try string("agentName")
            let revision = json["revision"]?.int ?? 0
            self = json["kind"]?.string == "pause"
                ? .pause(id: id, workspaceId: workspaceId, agentName: agent, revision: revision)
                : .resume(id: id, workspaceId: workspaceId, agentName: agent, revision: revision)
        case "move":
            self = .move(
                id: id, taskId: try string("taskId"), projectId: try string("projectId"),
                from: TaskStatus(rawValue: try string("from")) ?? .unknown, to: TaskStatus(rawValue: try string("to")) ?? .unknown,
                revision: json["revision"]?.int ?? 0)
        default:
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Unknown plan"))
        }
    }
}

/// The final answer: its text (with [agent:x] tokens), the refs those tokens name,
/// follow-up questions, and at most one plan or handoff.
public struct AskReply: Decodable, Sendable, Equatable {
    public var text: String
    public var refs: [String: AskRef]
    public var followups: [AskFollowup]
    public var plan: AskPlan?
    public var handoff: AskHandoff?
    public var live: Bool

    enum CodingKeys: String, CodingKey { case text, refs, followups, plan, handoff, live }

    public init(text: String, refs: [String: AskRef] = [:], followups: [AskFollowup] = [], plan: AskPlan? = nil, handoff: AskHandoff? = nil, live: Bool = false) {
        self.text = text
        self.refs = refs
        self.followups = followups
        self.plan = plan
        self.handoff = handoff
        self.live = live
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = try c.decode(String.self, forKey: .text)
        refs = (try? c.decode([String: AskRef].self, forKey: .refs)) ?? [:]
        followups = (try? c.decode([AskFollowup].self, forKey: .followups)) ?? []
        plan = try? c.decodeIfPresent(AskPlan.self, forKey: .plan)
        handoff = try? c.decodeIfPresent(AskHandoff.self, forKey: .handoff)
        live = (try? c.decode(Bool.self, forKey: .live)) ?? false
    }

    /// The text split into plain runs, **bold** runs and ref tokens.
    public enum Piece: Sendable, Equatable {
        case text(String)
        case bold(String)
        case ref(AskRef)
    }

    public var pieces: [Piece] {
        let pattern = /(\[(?:agent|task|project):[A-Za-z0-9_-]+\]|\*\*[^*]+\*\*)/
        var result: [Piece] = []
        var rest = Substring(text)
        while let match = rest.firstMatch(of: pattern) {
            if match.range.lowerBound > rest.startIndex { result.append(.text(String(rest[rest.startIndex..<match.range.lowerBound]))) }
            let token = String(rest[match.range])
            if token.hasPrefix("**") {
                result.append(.bold(String(token.dropFirst(2).dropLast(2))))
            } else if let ref = refs[token] {
                result.append(.ref(ref))
            } else {
                result.append(.text(token.dropFirst().dropLast().split(separator: ":").last.map(String.init) ?? token))
            }
            rest = rest[match.range.upperBound...]
        }
        if !rest.isEmpty { result.append(.text(String(rest))) }
        return result
    }
}
