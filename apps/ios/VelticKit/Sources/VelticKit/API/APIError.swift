import Foundation

/// Every failure the app can show, in plain words. A 401 signs you out; 409 and 412 refresh
/// and explain; nothing pending is ever shown as done.
public enum APIError: Error, Sendable, Equatable {
    case offline
    case unauthorized
    case stale(String)
    case conflict(String)
    case limit(String)
    case notFound(String)
    case invalid(String)
    case server(status: Int, message: String)
    case decoding(String)
    case cancelled

    public var message: String {
        switch self {
        case .offline:
            "You're offline. Nothing was sent. Showing what was loaded last."
        case .unauthorized:
            "Your session ended. Sign in again to continue."
        case .stale:
            "This changed since you opened it. The latest is shown now; check it and try again."
        case .conflict:
            "Another action on this is still finishing. The latest is shown now; try again in a moment."
        case .limit(let message):
            message.isEmpty ? "This would go over a spending limit. Raise the limit on the web, or leave it paused." : message
        case .notFound:
            "This isn't available anymore. It may have been removed, or it isn't shared with you."
        case .invalid(let message):
            message.isEmpty ? "Veltic couldn't accept that. Check it and try again." : message
        case .server(let status, _):
            "Veltic couldn't do that right now (error \(status)). Try again in a moment."
        case .decoding:
            "Veltic sent something this version of the app can't read. Update the app or open the web."
        case .cancelled:
            "Cancelled."
        }
    }

    /// Conflicts mean the screen should refetch before you decide again.
    public var needsRefresh: Bool {
        switch self {
        case .stale, .conflict, .notFound: true
        default: false
        }
    }

    public var isOffline: Bool { self == .offline }

    public var isNotFound: Bool {
        if case .notFound = self { return true }
        return false
    }

    /// Builds an error from a non-2xx response: the /v1 body `{error: {code, message}}`,
    /// Better Auth's `{error, error_description}`, or a bare Fastify error.
    public static func from(status: Int, body: Data) -> APIError {
        let json = try? JSONDecoder().decode(JSONValue.self, from: body)
        let code = json?["error"]?["code"]?.string ?? json?["code"]?.string ?? json?["error"]?.string ?? ""
        let message =
            json?["error"]?["message"]?.string ?? json?["error_description"]?.string ?? json?["message"]?.string ?? ""
        switch (status, code) {
        case (401, _), (_, "UNAUTHORIZED"): return .unauthorized
        case (412, _), (_, "STALE_REVISION"): return .stale(message)
        case (409, _), (_, "IN_PROGRESS"): return .conflict(message)
        case (402, _), (_, "LIMIT_REACHED"), (_, "PAYMENT_REQUIRED"): return .limit(message)
        case (404, _), (_, "NOT_FOUND"): return .notFound(message)
        case (_, "IDEMPOTENCY_MISMATCH"):
            // The same decision was already sent against an older state: refresh, don't resend.
            return .conflict(message)
        case (400, _), (422, _): return .invalid(message)
        default: return .server(status: status, message: message)
        }
    }

    public static func from(_ error: any Error) -> APIError {
        if let error = error as? APIError { return error }
        if error is CancellationError { return .cancelled }
        if let error = error as? URLError {
            switch error.code {
            case .cancelled: return .cancelled
            case .notConnectedToInternet, .networkConnectionLost, .cannotFindHost, .cannotConnectToHost,
                .timedOut, .dataNotAllowed, .internationalRoamingOff, .dnsLookupFailed, .secureConnectionFailed:
                return .offline
            default: return .server(status: 0, message: error.localizedDescription)
            }
        }
        if error is DecodingError { return .decoding(String(describing: error)) }
        return .server(status: 0, message: String(describing: error))
    }
}
