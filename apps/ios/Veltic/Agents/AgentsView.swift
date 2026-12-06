import SwiftUI
import VelticKit

/// My agents: only your private workspaces, grouped by what they need. Swipe to pause or
/// resume, or to answer a waiting agent.
struct AgentsView: View {
    @Bindable var model: AgentsModel
    @Environment(Session.self) private var session
    @Environment(Navigator.self) private var navigator

    var body: some View {
        List {
            Section {
                HStack(spacing: 8) {
                    Image(systemName: "lock").font(.footnote)
                    Text("Only you see these. Your teammates' agents stay private to them.")
                        .font(.footnote)
                }
                .foregroundStyle(Palette.faint)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            }
            if model.isLoading {
                Section {
                    ForEach(0..<3, id: \.self) { _ in
                        VStack(alignment: .leading, spacing: 10) {
                            SkeletonBlock(width: 110, height: 11)
                            SkeletonBlock(width: 180, height: 18)
                            SkeletonBlock(height: 11)
                        }
                        .padding(.vertical, 8)
                        .listRowBackground(Palette.panel)
                    }
                }
            } else if let error = model.error {
                Section {
                    EmptyState(systemImage: "exclamationmark.circle", title: error.title, message: error.message, actionTitle: "Try again") {
                        Task { await model.refresh() }
                    }
                    .listRowBackground(Palette.panel)
                }
            } else if model.groups.isEmpty {
                Section {
                    EmptyState(
                        systemImage: "sparkle", title: "No agents here yet",
                        message: "Start one from the + button. It works in its own private workspace.",
                        actionTitle: "Start an agent"
                    ) { navigator.startAgent(projectId: model.projectFilter) }
                    .listRowBackground(Palette.panel)
                }
            } else {
                ForEach(model.groups) { group in
                    Section {
                        ForEach(group.agents) { agent in
                            row(agent)
                        }
                    } header: {
                        HStack(spacing: 8) {
                            Text(group.title)
                            Text("\(group.agents.count)").foregroundStyle(Palette.faint).monospacedDigit()
                        }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Palette.muted)
                        .textCase(nil)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenBackground()
        .refreshable { await model.refresh() }
        .navigationTitle("My agents")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { filterMenu }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    navigator.startAgent(projectId: model.projectFilter)
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("Start an agent")
            }
        }
        .task { await model.refresh() }
    }

    private var filterMenu: some View {
        Menu {
            Picker("Project", selection: $model.projectFilter) {
                Text("All projects").tag(String?.none)
                ForEach(session.projects) { project in
                    Text(project.name).tag(Optional(project.id))
                }
            }
        } label: {
            Image(systemName: model.projectFilter == nil ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }
        .accessibilityLabel(model.projectFilter.map { "Showing \(session.projectName($0))" } ?? "Filter by project")
    }

    private func row(_ agent: Workspace) -> some View {
        Button {
            navigator.push(.agent(agent.id))
        } label: {
            AgentRow(agent: agent, projectName: session.projectName(agent.projectId), busy: model.busy.contains(agent.id))
        }
        .buttonStyle(.plain)
        .listRowBackground(Palette.panel)
        .listRowSeparatorTint(Palette.borderSoft)
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if agent.status.canPause {
                Button {
                    Task { await model.perform(.pause, on: agent) }
                } label: {
                    Label("Pause", systemImage: "pause.fill")
                }
                .tint(Palette.borderStrong)
            } else if agent.status.canResume && !agent.pausedAtLimit {
                Button {
                    Task { await model.perform(.resume, on: agent) }
                } label: {
                    Label("Resume", systemImage: "play.fill")
                }
                .tint(.green)
            }
        }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if agent.status == .waiting {
                Button {
                    navigator.push(.agent(agent.id))
                } label: {
                    Label("Answer", systemImage: "bubble.left.fill")
                }
                .tint(.orange)
            }
        }
        .accessibilityActions {
            if agent.status.canPause {
                Button("Pause") { Task { await model.perform(.pause, on: agent) } }
            }
            if agent.status.canResume && !agent.pausedAtLimit {
                Button("Resume") { Task { await model.perform(.resume, on: agent) } }
            }
        }
    }
}

/// Status dot, name, project, current step, spend and limit.
struct AgentRow: View {
    let agent: Workspace
    let projectName: String
    var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(projectName).font(.footnote).foregroundStyle(Palette.muted).lineLimit(1)
                Spacer()
                if busy {
                    ProgressView().controlSize(.mini)
                } else {
                    StatusTag(status: agent.status, atLimit: agent.pausedAtLimit)
                }
            }
            HStack {
                Text(agent.name).font(.headline).foregroundStyle(Palette.text).lineLimit(1)
                Spacer()
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.faint)
            }
            if !agent.currentStep.isEmpty {
                Text(agent.currentStep)
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(2)
            }
            HStack {
                Text(agent.model).font(.footnote).foregroundStyle(Palette.faint).lineLimit(1)
                Spacer()
                Text("\(Text(Format.money(agent.usage.total)).foregroundStyle(agent.usage.nearLimit ? Palette.amber : Palette.text)) \(Text("/ \(Format.money(agent.usage.limit))").foregroundStyle(Palette.faint))")
                    .font(.footnote)
                    .monospacedDigit()
            }
            .padding(.top, 2)
        }
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
