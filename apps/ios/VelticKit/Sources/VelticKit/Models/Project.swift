import Foundation

/// A project you are a member of (GET /v1/projects).
public struct Project: Codable, Sendable, Equatable, Identifiable, Hashable {
    public var id: String
    public var name: String
    public var key: String?
    public var slug: String?
    public var description: String?
    public var mark: String?
    public var color: String?
    public var settings: JSONValue?
    public var memberIds: [String]?
    public var revision: Int?

    public init(
        id: String, name: String, key: String? = nil, description: String? = nil, mark: String? = nil,
        color: String? = nil, settings: JSONValue? = nil, memberIds: [String]? = nil, revision: Int? = 0
    ) {
        self.id = id
        self.name = name
        self.key = key
        self.description = description
        self.mark = mark
        self.color = color
        self.settings = settings
        self.memberIds = memberIds
        self.revision = revision
    }

    public var ref: ProjectRef { ProjectRef(id: id, name: name, mark: mark, color: color, key: key) }

    /// "Shared with you and 2 others" or "Private to you".
    public var sharing: String {
        let others = max(0, (memberIds?.count ?? 1) - 1)
        if others == 0 { return "Only you" }
        return "Shared with you and \(Format.count(others, "other"))"
    }

    /// The project's own agent defaults, overriding the organization's one by one.
    public var agentDefaults: AgentDefaults.Override {
        let value = settings?["agentDefaults"]
        return AgentDefaults.Override(model: value?["model"]?.string, limit: value?["limit"]?.double)
    }
}

/// A repository in a project (GET /v1/projects/:id/repositories); the start sheet needs ids.
public struct Repository: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var projectId: String?
    public var slug: String
    public var name: String

    public init(id: String, projectId: String? = nil, slug: String, name: String) {
        self.id = id
        self.projectId = projectId
        self.slug = slug
        self.name = name
    }
}

/// The organization's defaults for new agents (GET /v1/organization/policy).
public struct AgentDefaults: Codable, Sendable, Equatable {
    public var model: String
    public var limit: Double
    public var mode: String?

    public init(model: String = "GPT-6 Astra", limit: Double = 10, mode: String? = "build") {
        self.model = model
        self.limit = limit
        self.mode = mode
    }

    public struct Override: Sendable, Equatable {
        public var model: String?
        public var limit: Double?
    }

    public func applying(_ project: Override) -> AgentDefaults {
        AgentDefaults(model: project.model ?? model, limit: project.limit ?? limit, mode: mode)
    }
}

public struct OrgPolicy: Codable, Sendable, Equatable {
    public var defaults: AgentDefaults
}

/// Per project: how many repositories and open tasks it has (GET /v1/overview).
public struct ProjectOverview: Codable, Sendable, Equatable {
    public var projectId: String
    public var repositories: Int
    public var openTasks: Int

    public init(projectId: String, repositories: Int, openTasks: Int) {
        self.projectId = projectId
        self.repositories = repositories
        self.openTasks = openTasks
    }
}
