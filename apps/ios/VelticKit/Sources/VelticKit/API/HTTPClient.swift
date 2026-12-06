import Foundation

/// Sends APIRequests to one instance with the stored bearer token.
public final class HTTPClient: Sendable {
    public let baseURL: URL
    private let session: URLSession
    private let token: @Sendable () -> String?

    public init(baseURL: URL, session: URLSession = .shared, token: @escaping @Sendable () -> String?) {
        self.baseURL = baseURL
        self.session = session
        self.token = token
    }

    public func urlRequest(_ request: APIRequest, timeout: TimeInterval = 30) -> URLRequest {
        request.urlRequest(baseURL: baseURL, token: token(), timeout: timeout)
    }

    /// The body and status of any response; only transport failures throw.
    public func response(_ request: APIRequest) async throws -> (Data, Int) {
        do {
            let (data, response) = try await session.data(for: urlRequest(request))
            return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch {
            throw APIError.from(error)
        }
    }

    /// The raw response body of a successful call; non-2xx statuses throw an APIError.
    public func data(_ request: APIRequest) async throws -> Data {
        let (data, status) = try await response(request)
        guard (200..<300).contains(status) else { throw APIError.from(status: status, body: data) }
        return data
    }

    public func send<T: Decodable>(_ request: APIRequest, as type: T.Type = T.self) async throws -> T {
        let data = try await data(request)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }

    /// Opens a server-sent event stream and yields parsed events until it ends.
    public func events(_ request: APIRequest) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        let urlRequest = urlRequest(request, timeout: 75)
        let session = self.session
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await session.bytes(for: urlRequest)
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    guard (200..<300).contains(status) else {
                        var body = Data()
                        for try await byte in bytes.prefix(4096) { body.append(byte) }
                        throw APIError.from(status: status, body: body)
                    }
                    var parser = SSEParser()
                    for try await byte in bytes {
                        for event in parser.consume(byte) { continuation.yield(event) }
                    }
                    for event in parser.finish() { continuation.yield(event) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: APIError.from(error))
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
