import Foundation

/// A board column. Unknown future columns decode as `.unknown` and are not shown.
public enum TaskStatus: String, Codable, Sendable, CaseIterable, Identifiable {
    case todo, doing, review, done, unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskStatus(rawValue: raw) ?? .unknown
    }

    public var id: String { rawValue }
    public static let columns: [TaskStatus] = [.todo, .doing, .review, .done]

    public var label: String {
        switch self {
        case .todo: "To do"
        case .doing: "In progress"
        case .review: "In review"
        case .done: "Done"
        case .unknown: "Other"
        }
    }
}

/// A shared task on a project's board (GET /v1/projects/:id/tasks).
public struct BoardTask: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var projectId: String
    public var key: String
    public var title: String
    public var description: String
    public var status: TaskStatus
    public var priority: String?
    public var assigneeUserId: String?
    public var repos: [String]
    public var revision: Int
    public var updatedAt: String?

    public init(
        id: String, projectId: String, key: String, title: String, description: String = "",
        status: TaskStatus, priority: String? = "normal", assigneeUserId: String? = nil, repos: [String] = [],
        revision: Int = 1, updatedAt: String? = nil
    ) {
        self.id = id
        self.projectId = projectId
        self.key = key
        self.title = title
        self.description = description
        self.status = status
        self.priority = priority
        self.assigneeUserId = assigneeUserId
        self.repos = repos
        self.revision = revision
        self.updatedAt = updatedAt
    }

    public var isHighPriority: Bool { priority == "high" }
}

/// Your own agent on a task, for board rows (GET /v1/projects/:id/my-task-agents).
public struct TaskAgent: Codable, Sendable, Equatable {
    public var workspaceId: String
    public var taskId: String
    public var name: String
    public var status: String
    public var attention: String?
    public var changes: Int
}

/// A snapshot shared for your review (GET /v1/reviews/waiting).
public struct ReviewWaiting: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var projectId: String
    public var taskId: String
    public var taskKey: String
    public var taskTitle: String
    public var authorName: String
    public var files: Int
}

/// Working changes against project main (GET /v1/workspaces/:id/changes).
public struct WorkspaceChanges: Codable, Sendable, Equatable {
    public struct Change: Codable, Sendable, Equatable, Identifiable {
        public var repo: String
        public var file: String
        public var base: String
        public var content: String
        public var deleted: Bool?
        public var message: String?
        public var binary: JSONValue?

        public var id: String { "\(repo)/\(file)" }
        public var isBinary: Bool { binary != nil && binary?.isNull == false }

        public init(repo: String, file: String, base: String, content: String, deleted: Bool? = nil) {
            self.repo = repo
            self.file = file
            self.base = base
            self.content = content
            self.deleted = deleted
        }
    }

    public var changes: [Change]

    public init(changes: [Change]) { self.changes = changes }
}

/// A short-lived link to the workspace's running app on its own preview origin.
public struct LivePreview: Codable, Sendable, Equatable {
    public var url: String?
    public var message: String
}
