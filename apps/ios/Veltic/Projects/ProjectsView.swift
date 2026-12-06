import SwiftUI
import VelticKit

/// Projects: shared boards and repositories. Your agents stay private.
struct ProjectsView: View {
    let model: ProjectsModel
    @Environment(Session.self) private var session
    @Environment(Navigator.self) private var navigator

    var body: some View {
        List {
            Section {
                Text("Shared boards and repositories. Your agents stay private.")
                    .font(.footnote)
                    .foregroundStyle(Palette.faint)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            }
            Section {
                if let rows = model.rows {
                    if rows.isEmpty {
                        EmptyState(systemImage: "square.stack.3d.up", title: "No projects yet", message: "Create a project or accept an invitation on the web.")
                            .listRowBackground(Palette.panel)
                    }
                    ForEach(rows) { row in
                        Button {
                            navigator.push(.board(row.project.id))
                        } label: {
                            HStack(spacing: 14) {
                                ProjectMark(project: row.project.ref, size: 36)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(row.project.name).font(.headline).foregroundStyle(Palette.text)
                                    if let description = row.project.description, !description.isEmpty {
                                        Text(description).font(.subheadline).foregroundStyle(Palette.muted).lineLimit(1)
                                    }
                                    if !row.facts.isEmpty {
                                        Text(row.facts)
                                            .font(.footnote)
                                            .foregroundStyle(row.needsYou > 0 ? Palette.amber : Palette.faint)
                                    }
                                }
                                Spacer()
                                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.faint)
                            }
                            .padding(.vertical, 6)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(Palette.panel)
                        .listRowSeparatorTint(Palette.borderSoft)
                        .accessibilityElement(children: .combine)
                    }
                } else if let error = model.error {
                    EmptyState(systemImage: "exclamationmark.circle", title: error.title, message: error.message, actionTitle: "Try again") {
                        Task { await model.refresh() }
                    }
                    .listRowBackground(Palette.panel)
                } else {
                    ForEach(0..<4, id: \.self) { _ in
                        HStack(spacing: 14) {
                            SkeletonBlock(width: 36, height: 36)
                            VStack(alignment: .leading, spacing: 8) {
                                SkeletonBlock(width: 120, height: 14)
                                SkeletonBlock(width: 200, height: 11)
                            }
                        }
                        .padding(.vertical, 8)
                        .listRowBackground(Palette.panel)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenBackground()
        .refreshable { await model.refresh() }
        .navigationTitle("Projects")
        .task(id: session.refreshGeneration) { await model.refresh() }
    }
}

/// A project's board: column chips, then the tasks in that column.
struct BoardView: View {
    @State private var model: BoardModel
    @State private var selected: BoardTask?
    @Environment(Session.self) private var session
    @Environment(Navigator.self) private var navigator
    @Environment(\.scenePhase) private var scenePhase
    private let initialTask: String?

    init(session: Session, projectId: String, initialTask: String? = nil) {
        _model = State(initialValue: BoardModel(session: session, projectId: projectId))
        self.initialTask = initialTask
    }

    var body: some View {
        List {
            Section {
                if model.isLoading {
                    ForEach(0..<4, id: \.self) { _ in
                        VStack(alignment: .leading, spacing: 8) {
                            SkeletonBlock(width: 60, height: 11)
                            SkeletonBlock(height: 15)
                        }
                        .padding(.vertical, 6)
                        .listRowBackground(Palette.panel)
                    }
                } else if let error = model.error {
                    EmptyState(systemImage: "exclamationmark.circle", title: error.title, message: error.message, actionTitle: "Try again") {
                        Task { await model.refresh() }
                    }
                    .listRowBackground(Palette.panel)
                } else if model.visible.isEmpty {
                    Text("Nothing in \(model.column.label.lowercased()).")
                        .font(.subheadline)
                        .foregroundStyle(Palette.faint)
                        .frame(maxWidth: .infinity, minHeight: 60)
                        .listRowBackground(Palette.panel)
                } else {
                    ForEach(model.visible) { task in
                        Button {
                            selected = task
                        } label: {
                            TaskRow(task: task, agent: model.agent(for: task), mine: task.assigneeUserId == model.myUserId, conflict: model.conflict[task.id] != nil)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(Palette.panel)
                        .listRowSeparatorTint(Palette.borderSoft)
                    }
                }
            } header: {
                header
                    .textCase(nil)
                    .padding(.bottom, 8)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenBackground()
        .refreshable { await model.refresh() }
        .navigationTitle(model.project?.name ?? "Board")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    navigator.startAgent(projectId: model.projectId)
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("Start an agent in this project")
            }
        }
        .sheet(item: $selected) { task in
            TaskSheet(model: model, taskId: task.id) { taskId in
                selected = nil
                Task {
                    try? await Task.sleep(for: .milliseconds(450))
                    navigator.startAgent(projectId: model.projectId, taskId: taskId)
                }
            } openAgent: { workspaceId in
                selected = nil
                navigator.push(.agent(workspaceId))
            }
            .environment(session)
        }
        .task {
            await model.refresh()
            if let initialTask, let task = model.task(initialTask) {
                model.choose(task.status)
                selected = task
            }
        }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            await model.follow()
        }
    }

    /// Who shares the board, then the column chips.
    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let project = model.project {
                Text(project.sharing)
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
            }
            chips
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(TaskStatus.columns) { column in
                    let selected = model.column == column
                    Button {
                        withAnimation(.easeOut(duration: 0.18)) { model.choose(column) }
                    } label: {
                        HStack(spacing: 6) {
                            Text(column.label)
                            Text("\(model.count(column))").monospacedDigit().foregroundStyle(selected ? Palette.accentText : Palette.faint)
                        }
                        .font(.subheadline.weight(selected ? .semibold : .regular))
                        .foregroundStyle(selected ? Palette.accentText : Palette.text)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .background(selected ? Palette.accentBg : Palette.panel, in: Capsule())
                        .overlay(Capsule().strokeBorder(selected ? Palette.accent.opacity(0.5) : Palette.border, lineWidth: 1))
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.vertical, 2)
        }
        .scrollClipDisabled()
    }
}

struct TaskRow: View {
    let task: BoardTask
    let agent: TaskAgent?
    let mine: Bool
    var conflict = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(task.key).font(.footnote.monospaced()).foregroundStyle(Palette.faint)
                if task.isHighPriority {
                    Text("High")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Palette.amber)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Palette.amberWash, in: Capsule())
                }
                Spacer()
                if mine { Text("Assigned to you").font(.caption).foregroundStyle(Palette.muted) }
            }
            Text(task.title).font(.body.weight(.medium)).foregroundStyle(Palette.text).multilineTextAlignment(.leading)
            if let agent {
                HStack(spacing: 6) {
                    StatusDot(color: agentColor(agent), pulsing: agent.status == "running")
                    Text("Your agent \(agent.name) · \(agentLabel(agent))")
                        .font(.footnote)
                        .foregroundStyle(agent.attention != nil ? Palette.amber : Palette.muted)
                        .lineLimit(1)
                }
            }
            if conflict {
                Label("Moved by someone else", systemImage: "arrow.triangle.2.circlepath")
                    .font(.caption)
                    .foregroundStyle(Palette.amber)
            }
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func agentLabel(_ agent: TaskAgent) -> String {
        switch agent.attention {
        case "waiting": "needs your answer"
        case "limit": "limit reached"
        case "failed": "needs attention"
        default: (WorkspaceStatus(rawValue: agent.status) ?? .unknown).label.lowercased()
        }
    }

    private func agentColor(_ agent: TaskAgent) -> Color {
        if agent.attention == "failed" { return Palette.red }
        if agent.attention != nil { return Palette.amber }
        return Palette.status(WorkspaceStatus(rawValue: agent.status) ?? .unknown)
    }
}

/// A task: move it between columns (checking nobody moved it first, with Undo), or start
/// your agent on it.
struct TaskSheet: View {
    let model: BoardModel
    let taskId: String
    var startAgent: (String) -> Void
    var openAgent: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            if let task = model.task(taskId) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 8) {
                                Text(task.key).font(.subheadline.monospaced()).foregroundStyle(Palette.faint)
                                Text(task.status.label)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Palette.accentText)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(Palette.accentBg, in: Capsule())
                            }
                            Text(task.title).font(.title2.weight(.semibold)).foregroundStyle(Palette.text)
                            if !task.description.isEmpty {
                                Text(task.description).font(.body).foregroundStyle(Palette.muted)
                            }
                            if !task.repos.isEmpty {
                                Label(task.repos.joined(separator: ", "), systemImage: "folder")
                                    .font(.footnote)
                                    .foregroundStyle(Palette.faint)
                            }
                        }
                        if let conflict = model.conflict[task.id] {
                            Card(tone: .attention) {
                                Label(conflict, systemImage: "arrow.triangle.2.circlepath")
                                    .font(.subheadline)
                                    .foregroundStyle(Palette.text)
                            }
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Move to").font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
                            ForEach(TaskStatus.columns.filter { $0 != task.status }) { column in
                                Button {
                                    Task {
                                        if await model.move(task, to: column) { dismiss() }
                                    }
                                } label: {
                                    HStack {
                                        Text(column.label)
                                        Spacer()
                                        if model.moving == task.id { ProgressView().controlSize(.small) } else {
                                            Image(systemName: "arrow.right").font(.footnote).foregroundStyle(Palette.faint)
                                        }
                                    }
                                }
                                .buttonStyle(ChoiceButtonStyle())
                                .disabled(model.moving != nil)
                            }
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Your agent").font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
                            if let agent = model.agent(for: task) {
                                Button {
                                    openAgent(agent.workspaceId)
                                } label: {
                                    HStack {
                                        Text("Open \(agent.name)")
                                        Spacer()
                                        Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Palette.faint)
                                    }
                                }
                                .buttonStyle(ChoiceButtonStyle())
                            } else {
                                Button {
                                    startAgent(task.id)
                                } label: {
                                    Label("Start my agent on this task", systemImage: "sparkle")
                                }
                                .buttonStyle(PrimaryButtonStyle())
                                Text("It works in your own private workspace. Teammates see the task, not your agent.")
                                    .font(.footnote)
                                    .foregroundStyle(Palette.faint)
                            }
                        }
                    }
                    .padding(20)
                }
                .screenBackground()
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") { dismiss() }
                    }
                }
            } else {
                EmptyState(systemImage: "questionmark.circle", title: "Task unavailable", message: "It was removed or isn't shared with you anymore.")
                    .screenBackground()
            }
        }
        .presentationDetents([.fraction(0.8), .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Palette.bg)
    }
}
