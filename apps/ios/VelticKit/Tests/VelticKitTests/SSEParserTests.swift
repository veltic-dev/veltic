import Foundation
import Testing
@testable import VelticKit

@Suite("Server-sent events")
struct SSEParserTests {
    @Test func changeFrame() {
        var parser = SSEParser()
        let events = parser.consume(": connected\n\nid: 42\nevent: change\ndata: {\"cursor\":\"42\",\"topic\":\"workspaces\",\"sourceSeq\":\"7\"}\n\n")
        #expect(events.count == 2)
        #expect(events[0].isComment)
        #expect(events[0].data == "connected")
        #expect(events[1].id == "42")
        #expect(events[1].event == "change")
        let frame = try? JSONDecoder().decode(ScopeEvent.self, from: Data(events[1].data.utf8))
        #expect(frame == ScopeEvent(cursor: "42", topic: "workspaces", sourceSeq: "7"))
    }

    @Test func multiLineDataAndDefaults() {
        var parser = SSEParser()
        let events = parser.consume("data: first\ndata:second\ndata\n\n")
        #expect(events == [ServerSentEvent(id: nil, event: "message", data: "first\nsecond\n")])
    }

    @Test func crlfAndCrLineEndings() {
        var parser = SSEParser()
        let crlf = parser.consume("id: 1\r\nevent: change\r\ndata: a\r\n\r\n")
        let cr = parser.consume("id: 2\rdata: b\r\r")
        #expect(crlf == [ServerSentEvent(id: "1", event: "change", data: "a")])
        #expect(cr == [ServerSentEvent(id: "2", event: "message", data: "b")])
    }

    @Test func splitAcrossChunksMatchesWhole() {
        let stream = "id: 9\nevent: change\ndata: {\"cursor\":\"9\",\"topic\":\"tasks\",\"sourceSeq\":null}\n\n: heartbeat\n\nevent: revoked\ndata: {\"code\":\"NOT_FOUND\"}\n\n"
        var whole = SSEParser()
        let expected = whole.consume(stream)
        var bytewise = SSEParser()
        var collected: [ServerSentEvent] = []
        for byte in stream.utf8 { collected += bytewise.consume(byte) }
        #expect(collected == expected)
        #expect(collected.map(\.event) == ["change", ":", "revoked"])
        #expect(collected[2].id == "9")
    }

    @Test func lastEventIdPersistsAndRetryParses() {
        var parser = SSEParser()
        let events = parser.consume("id: 5\nretry: 3000\ndata: x\n\ndata: y\n\nretry: soon\ndata: z\n\n")
        #expect(events.map(\.id) == ["5", "5", "5"])
        #expect(events.map(\.retry) == [3000, nil, nil])
    }

    @Test func unterminatedEventIsDropped() {
        var parser = SSEParser()
        #expect(parser.consume("data: half").isEmpty)
        #expect(parser.finish().isEmpty)
        #expect(parser.consume("\n\n").isEmpty)
    }

    @Test func emptyDataIsNotDispatched() {
        var parser = SSEParser()
        #expect(parser.consume("event: change\n\n").isEmpty)
        #expect(parser.consume("data:\n\n") == [ServerSentEvent(event: "message", data: "")])
    }

    @MainActor
    @Test func feedMapsFramesAndRemembersTheCursor() {
        let feed = LiveFeed(api: MockAPI(latency: .zero), scope: .account)
        func change(_ cursor: String, _ topic: String) -> ServerSentEvent {
            ServerSentEvent(id: cursor, event: "change", data: #"{"cursor":"\#(cursor)","topic":"\#(topic)","sourceSeq":null}"#)
        }
        #expect(feed.handle(change("10", "ready")) == .ready)
        #expect(feed.lastEventId == "10")
        #expect(feed.handle(change("11", "agent_events")) == .changed(topic: "agent_events"))
        #expect(feed.handle(change("90", "resync")) == .resync)
        #expect(feed.lastEventId == "90")
        #expect(feed.handle(.comment("heartbeat")) == nil)
        #expect(feed.lastEventId == "90")
        #expect(feed.handle(ServerSentEvent(event: "revoked", data: #"{"code":"NOT_FOUND"}"#)) == .revoked)
    }

    @Test func eventScopes() {
        #expect(EventScope.account.query == [URLQueryItem(name: "scope", value: "account")])
        #expect(EventScope.workspace("w1").query.map(\.value) == ["workspace", "w1"])
        #expect(EventScope.project("p1").query.map(\.name) == ["scope", "projectId"])
    }
}
