import Foundation

/// One HTTP call to the instance. Building the URLRequest is pure, so tests can check the
/// headers every mutation must carry: a bearer token, an Idempotency-Key and, where the
/// state is versioned, If-Match with the revision the screen last saw.
public struct APIRequest: Sendable, Equatable {
    public enum Method: String, Sendable { case get = "GET", post = "POST" }

    public var method: Method
    public var path: String
    public var query: [URLQueryItem]
    public var body: Data?
    public var idempotencyKey: String?
    public var ifMatch: Int?
    public var lastEventId: String?
    public var accept: String
    public var authenticated: Bool

    public init(
        _ method: Method, _ path: String, query: [URLQueryItem] = [], body: Data? = nil, idempotencyKey: String? = nil,
        ifMatch: Int? = nil, lastEventId: String? = nil, accept: String = "application/json", authenticated: Bool = true
    ) {
        self.method = method
        self.path = path
        self.query = query
        self.body = body
        self.idempotencyKey = idempotencyKey
        self.ifMatch = ifMatch
        self.lastEventId = lastEventId
        self.accept = accept
        self.authenticated = authenticated
    }

    public static func get(_ path: String, query: [URLQueryItem] = []) -> APIRequest {
        APIRequest(.get, path, query: query)
    }

    /// A /v1 mutation: always a JSON body (at least `{}`) and an idempotency key.
    public static func mutation(_ path: String, body: [String: JSONValue] = [:], key: String, ifMatch: Int? = nil) -> APIRequest {
        let data = (try? JSONEncoder.sorted.encode(JSONValue.object(body))) ?? Data("{}".utf8)
        return APIRequest(.post, path, body: data, idempotencyKey: key, ifMatch: ifMatch)
    }

    public static let userAgent: String = {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "0"
        let build = info?["CFBundleVersion"] as? String ?? "0"
        return "VelticCompanion/\(version) (\(build); iOS)"
    }()

    public func urlRequest(baseURL: URL, token: String?, timeout: TimeInterval = 30) -> URLRequest {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) ?? URLComponents()
        let basePath = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        components.path = basePath + path
        components.queryItems = query.isEmpty ? nil : query
        var request = URLRequest(url: components.url ?? baseURL, timeoutInterval: timeout)
        request.httpMethod = method.rawValue
        request.setValue(accept, forHTTPHeaderField: "Accept")
        request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
        if authenticated, let token, !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let idempotencyKey { request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key") }
        if let ifMatch { request.setValue(String(ifMatch), forHTTPHeaderField: "If-Match") }
        if let lastEventId { request.setValue(lastEventId, forHTTPHeaderField: "Last-Event-ID") }
        if accept == "text/event-stream" { request.setValue("no-cache", forHTTPHeaderField: "Cache-Control") }
        return request
    }
}

/// Idempotency keys: one per decision. A retry of the same decision reuses its key, so a lost
/// response can never apply the decision twice; a different decision gets a new key.
public enum IdempotencyKey {
    public static func fresh() -> String { UUID().uuidString.lowercased() }

    /// A stable key for a decision that is identified by its content, such as answering
    /// question 42 of an agent with "Reject the import".
    public static func derived(_ parts: String...) -> String {
        "ios-" + parts.map { fnv1a($0) }.joined(separator: "-")
    }

    static func fnv1a(_ text: String) -> String {
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in text.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x0000_0100_0000_01b3
        }
        return String(hash, radix: 16)
    }
}

/// Holds the key for one intent until it succeeds: the same action with the same details
/// retries with the same key; changing the details starts a new intent.
public struct PendingIntent: Sendable {
    private var signature: String?
    private var key: String?

    public init() {}

    public mutating func key(for signature: String) -> String {
        if signature == self.signature, let key { return key }
        let key = IdempotencyKey.fresh()
        self.signature = signature
        self.key = key
        return key
    }

    public mutating func succeeded() {
        signature = nil
        key = nil
    }
}
