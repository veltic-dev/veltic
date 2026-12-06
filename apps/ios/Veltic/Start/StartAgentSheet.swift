import SwiftUI
import VelticKit

/// The raised centre button's sheet: Start an agent (the default) or Ask Veltic.
struct CenterSheet: View {
    let request: StartRequest
    let ask: AskModel
    var started: (Workspace) -> Void
    var open: (Route) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var mode: StartRequest.Mode

    init(request: StartRequest, ask: AskModel, started: @escaping (Workspace) -> Void, open: @escaping (Route) -> Void) {
        self.request = request
        self.ask = ask
        self.started = started
        self.open = open
        _mode = State(initialValue: request.mode)
    }

    var body: some View {
        NavigationStack {
            ZStack {
                StartAgentForm(request: request, started: started)
                    .opacity(mode == .start ? 1 : 0)
                    .allowsHitTesting(mode == .start)
                    .accessibilityHidden(mode != .start)
                AskView(model: ask, open: open)
                    .opacity(mode == .ask ? 1 : 0)
                    .allowsHitTesting(mode == .ask)
                    .accessibilityHidden(mode != .ask)
            }
            .screenBackground()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(mode == .start ? "Cancel" : "Close") { dismiss() }
                }
                ToolbarItem(placement: .principal) {
                    Picker("Mode", selection: $mode) {
                        Text("Start an agent").tag(StartRequest.Mode.start)
                        Text("Ask Veltic").tag(StartRequest.Mode.ask)
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 236)
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Palette.bg)
    }
}

/// Start an agent: project, optional task, prompt, the default model and a spending limit.
struct StartAgentForm: View {
    let request: StartRequest
    var started: (Workspace) -> Void
    @Environment(Session.self) private var session
    @State private var model: StartAgentModel?
    @FocusState private var promptFocused: Bool

    var body: some View {
        Group {
            if let model {
                form(model)
            } else {
                ProgressView()
            }
        }
        .interactiveDismissDisabled(model?.starting ?? false)
        .onAppear {
            guard model == nil else { return }
            model = StartAgentModel(session: session, projectId: request.projectId, taskId: request.taskId, prompt: request.prompt)
        }
        .task(id: model == nil) { await model?.load() }
    }

    @ViewBuilder
    private func form(_ model: StartAgentModel) -> some View {
        @Bindable var model = model
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                field("Project") {
                    Menu {
                        ForEach(model.projects) { project in
                            Button(project.name) { model.selectProject(project.id) }
                        }
                    } label: {
                        pickerLabel(model.project?.name ?? "Choose a project", leading: model.project.map { AnyView(ProjectMark(project: $0.ref, size: 24)) })
                    }
                    .disabled(model.starting)
                }
                field("Task", note: "Optional. The agent works on it and the board shows it.") {
                    Menu {
                        Button("No task") { model.selectTask(nil) }
                        ForEach(model.tasks) { task in
                            Button("\(task.key) · \(task.title)") { model.selectTask(task.id) }
                        }
                    } label: {
                        pickerLabel(model.task.map { "\($0.key) · \($0.title)" } ?? (model.loading ? "Loading tasks" : "No task"))
                    }
                    .disabled(model.starting || model.tasks.isEmpty && !model.loading)
                }
                field("What should it do?") {
                    TextField("Describe the work, like you would to a teammate", text: $model.prompt, axis: .vertical)
                        .lineLimit(3...10)
                        .focused($promptFocused)
                        .accessibilityIdentifier("startPrompt")
                        .padding(14)
                        .background(Palette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .strokeBorder(promptFocused ? Palette.borderStrong : Palette.border, lineWidth: 1)
                        )
                        .disabled(model.starting)
                    if model.prompt.count > StartAgentModel.promptLimit {
                        Text("Keep it under \(StartAgentModel.promptLimit) characters.").font(.footnote).foregroundStyle(Palette.red)
                    } else if !model.prompt.trimmingCharacters(in: .whitespaces).isEmpty {
                        Text("Agent name: \(Text(model.name).foregroundStyle(Palette.muted).fontWeight(.medium))")
                            .font(.footnote)
                            .foregroundStyle(Palette.faint)
                    }
                }
                field("Model", note: "Your default. Choose another model on the web.") {
                    HStack(spacing: 12) {
                        Image(systemName: "cpu").foregroundStyle(Palette.accent)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(model.model).font(.body.weight(.medium)).foregroundStyle(Palette.text)
                            Text(model.modelNote).font(.footnote).foregroundStyle(Palette.muted)
                        }
                        Spacer()
                    }
                    .padding(14)
                    .background(Palette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.border, lineWidth: 1))
                }
                field("Spending limit", note: "The agent pauses when it reaches this. Apps keep running.") {
                    HStack(spacing: 8) {
                        ForEach(limits(model), id: \.self) { value in
                            let selected = model.limit == value
                            Button {
                                model.setLimit(value)
                            } label: {
                                Text(Format.money(value).replacingOccurrences(of: ".00", with: ""))
                                    .font(.body.weight(selected ? .semibold : .regular))
                                    .monospacedDigit()
                                    .frame(maxWidth: .infinity, minHeight: 46)
                                    .foregroundStyle(selected ? Palette.accentText : Palette.text)
                                    .background(selected ? Palette.accentBg : Palette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                                            .strokeBorder(selected ? Palette.accent.opacity(0.5) : Palette.border, lineWidth: 1)
                                    )
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                        }
                    }
                }
                HStack(spacing: 8) {
                    Image(systemName: "lock").font(.footnote)
                    Text("Runs on Veltic Cloud in your private workspace.").font(.footnote)
                }
                .foregroundStyle(Palette.faint)
                if let problem = model.problem {
                    Card(tone: .danger) {
                        Label(problem, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(Palette.text)
                    }
                }
            }
            .padding(20)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button {
                promptFocused = false
                Task {
                    if let workspace = await model.start() { started(workspace) }
                }
            } label: {
                HStack(spacing: 8) {
                    if model.starting { ProgressView().tint(Palette.onPrimary) }
                    Text(model.starting ? "Starting" : "Start agent")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(!model.canStart)
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 8)
            .background(.bar)
            .overlay(alignment: .top) { Rectangle().fill(Palette.borderSoft).frame(height: 0.5) }
        }
    }

    private func limits(_ model: StartAgentModel) -> [Double] {
        var values = StartAgentModel.limits
        if !values.contains(model.limit) {
            values.append(model.limit)
            values.sort()
        }
        return values
    }

    private func field<Content: View>(_ title: String, note: String? = nil, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
            content()
            if let note { Text(note).font(.footnote).foregroundStyle(Palette.faint) }
        }
    }

    private func pickerLabel(_ text: String, leading: AnyView? = nil) -> some View {
        HStack(spacing: 10) {
            if let leading { leading }
            Text(text).font(.body).foregroundStyle(Palette.text).lineLimit(1)
            Spacer()
            Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(Palette.faint)
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 50)
        .background(Palette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.border, lineWidth: 1))
        .contentShape(Rectangle())
    }
}
