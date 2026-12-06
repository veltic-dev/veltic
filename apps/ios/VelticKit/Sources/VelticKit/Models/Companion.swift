import Foundation

/// The phone's Home in one read (GET /v1/companion/home).
public struct CompanionHome: Codable, Sendable, Equatable {
    public var needsYou: [Need]
    public var workingNow: [Working]
    public var brief: Brief
    public var today: [Pin]

    public init(needsYou: [Need], workingNow: [Working], brief: Brief, today: [Pin]) {
        self.needsYou = needsYou
        self.workingNow = workingNow
        self.brief = brief
        self.today = today
    }

    enum CodingKeys: String, CodingKey { case needsYou, workingNow, brief, today }

    /// Lists decode item by item: one item this version can't read doesn't blank Home.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        needsYou = try c.lossy([Need].self, forKey: .needsYou)
        workingNow = try c.lossy([Working].self, forKey: .workingNow)
        brief = (try? c.decode(Brief.self, forKey: .brief)) ?? Brief(newCount: 0, stillOpenCount: 0, items: [])
        today = try c.lossy([Pin].self, forKey: .today)
    }

    public static let empty = CompanionHome(
        needsYou: [], workingNow: [], brief: Brief(newCount: 0, stillOpenCount: 0, items: []), today: [])

    public struct AgentRef: Codable, Sendable, Equatable, Hashable {
        public var id: String
        public var name: String
        public var status: WorkspaceStatus
        public var revision: Int

        public init(id: String, name: String, status: WorkspaceStatus, revision: Int) {
            self.id = id
            self.name = name
            self.status = status
            self.revision = revision
        }
    }

    public struct TaskRef: Codable, Sendable, Equatable, Hashable {
        public var id: String
        public var key: String
        public var title: String

        public init(id: String, key: String, title: String) {
            self.id = id
            self.key = key
            self.title = title
        }
    }

    /// Something only you can decide, ordered question, failure, limit, then review.
    public struct Need: Codable, Sendable, Equatable, Identifiable {
        public enum Kind: String, Codable, Sendable {
            case question, failure, limit, review, other

            public init(from decoder: Decoder) throws {
                let raw = try decoder.singleValueContainer().decode(String.self)
                self = Kind(rawValue: raw) ?? .other
            }

            var order: Int {
                switch self {
                case .question: 0
                case .failure: 1
                case .limit: 2
                case .review: 3
                case .other: 4
                }
            }
        }

        public var kind: Kind
        public var project: ProjectRef
        public var agent: AgentRef?
        public var task: TaskRef?
        public var text: String
        public var options: [String]
        public var seq: Int?
        public var workspaceRevision: Int?
        public var reviewId: String?
        public var requiresSecureInput: Bool

        public init(
            kind: Kind, project: ProjectRef, agent: AgentRef? = nil, task: TaskRef? = nil, text: String,
            options: [String] = [], seq: Int? = nil, workspaceRevision: Int? = nil, reviewId: String? = nil,
            requiresSecureInput: Bool = false
        ) {
            self.kind = kind
            self.project = project
            self.agent = agent
            self.task = task
            self.text = text
            self.options = options
            self.seq = seq
            self.workspaceRevision = workspaceRevision
            self.reviewId = reviewId
            self.requiresSecureInput = requiresSecureInput
        }

        public var id: String {
            switch kind {
            case .question: "q-\(agent?.id ?? "")-\(seq ?? 0)"
            case .review: "r-\(reviewId ?? task?.id ?? "")"
            default: "\(kind.rawValue)-\(agent?.id ?? task?.id ?? project.id)"
            }
        }

        public var label: String {
            switch kind {
            case .question: requiresSecureInput ? "Needs keys" : "Needs your answer"
            case .failure: "Needs attention"
            case .limit: "Limit reached"
            case .review: "Review waiting"
            case .other: "Needs you"
            }
        }

        public var title: String {
            if kind == .review, let task { return "Review \(task.key) · \(task.title)" }
            return agent?.name ?? task?.title ?? project.name
        }

        /// Quick answers are offered only for plain questions you can answer safely here.
        public var quickAnswers: [String] {
            kind == .question && !requiresSecureInput && seq != nil ? options : []
        }
    }

    public struct Working: Codable, Sendable, Equatable, Identifiable {
        public var id: String
        public var name: String
        public var status: WorkspaceStatus
        public var revision: Int
        public var project: ProjectRef
        public var currentPlanStep: String?
        public var spend: Double
        public var limit: Double

        public init(
            id: String, name: String, status: WorkspaceStatus, revision: Int, project: ProjectRef,
            currentPlanStep: String?, spend: Double, limit: Double
        ) {
            self.id = id
            self.name = name
            self.status = status
            self.revision = revision
            self.project = project
            self.currentPlanStep = currentPlanStep
            self.spend = spend
            self.limit = limit
        }

        public var fraction: Double { limit > 0 ? min(1, spend / limit) : 1 }
    }

    public struct Brief: Codable, Sendable, Equatable {
        public var newCount: Int
        public var stillOpenCount: Int
        public var items: [BriefItem]

        enum CodingKeys: String, CodingKey { case newCount, stillOpenCount, items }

        public init(newCount: Int, stillOpenCount: Int, items: [BriefItem]) {
            self.newCount = newCount
            self.stillOpenCount = stillOpenCount
            self.items = items
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            newCount = (try? c.decode(Int.self, forKey: .newCount)) ?? 0
            stillOpenCount = (try? c.decode(Int.self, forKey: .stillOpenCount)) ?? 0
            items = try c.lossy([BriefItem].self, forKey: .items)
        }

        public var isEmpty: Bool { newCount == 0 && stillOpenCount == 0 && items.isEmpty }
    }

    /// A Desk finding in the Morning brief.
    public struct BriefItem: Codable, Sendable, Equatable, Identifiable {
        public struct Finding: Codable, Sendable, Equatable {
            public var title: String
            public var problem: String?
            public var severity: String?
        }
        public struct Product: Codable, Sendable, Equatable {
            public var projectId: String?
            public var name: String
        }

        public var id: String
        public var finding: Finding
        public var product: Product
        public var deskName: String?
        public var change: String?

        public init(id: String, title: String, problem: String?, severity: String?, product: String, deskName: String?, change: String? = "new") {
            self.id = id
            self.finding = Finding(title: title, problem: problem, severity: severity)
            self.product = Product(projectId: nil, name: product)
            self.deskName = deskName
            self.change = change
        }

        public var urgent: Bool { finding.severity == "p0" }
    }

    /// A project you pinned to Today, with its facts.
    public struct Pin: Codable, Sendable, Equatable, Identifiable {
        public struct Facts: Codable, Sendable, Equatable {
            public var needsYou: Int
            public var working: Int
            public var waiting: Int
            public var appsRunning: Int
            public var openTasks: Int

            public init(needsYou: Int, working: Int, waiting: Int, appsRunning: Int, openTasks: Int) {
                self.needsYou = needsYou
                self.working = working
                self.waiting = waiting
                self.appsRunning = appsRunning
                self.openTasks = openTasks
            }
        }

        public var project: ProjectRef
        public var facts: Facts
        public var id: String { project.id }

        public init(project: ProjectRef, facts: Facts) {
            self.project = project
            self.facts = facts
        }

        public var summary: String {
            [
                facts.needsYou > 0 ? "\(facts.needsYou) \(facts.needsYou == 1 ? "needs" : "need") you" : nil,
                facts.working > 0 ? "\(facts.working) working" : nil,
                facts.appsRunning > 0 ? Format.count(facts.appsRunning, "app") + " running" : nil,
                Format.count(facts.openTasks, "open task"),
            ].compactMap { $0 }.joined(separator: " · ")
        }
    }
}

extension Array where Element == CompanionHome.Need {
    /// The server's order: question, failure, limit, review; stable within a kind.
    public func ordered() -> [CompanionHome.Need] {
        enumerated().sorted { a, b in
            a.element.kind.order == b.element.kind.order ? a.offset < b.offset : a.element.kind.order < b.element.kind.order
        }.map(\.element)
    }
}

extension KeyedDecodingContainer {
    /// Decodes an array, skipping elements that don't decode. A missing key is an empty list.
    func lossy<T: Decodable>(_ type: [T].Type, forKey key: Key) throws -> [T] {
        guard contains(key), (try? decodeNil(forKey: key)) == false else { return [] }
        var container = try nestedUnkeyedContainer(forKey: key)
        var items: [T] = []
        while !container.isAtEnd {
            if let item = try? container.decode(T.self) {
                items.append(item)
            } else {
                _ = try? container.decode(JSONValue.self)
            }
        }
        return items
    }
}
