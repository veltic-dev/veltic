import Foundation

/// The body of POST /v1/projects/:projectId/workspaces, the same operation the web uses.
public struct StartAgentInput: Codable, Sendable, Equatable {
    public var projectId: String
    public var taskId: String?
    public var name: String
    public var prompt: String
    public var source: String
    public var model: String
    public var repoIds: [String]
    public var workMode: String
    public var limit: Double
    public var target: String

    public init(
        projectId: String, taskId: String?, name: String, prompt: String, source: String, model: String,
        repoIds: [String], workMode: String = "build", limit: Double, target: String = "managed"
    ) {
        self.projectId = projectId
        self.taskId = taskId
        self.name = name
        self.prompt = prompt
        self.source = source
        self.model = model
        self.repoIds = repoIds
        self.workMode = workMode
        self.limit = limit
        self.target = target
    }

    /// The JSON body: the project id travels in the path.
    func body() throws -> Data {
        var object: [String: JSONValue] = [
            "name": .string(name),
            "prompt": .string(prompt),
            "source": .string(source),
            "model": .string(model),
            "repoIds": .array(repoIds.map { .string($0) }),
            "workMode": .string(workMode),
            "limit": .number(limit),
            "target": .string(target),
        ]
        if let taskId { object["taskId"] = .string(taskId) }
        return try JSONEncoder.sorted.encode(JSONValue.object(object))
    }

    /// A name from the task, else the prompt's first sentence, cut at a word near 48 characters.
    public static func suggestedName(prompt: String, taskTitle: String?) -> String {
        if let taskTitle, !taskTitle.isEmpty { return String(taskTitle.prefix(70)) }
        let sentence = prompt.split(whereSeparator: { ".!?\n".contains($0) }).first.map(String.init) ?? ""
        let trimmed = sentence.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first else { return "New agent" }
        var words: [Substring] = []
        for word in trimmed.split(separator: " ") {
            if (words + [word]).joined(separator: " ").count > 48, !words.isEmpty { break }
            words.append(word)
        }
        let dangling: Set<String> = ["a", "an", "and", "the", "to", "for", "with", "of", "in", "on", "or", "so", "that", "then"]
        while words.count > 1, let last = words.last, dangling.contains(last.lowercased().trimmingCharacters(in: .punctuationCharacters)) {
            words.removeLast()
        }
        let name = words.joined(separator: " ").trimmingCharacters(in: .punctuationCharacters)
        return String((first.uppercased() + name.dropFirst()).prefix(70))
    }
}

extension JSONEncoder {
    static var sorted: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }
}
