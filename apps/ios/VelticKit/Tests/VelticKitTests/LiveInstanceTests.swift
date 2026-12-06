import Foundation
import Testing
@testable import VelticKit

/// Reads a real instance through the app's own client. Runs only when VELTIC_LIVE_URL and
/// VELTIC_LIVE_TOKEN (a device-flow session token) are set; it never changes anything.
@Suite("Live instance (read only)", .enabled(if: LiveInstance.configured))
struct LiveInstanceTests {
    let api = LiveInstance.api()

    @Test func meProjectsAndHome() async throws {
        let me = try await api.me()
        #expect(!me.name.isEmpty)
        #expect(!(me.projects ?? []).isEmpty)
        let projects = try await api.projects()
        #expect(projects.count == me.projects?.count)
        let home = try await api.home()
        #expect(home.needsYou == home.needsYou.ordered())
        for need in home.needsYou where need.kind == .question {
            #expect(need.seq != nil)
            #expect(need.agent != nil)
        }
        _ = try await api.overview()
        _ = try await api.agentDefaults()
    }

    @Test func everyWorkspaceAndItsConversation() async throws {
        let workspaces = try await api.workspaces(projectId: nil)
        #expect(!workspaces.isEmpty)
        for workspace in workspaces {
            let full = try await api.workspace(id: workspace.id)
            #expect(full.id == workspace.id)
            let events = try await api.allEvents(workspaceId: workspace.id)
            _ = Timeline.build(events: events, workspace: full)
            _ = try await api.changes(workspaceId: workspace.id)
        }
    }

    @Test func boards() async throws {
        for project in try await api.projects() {
            _ = try await api.tasks(projectId: project.id)
            _ = try await api.taskAgents(projectId: project.id)
            _ = try await api.repositories(projectId: project.id)
        }
    }

    @Test func accountStreamStartsWithReady() async throws {
        var first: ServerSentEvent?
        for try await event in api.liveEvents(scope: .account, lastEventId: nil) where !event.isComment {
            first = event
            break
        }
        let frame = try JSONDecoder().decode(ScopeEvent.self, from: Data(try #require(first).data.utf8))
        #expect(first?.event == "change")
        #expect(frame.topic == "ready")
    }
}

enum LiveInstance {
    static let environment = ProcessInfo.processInfo.environment
    static var configured: Bool { environment["VELTIC_LIVE_URL"] != nil && environment["VELTIC_LIVE_TOKEN"] != nil }

    static func api() -> HTTPVelticAPI {
        let url = URL(string: environment["VELTIC_LIVE_URL"] ?? "http://localhost:9561")!
        let token = environment["VELTIC_LIVE_TOKEN"] ?? ""
        return HTTPVelticAPI(instance: url, token: { token })
    }
}
