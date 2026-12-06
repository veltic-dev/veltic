import Foundation

/// One server-sent event. `/v1/events` sends `event: change` frames whose id is the scope's
/// decimal cursor, and `event: revoked` when access ends.
public struct ServerSentEvent: Sendable, Equatable {
    public var id: String?
    public var event: String
    public var data: String
    public var retry: Int?

    public init(id: String? = nil, event: String = "message", data: String, retry: Int? = nil) {
        self.id = id
        self.event = event
        self.data = data
        self.retry = retry
    }

    /// A comment line such as `: heartbeat`, surfaced so the client knows the stream is alive.
    public static func comment(_ text: String) -> ServerSentEvent {
        ServerSentEvent(event: ":", data: text)
    }

    public var isComment: Bool { event == ":" }
}

/// An incremental parser for `text/event-stream` (the WHATWG rules): LF, CR or CRLF line ends,
/// multi-line data, comments, `id` and `retry`. Bytes go in one at a time, because
/// `URLSession.AsyncBytes.lines` drops the blank lines that end an event.
public struct SSEParser: Sendable {
    private var line: [UInt8] = []
    private var lastWasCR = false
    private var eventType = ""
    private var data = ""
    private var hasData = false
    private var lastEventId: String?
    private var retry: Int?

    public init() {}

    public mutating func consume(_ byte: UInt8) -> [ServerSentEvent] {
        if lastWasCR {
            lastWasCR = false
            if byte == 0x0A { return [] }
        }
        switch byte {
        case 0x0D:
            lastWasCR = true
            return endLine()
        case 0x0A:
            return endLine()
        default:
            line.append(byte)
            return []
        }
    }

    public mutating func consume(_ chunk: some Sequence<UInt8>) -> [ServerSentEvent] {
        chunk.flatMap { consume($0) }
    }

    public mutating func consume(_ text: String) -> [ServerSentEvent] {
        consume(Array(text.utf8))
    }

    /// At end of stream an unterminated event is discarded, as the spec requires.
    public mutating func finish() -> [ServerSentEvent] {
        line = []
        reset()
        return []
    }

    private mutating func endLine() -> [ServerSentEvent] {
        let text = String(decoding: line, as: UTF8.self)
        line = []
        if text.isEmpty { return dispatch() }
        if text.hasPrefix(":") {
            let comment = text.dropFirst()
            return [.comment(String(comment.hasPrefix(" ") ? comment.dropFirst() : comment))]
        }
        let field: Substring
        var value: Substring
        if let colon = text.firstIndex(of: ":") {
            field = text[..<colon]
            value = text[text.index(after: colon)...]
            if value.hasPrefix(" ") { value = value.dropFirst() }
        } else {
            field = Substring(text)
            value = ""
        }
        switch field {
        case "event": eventType = String(value)
        case "data":
            data += value + "\n"
            hasData = true
        case "id" where !value.contains("\0"): lastEventId = String(value)
        case "retry": if let ms = Int(value), value.allSatisfy(\.isNumber) { retry = ms }
        default: break
        }
        return []
    }

    private mutating func dispatch() -> [ServerSentEvent] {
        defer { reset() }
        guard hasData else { return [] }
        let payload = data.hasSuffix("\n") ? String(data.dropLast()) : data
        return [ServerSentEvent(id: lastEventId, event: eventType.isEmpty ? "message" : eventType, data: payload, retry: retry)]
    }

    private mutating func reset() {
        eventType = ""
        data = ""
        hasData = false
        retry = nil
    }
}

/// The JSON in a `change` frame.
public struct ScopeEvent: Codable, Sendable, Equatable {
    public var cursor: String
    public var topic: String
    public var sourceSeq: String?
}
