import SwiftUI
import VelticKit

enum AppTab: String, CaseIterable {
    case home, agents, projects, you
}

/// Screens pushed inside a tab.
enum Route: Hashable {
    case agent(String, AgentDetailModel.Tab = .progress)
    case board(String, task: String? = nil)
}

struct StartRequest: Identifiable, Equatable {
    enum Mode: Hashable { case start, ask }
    let id = UUID()
    var mode: Mode = .start
    var projectId: String?
    var taskId: String?
    var prompt = ""
}

/// Tab selection, each tab's stack, and the Start sheet. Switching tabs keeps every stack.
@MainActor
@Observable
final class Navigator {
    var tab: AppTab = .home
    var paths: [AppTab: [Route]] = [:]
    var start: StartRequest?

    func path(_ tab: AppTab) -> Binding<[Route]> {
        Binding(get: { self.paths[tab] ?? [] }, set: { self.paths[tab] = $0 })
    }

    func select(_ next: AppTab) {
        if tab == next {
            paths[next] = []
        } else {
            tab = next
        }
    }

    func push(_ route: Route) {
        paths[tab, default: []].append(route)
    }

    func showAgent(_ id: String) {
        tab = .agents
        paths[.agents] = [.agent(id)]
    }

    func startAgent(projectId: String? = nil, taskId: String? = nil, prompt: String = "") {
        start = StartRequest(projectId: projectId, taskId: taskId, prompt: prompt)
    }

    func askVeltic() {
        start = StartRequest(mode: .ask)
    }
}

struct MainView: View {
    let session: Session
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @State private var navigator = Navigator()
    @State private var home: HomeModel
    @State private var agents: AgentsModel
    @State private var projects: ProjectsModel
    @State private var ask: AskModel
    @State private var appliedDemo = false

    init(session: Session) {
        self.session = session
        _home = State(initialValue: HomeModel(session: session))
        _agents = State(initialValue: AgentsModel(session: session))
        _projects = State(initialValue: ProjectsModel(session: session))
        _ask = State(initialValue: AskModel(session: session))
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            switch navigator.tab {
            case .home: tab(.home) { HomeView(model: home) }
            case .agents: tab(.agents) { AgentsView(model: agents) }
            case .projects: tab(.projects) { ProjectsView(model: projects) }
            case .you: tab(.you) { YouView() }
            }
            if !barHidden {
                TabBar(
                    selection: navigator.tab, needsYou: home.needsYou.count, working: agents.workingCount,
                    select: { navigator.select($0) }, start: { navigator.startAgent() }
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.2), value: barHidden)
        .overlay(alignment: .top) { NoticeOverlay() }
        .sheet(item: $navigator.start) { request in
            CenterSheet(request: request, ask: ask) { workspace in
                navigator.start = nil
                Task {
                    try? await Task.sleep(for: .milliseconds(350))
                    navigator.showAgent(workspace.id)
                }
            } open: { route in
                navigator.start = nil
                Task {
                    try? await Task.sleep(for: .milliseconds(350))
                    navigator.push(route)
                }
            }
            .environment(session)
        }
        .environment(navigator)
        // Home and Agents feed the tab bar's badges, so they refresh on every change
        // whichever tab is open.
        .task(id: session.refreshGeneration) {
            async let needs: Void = home.refresh()
            async let working: Void = agents.refresh()
            _ = await (needs, working)
        }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            await session.load()
            session.scheduleRefresh(after: .zero)
            await session.follow()
        }
        .onAppear(perform: applyDemoRoute)
    }

    /// Like hidesBottomBarWhenPushed: pushed screens get the whole height (the agent's
    /// composer sits where the bar was).
    private var barHidden: Bool { !(navigator.paths[navigator.tab] ?? []).isEmpty }

    /// Only the open tab is on screen (and in the accessibility tree). Its data lives in the
    /// models above and its stack in Navigator, so switching back shows it as it was.
    private func tab<Content: View>(_ tab: AppTab, @ViewBuilder content: () -> Content) -> some View {
        NavigationStack(path: navigator.path(tab)) {
            content()
                .safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: TabBar.height) }
                .navigationDestination(for: Route.self) { route in
                    RouteView(route: route)
                }
        }
        .id(tab)
    }

    /// Mock-only: opens the screen named by `-VelticRoute` for screenshots.
    private func applyDemoRoute() {
        guard !appliedDemo, let route = app.demoRoute else { return }
        appliedDemo = true
        switch route {
        case .agents: navigator.tab = .agents
        case .agent, .agentTop: navigator.showAgent(MockData.ID.signin)
        case .agentQuestion: navigator.showAgent(MockData.ID.csv)
        case .changes:
            navigator.tab = .agents
            navigator.paths[.agents] = [.agent(MockData.ID.signin, .changes)]
        case .preview:
            navigator.tab = .agents
            navigator.paths[.agents] = [.agent(MockData.ID.signin, .preview)]
        case .projects: navigator.tab = .projects
        case .board:
            navigator.tab = .projects
            navigator.paths[.projects] = [.board(MockData.ID.lumen)]
        case .task:
            navigator.tab = .projects
            navigator.paths[.projects] = [.board(MockData.ID.lumen, task: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5d23")]
        case .start:
            navigator.startAgent(
                projectId: MockData.ID.lumen,
                prompt: "Add a CSV export for the selected date range and show a toast when the file is ready.")
        case .you: navigator.tab = .you
        case .ask:
            navigator.askVeltic()
            Task {
                try? await Task.sleep(for: .milliseconds(900))
                ask.ask("What needs me?")
            }
        case .home, .homeBrief, .answer, .signin, .signinCode: break
        }
    }
}

struct RouteView: View {
    let route: Route
    @Environment(Session.self) private var session

    var body: some View {
        switch route {
        case .agent(let id, let tab): AgentDetailView(session: session, workspaceId: id, initialTab: tab)
        case .board(let id, let task): BoardView(session: session, projectId: id, initialTask: task)
        }
    }
}

/// The bottom bar: Home, Agents, a raised Start button, Projects and You.
struct TabBar: View {
    /// The bar's height above the home indicator; tab roots reserve it at their bottom.
    static let height: CGFloat = 58
    var selection: AppTab
    var needsYou: Int
    var working: Int
    var select: (AppTab) -> Void
    var start: () -> Void

    var body: some View {
        HStack(alignment: .bottom, spacing: 0) {
            item(.home, "Home", "tray", "tray.fill", badge: needsYou, urgent: true)
            item(.agents, "Agents", "sparkle", "sparkle", badge: working, urgent: false)
            Button(action: start) {
                Image(systemName: "plus")
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(Palette.onPrimary)
                    .frame(width: 58, height: 58)
                    .background(Palette.primary, in: Circle())
                    .overlay(Circle().strokeBorder(.white.opacity(0.08), lineWidth: 1))
                    .shadow(color: .black.opacity(0.28), radius: 10, y: 4)
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity)
            .offset(y: -8)
            .accessibilityLabel("Start an agent")
            item(.projects, "Projects", "square.stack.3d.up", "square.stack.3d.up.fill", badge: 0, urgent: false)
            item(.you, "You", "person.crop.circle", "person.crop.circle.fill", badge: 0, urgent: false)
        }
        .padding(.horizontal, 6)
        .padding(.top, 4)
        .frame(height: Self.height, alignment: .bottom)
        .background {
            Rectangle()
                .fill(.bar)
                .overlay(alignment: .top) { Rectangle().fill(Palette.borderSoft).frame(height: 0.5) }
                .ignoresSafeArea(edges: .bottom)
        }
    }

    private func item(_ tab: AppTab, _ title: String, _ symbol: String, _ selectedSymbol: String, badge: Int, urgent: Bool) -> some View {
        let selected = selection == tab
        return Button {
            select(tab)
        } label: {
            VStack(spacing: 3) {
                Image(systemName: selected ? selectedSymbol : symbol)
                    .font(.system(size: 19, weight: .regular))
                    .frame(width: 54, height: 30)
                    .background(selected ? Palette.accentBg : .clear, in: Capsule())
                    .overlay(alignment: .topTrailing) {
                        if badge > 0 {
                            Text("\(badge)")
                                .font(.caption2.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(urgent ? Palette.onAmber : Palette.text)
                                .padding(.horizontal, 5)
                                .frame(minWidth: 18, minHeight: 18)
                                .background(urgent ? Palette.amber : Palette.raised, in: Capsule())
                                .overlay(Capsule().strokeBorder(urgent ? .clear : Palette.border, lineWidth: 1))
                                .offset(x: 4, y: -4)
                        }
                    }
                Text(title).font(.caption2.weight(selected ? .semibold : .medium))
            }
            .foregroundStyle(selected ? Palette.text : Palette.muted)
            .frame(maxWidth: .infinity, minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(badge > 0 ? "\(title), \(badge) \(urgent ? "need you" : "working")" : title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// The current notice, and an offline line while requests fail.
struct NoticeOverlay: View {
    @Environment(Session.self) private var session
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 8) {
            if session.isOffline {
                Label("You're offline. What you see may be out of date.", systemImage: "wifi.slash")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Palette.amber)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Palette.amberWash, in: Capsule())
                    .overlay(Capsule().strokeBorder(Palette.amberLine, lineWidth: 1))
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
            if let notice = session.notice {
                NoticeView(notice: notice) {
                    if session.notice?.id == notice.id { session.notice = nil }
                }
                    .id(notice.id)
                    .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
        }
        .padding(.horizontal, 16)
        // Below the navigation bar's buttons, so a notice never covers Back, + or a menu.
        .padding(.top, 52)
        .animation(.easeOut(duration: 0.26), value: session.notice)
        .animation(.easeOut(duration: 0.26), value: session.isOffline)
    }
}

struct NoticeView: View {
    let notice: Notice
    var dismiss: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: icon).foregroundStyle(tint)
            Text(notice.message)
                .font(.subheadline)
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            if let label = notice.actionLabel, let action = notice.action {
                Button(label) {
                    action()
                    dismiss()
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Palette.accentText)
                .frame(minHeight: 44)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Palette.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.border, lineWidth: 1))
        .shadow(color: .black.opacity(0.18), radius: 14, y: 6)
        .onTapGesture(perform: dismiss)
        .task {
            let seconds: Double = notice.actionLabel != nil ? 6 : notice.tone == .error || notice.tone == .warning ? 6 : 3.5
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            dismiss()
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isStaticText)
    }

    private var icon: String {
        switch notice.tone {
        case .success: "checkmark.circle.fill"
        case .warning: "exclamationmark.circle.fill"
        case .error: "xmark.octagon.fill"
        case .info: "info.circle.fill"
        }
    }

    private var tint: Color {
        switch notice.tone {
        case .success: Palette.green
        case .warning: Palette.amber
        case .error: Palette.red
        case .info: Palette.accent
        }
    }
}
