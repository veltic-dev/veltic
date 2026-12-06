import Foundation

/// The signed-in developer (GET /v1/me): who they are, the organization the phone was
/// approved for, and their projects.
public struct Me: Codable, Sendable, Equatable {
    public var userId: String
    public var name: String
    public var email: String
    public var accountId: String
    public var accountName: String
    public var accountSlug: String?
    public var role: String?
    public var guest: Bool?
    public var prefs: JSONValue?
    public var prefsRevision: Int?
    public var projects: [ProjectRef]?
    public var runtime: Runtime?

    public init(
        userId: String, name: String, email: String, accountId: String, accountName: String,
        accountSlug: String? = nil, role: String? = nil, guest: Bool? = nil, prefs: JSONValue? = nil,
        prefsRevision: Int? = nil, projects: [ProjectRef]? = nil, runtime: Runtime? = nil
    ) {
        self.userId = userId
        self.name = name
        self.email = email
        self.accountId = accountId
        self.accountName = accountName
        self.accountSlug = accountSlug
        self.role = role
        self.guest = guest
        self.prefs = prefs
        self.prefsRevision = prefsRevision
        self.projects = projects
        self.runtime = runtime
    }

    /// Your saved default model, if any (prefs.aiDefault).
    public var aiDefault: (source: String, model: String)? {
        guard let source = prefs?["aiDefault"]?["source"]?.string,
            let model = prefs?["aiDefault"]?["model"]?.string
        else { return nil }
        return (source, model)
    }

    public var roleLabel: String {
        switch role {
        case "owner": "Owner"
        case "admin": "Admin"
        case "billing": "Billing admin"
        case .some(let value): value.capitalized
        case .none: "Member"
        }
    }
}

/// What the server actually runs: mock or live, and the model it serves for Veltic AI.
public struct Runtime: Codable, Sendable, Equatable {
    public var mode: String
    public var codingTools: [String]?
    public var model: String?
    public var inputPrice: Double?
    public var outputPrice: Double?

    public init(mode: String, codingTools: [String]? = nil, model: String? = nil) {
        self.mode = mode
        self.codingTools = codingTools
        self.model = model
    }
}

/// A project as Home and /v1/me name it: enough for a mark and a label.
public struct ProjectRef: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var mark: String?
    public var color: String?
    public var key: String?

    public init(id: String, name: String, mark: String? = nil, color: String? = nil, key: String? = nil) {
        self.id = id
        self.name = name
        self.mark = mark
        self.color = color
        self.key = key
    }

    public var initial: String {
        let mark = (mark ?? "").trimmingCharacters(in: .whitespaces)
        if !mark.isEmpty, mark.count <= 2 { return mark }
        return String(name.prefix(1)).uppercased()
    }
}

/// A session listed by /v1/me/sessions.
public struct SignedSession: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    public var current: Bool
    public var revision: Int
}
