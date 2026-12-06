import SwiftUI
import VelticKit

/// One agent: Progress (the conversation with the composer pinned below), Changes (a
/// read-only diff) and Preview (the running app in Safari). Pause and Stop stay separate.
struct AgentDetailView: View {
    @State private var model: AgentDetailModel
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @State private var confirmStop = false

    init(session: Session, workspaceId: String, initialTab: AgentDetailModel.Tab = .progress) {
        let model = AgentDetailModel(session: session, workspaceId: workspaceId)
        model.tab = initialTab
        _model = State(initialValue: model)
    }

    var body: some View {
        Group {
            if model.isLoading {
                ScrollView {
                    VStack(spacing: 12) {
                        SkeletonCard(lines: 3)
                        SkeletonCard(lines: 2)
                    }
                    .padding(16)
                }
            } else if let error = model.error, model.workspace == nil || error.isNotFound {
                EmptyState(
                    systemImage: error.isNotFound ? "lock" : "exclamationmark.circle",
                    title: error.isNotFound ? "Agent unavailable" : error.title,
                    message: error.isNotFound ? "This workspace was removed, or it's private to someone else." : error.message,
                    actionTitle: "Try again"
                ) { Task { await model.refresh() } }
                .frame(maxHeight: .infinity)
            } else if let workspace = model.workspace {
                content(workspace)
            }
        }
        .screenBackground()
        .navigationTitle(model.workspace?.name ?? "Agent")
        .navigationSubtitle(model.projectName.isEmpty ? "" : "\(model.projectName) · Your private agent")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { menu }
        }
        .confirmationDialog("Stop this workspace?", isPresented: $confirmStop, titleVisibility: .visible) {
            Button("Stop workspace", role: .destructive) { Task { await model.perform(.stop) } }
            Button("Keep it running", role: .cancel) {}
        } message: {
            Text("Compute stops and the agent stops working. Files, working changes and app data are kept, and sending a message starts it again.")
        }
        .task { await model.refresh() }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            await model.follow()
        }
    }

    private var menu: some View {
        Menu {
            ForEach(model.actions, id: \.self) { action in
                Button(role: action == .stop ? .destructive : nil) {
                    if action == .stop { confirmStop = true } else { Task { await model.perform(action) } }
                } label: {
                    Label(action.label, systemImage: symbol(action))
                }
            }
            Divider()
            Button {
                openURL(model.agentURL)
            } label: {
                Label("Open on the web", systemImage: "arrow.up.right.square")
            }
        } label: {
            Image(systemName: model.busyAction == nil ? "ellipsis" : "hourglass")
        }
        .accessibilityLabel("Agent actions")
    }

    private func symbol(_ action: LifecycleAction) -> String {
        switch action {
        case .pause: "pause"
        case .resume: "play"
        case .stop: "stop"
        case .start: "power"
        }
    }

    @ViewBuilder
    private func content(_ workspace: Workspace) -> some View {
        Group {
            switch model.tab {
            case .progress: ProgressTab(model: model, workspace: workspace, confirmStop: $confirmStop)
            case .changes: ChangesTab(model: model)
            case .preview: PreviewTab(model: model, workspace: workspace)
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) { header(workspace) }
    }

    private func header(_ workspace: Workspace) -> some View {
        VStack(spacing: 10) {
            HStack(spacing: 8) {
                StatusTag(status: workspace.status, atLimit: workspace.pausedAtLimit)
                    .layoutPriority(2)
                Text(workspace.model).font(.footnote).foregroundStyle(Palette.faint).lineLimit(1)
                Spacer(minLength: 4)
                Text("\(Format.money(workspace.usage.total)) of \(Format.money(workspace.usage.limit))")
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(workspace.usage.nearLimit ? Palette.amber : Palette.muted)
                    .layoutPriority(1)
            }
            Picker("View", selection: $model.tab) {
                ForEach(AgentDetailModel.Tab.allCases) { tab in
                    Text(label(tab, workspace)).tag(tab)
                }
            }
            .pickerStyle(.segmented)
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 10)
        .background(.bar)
        .overlay(alignment: .bottom) { Rectangle().fill(Palette.borderSoft).frame(height: 0.5) }
    }

    private func label(_ tab: AgentDetailModel.Tab, _ workspace: Workspace) -> String {
        if tab == .changes, workspace.changeCount > 0 { return "Changes \(workspace.changeCount)" }
        return tab.rawValue
    }
}

// MARK: Progress

private struct ProgressTab: View {
    @Bindable var model: AgentDetailModel
    let workspace: Workspace
    @Binding var confirmStop: Bool
    @Environment(Session.self) private var session
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    @FocusState private var composing: Bool

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                StatusCard(model: model, workspace: workspace, confirmStop: $confirmStop)
                    .padding(.bottom, 6)
                ForEach(model.timeline) { entry in
                    EntryView(entry: entry, model: model, workspace: workspace)
                }
                if workspace.isLive, workspace.status == .running, let draft = workspace.draft, !draft.isEmpty {
                    AgentMessage(name: workspace.name, text: draft, time: "", streaming: true)
                }
                if model.timeline.isEmpty {
                    Text("Message \(workspace.name) to get started.")
                        .font(.subheadline)
                        .foregroundStyle(Palette.faint)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 24)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
        }
        .defaultScrollAnchor(app.demoRoute == .agentTop ? .top : .bottom)
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await model.refresh() }
        .safeAreaInset(edge: .bottom, spacing: 0) { composer }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .bottom, spacing: 10) {
                TextField(model.composerPlaceholder, text: $model.draft, axis: .vertical)
                    .lineLimit(1...6)
                    .focused($composing)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(minHeight: 46)
                    .background(Palette.panel, in: RoundedRectangle(cornerRadius: 23, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 23, style: .continuous).strokeBorder(composing ? Palette.borderStrong : Palette.border, lineWidth: 1))
                    .accessibilityLabel("Message \(workspace.name)")
                    .accessibilityIdentifier("composer")
                Button {
                    Task { await model.send() }
                } label: {
                    Group {
                        if model.sending {
                            ProgressView().tint(Palette.onPrimary)
                        } else {
                            Image(systemName: "arrow.up").font(.system(size: 18, weight: .semibold))
                        }
                    }
                    .foregroundStyle(model.canSend || model.sending ? Palette.onPrimary : Palette.faint)
                    .frame(width: 46, height: 46)
                    .background(model.canSend || model.sending ? Palette.primary : Palette.raised, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(!model.canSend)
                .accessibilityLabel("Send message")
                .sensoryFeedback(.success, trigger: model.workspace?.revision ?? 0) { old, new in new > old && !model.sending }
            }
            Text(model.composerHint)
                .font(.caption)
                .foregroundStyle(Palette.faint)
                .padding(.leading, 16)
        }
        .padding(.horizontal, 12)
        .padding(.top, 10)
        .padding(.bottom, 8)
        .background(.bar)
        .overlay(alignment: .top) { Rectangle().fill(Palette.borderSoft).frame(height: 0.5) }
    }
}

/// Latest progress, spend and the lifecycle controls this agent allows right now.
private struct StatusCard: View {
    let model: AgentDetailModel
    let workspace: Workspace
    @Binding var confirmStop: Bool
    @Environment(\.openURL) private var openURL

    var body: some View {
        Card {
            Text("Latest progress").font(.footnote).foregroundStyle(Palette.faint)
            Text(workspace.statusLine.isEmpty ? workspace.status.label : workspace.statusLine)
                .font(.body)
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
            HStack(alignment: .firstTextBaseline) {
                Text("Spend \(Text(Format.money(workspace.usage.total)).foregroundStyle(Palette.text).fontWeight(.semibold)) of \(Format.money(workspace.usage.limit))")
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                    .monospacedDigit()
                Spacer()
                Button("Manage limit") { openURL(model.agentURL) }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Palette.accentText)
                    .frame(minHeight: 44)
            }
            BudgetBar(fraction: workspace.usage.fraction, atLimit: workspace.usage.atLimit, near: workspace.usage.nearLimit)
            if !model.actions.isEmpty {
                HStack(spacing: 8) {
                    ForEach(model.actions, id: \.self) { action in
                        Button {
                            if action == .stop { confirmStop = true } else { Task { await model.perform(action) } }
                        } label: {
                            HStack(spacing: 6) {
                                if model.busyAction == action { ProgressView().controlSize(.small) }
                                Text(action.label)
                            }
                        }
                        .buttonStyle(QuietButtonStyle(tint: action == .stop ? Palette.red : Palette.text))
                        .disabled(model.busyAction != nil)
                    }
                }
                .padding(.top, 4)
                Text(explanation)
                    .font(.caption)
                    .foregroundStyle(Palette.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var explanation: String {
        switch workspace.status {
        case .paused where workspace.pausedAtLimit:
            "It reached its spending limit. Raise the limit on the web to resume. App processes keep running."
        case .paused: "Resuming continues within its spending limit. Stopping ends compute; files and app data are kept."
        case .stopped: "Starting brings back its files and app data. Sending a message starts it too."
        default: "Pause stops model calls while apps keep running. Stop ends compute; files and app data are kept."
        }
    }
}

/// One timeline entry.
private struct EntryView: View {
    let entry: TimelineEntry
    let model: AgentDetailModel
    let workspace: Workspace

    var body: some View {
        switch entry {
        case .message(let event, let fromUser):
            if fromUser {
                UserMessage(text: event.text, time: event.time)
            } else {
                AgentMessage(name: workspace.name, text: event.text, time: event.time)
            }
        case .question(let event, let answer, let isOpen):
            QuestionBlock(event: event, answer: answer, isOpen: isOpen, model: model, workspace: workspace)
        case .tool(_, let tool):
            ToolRow(tool: tool)
        case .notice(let event):
            NoticeRow(event: event)
        case .step(let group):
            StepView(group: group, workspace: workspace, model: model)
        }
    }
}

private func markdown(_ text: String) -> Text {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    if let attributed = try? AttributedString(markdown: text, options: options) { return Text(attributed) }
    return Text(text)
}

private struct UserMessage: View {
    let text: String
    let time: String

    var body: some View {
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 4) {
                markdown(text)
                    .font(.body)
                    .foregroundStyle(Palette.text)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Palette.accentWash, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Palette.accentBg, lineWidth: 1))
                    .textSelection(.enabled)
                Text("You · \(time)").font(.caption2).foregroundStyle(Palette.faint)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You: \(text)")
    }
}

private struct AgentMessage: View {
    let name: String
    let text: String
    let time: String
    var streaming = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(name).font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
                if !time.isEmpty { Text(time).font(.caption2).foregroundStyle(Palette.faint) }
                if streaming { Text("Writing").font(.caption2).foregroundStyle(Palette.green) }
            }
            markdown(text)
                .font(.body)
                .foregroundStyle(Palette.text)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// A question in a warm block. Open questions take quick answers; answered ones show the
/// answer; keys questions go to the web.
private struct QuestionBlock: View {
    let event: AgentEvent
    let answer: String?
    let isOpen: Bool
    let model: AgentDetailModel
    let workspace: Workspace
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL

    var body: some View {
        Card(tone: isOpen ? .attention : .plain) {
            HStack {
                if isOpen {
                    Label(event.requiresSecureInput ? "Needs keys" : "Needs your answer", systemImage: event.requiresSecureInput ? "key" : "bubble.left")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Palette.amber)
                } else {
                    Text("Question").font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
                }
                Spacer()
                Text(event.time).font(.caption2).foregroundStyle(Palette.faint)
            }
            markdown(event.text)
                .font(isOpen ? .headline : .body)
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
            if isOpen, event.requiresSecureInput {
                Text("Add keys in the web Keys panel. Never paste a key into a message.")
                    .font(.footnote)
                    .foregroundStyle(Palette.muted)
                ActionLink(title: "Add keys on the web", systemImage: "arrow.up.right") {
                    openURL(session.webURL("/agents/\(workspace.id)", query: [URLQueryItem(name: "do", value: "keys")]))
                }
            } else if isOpen {
                if model.supersededQuestion == event.seq {
                    Label("This question changed. Check it and answer again.", systemImage: "arrow.clockwise")
                        .font(.footnote)
                        .foregroundStyle(Palette.amber)
                }
                if workspace.status == .paused {
                    Text("Resume the agent to answer, or write an instruction below for later.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                } else {
                    VStack(spacing: 8) {
                        ForEach(event.options, id: \.self) { option in
                            Button {
                                Task { await model.answer(event, with: option) }
                            } label: {
                                HStack {
                                    Text(option).multilineTextAlignment(.leading)
                                    Spacer(minLength: 8)
                                    if model.answering == event.seq { ProgressView().controlSize(.small) }
                                }
                            }
                            .buttonStyle(ChoiceButtonStyle())
                            .disabled(model.answering != nil)
                        }
                    }
                    Text(event.options.isEmpty ? "Write your answer below." : "Or write your answer below.")
                        .font(.footnote)
                        .foregroundStyle(Palette.faint)
                }
            } else {
                Label(answer.map { "Answered: \($0)" } ?? "Answered", systemImage: "checkmark")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Palette.green)
            }
        }
    }
}

/// A tool the agent ran: what it did in words, with the file or command underneath.
private struct ToolRow: View {
    let tool: ToolActivity

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon)
                .font(.footnote.weight(.medium))
                .foregroundStyle(tool.status == .failed ? Palette.red : Palette.faint)
                .frame(width: 22, height: 22)
                .background(Palette.raised, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(tool.description).font(.subheadline).foregroundStyle(Palette.text)
                if !tool.detail.isEmpty, tool.detail != tool.description {
                    Text(tool.detail)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(Palette.faint)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            Spacer(minLength: 6)
            switch tool.status {
            case .running:
                ProgressView().controlSize(.small)
            case .failed:
                Text("Failed").font(.caption).foregroundStyle(Palette.red)
            case .interrupted:
                Text("Stopped").font(.caption).foregroundStyle(Palette.faint)
            case .completed:
                if let duration = tool.durationLabel {
                    Text(duration).font(.caption).monospacedDigit().foregroundStyle(Palette.faint)
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private var icon: String {
        switch tool.kind {
        case "read": "doc.text"
        case "edit": "pencil"
        case "browse": "globe"
        case "start": "play"
        case "command": "terminal"
        default: tool.name == "bash" ? "terminal" : "wrench.and.screwdriver"
        }
    }
}

/// Veltic's and the workspace's notes: one quiet line.
private struct NoticeRow: View {
    let event: AgentEvent

    var body: some View {
        let failed = event.data["checkStatus"]?.string == "failed"
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: failed ? "exclamationmark.triangle" : event.kind == "check" ? "checkmark.seal" : "info.circle")
                .font(.caption)
                .foregroundStyle(failed ? Palette.red : Palette.faint)
            Text(event.text)
                .font(.footnote)
                .foregroundStyle(failed ? Palette.red : Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Text(event.time).font(.caption2).foregroundStyle(Palette.faint)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// One plan step with its actions. The step in progress opens by default.
private struct StepView: View {
    let group: StepGroup
    let workspace: Workspace
    let model: AgentDetailModel
    @State private var expanded: Bool?

    var body: some View {
        let open = expanded ?? (group.item.state == .active)
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeOut(duration: 0.18)) { expanded = !open }
            } label: {
                HStack(alignment: .center, spacing: 10) {
                    stateIcon
                    VStack(alignment: .leading, spacing: 2) {
                        Text(group.item.text)
                            .font(.subheadline.weight(group.item.state == .active ? .semibold : .regular))
                            .foregroundStyle(group.item.state == .pending ? Palette.muted : Palette.text)
                            .strikethrough(group.item.state == .dropped)
                            .multilineTextAlignment(.leading)
                        if let summary {
                            Text(summary).font(.caption).foregroundStyle(Palette.faint)
                        }
                    }
                    Spacer()
                    if !group.entries.isEmpty {
                        Image(systemName: "chevron.down")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Palette.faint)
                            .rotationEffect(.degrees(open ? 180 : 0))
                    }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(group.entries.isEmpty)
            if open, !group.entries.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(group.entries) { entry in
                        EntryView(entry: entry, model: model, workspace: workspace)
                    }
                }
                .padding(.leading, 30)
                .padding(.bottom, 8)
                .transition(.opacity)
            }
        }
        .padding(.horizontal, 12)
        .background(group.item.state == .active ? Palette.panel : .clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(group.item.state == .active ? Palette.borderSoft : .clear, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(stateLabel): \(group.item.text)")
    }

    private var summary: String? {
        if let note = group.item.note, group.item.state == .dropped { return note }
        let tools = group.toolCount
        return tools > 0 ? Format.count(tools, "action") : nil
    }

    private var stateLabel: String {
        switch group.item.state {
        case .done: "Done"
        case .active: "In progress"
        case .pending: "Next"
        case .dropped: "Dropped"
        }
    }

    @ViewBuilder
    private var stateIcon: some View {
        switch group.item.state {
        case .done:
            Image(systemName: "checkmark.circle.fill").foregroundStyle(Palette.green)
        case .active:
            ZStack {
                Circle().strokeBorder(Palette.green.opacity(0.4), lineWidth: 2)
                StatusDot(color: Palette.green, pulsing: workspace.status == .running)
            }
            .frame(width: 18, height: 18)
        case .pending:
            Image(systemName: "circle").foregroundStyle(Palette.faint)
        case .dropped:
            Image(systemName: "minus.circle").foregroundStyle(Palette.faint)
        }
    }
}

// MARK: Changes

private struct ChangesTab: View {
    let model: AgentDetailModel
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                if let diffs = model.diffs {
                    if diffs.isEmpty {
                        Card {
                            EmptyState(systemImage: "checkmark.circle", title: "No changes yet", message: "The working files match project main.")
                        }
                    } else {
                        Text("\(Format.count(diffs.count, "file")) changed against project main. Read-only here.")
                            .font(.footnote)
                            .foregroundStyle(Palette.faint)
                            .padding(.horizontal, 4)
                        ForEach(diffs) { diff in
                            FileDiffCard(diff: diff)
                        }
                    }
                } else if let error = model.changesError {
                    Card {
                        EmptyState(systemImage: "exclamationmark.circle", title: error.title, message: error.message, actionTitle: "Try again") {
                            Task { await model.loadChanges() }
                        }
                    }
                } else {
                    SkeletonCard(lines: 6)
                }
                Card {
                    Text("Share changes for review, discard them or ask about a line on desktop.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                    ActionLink(title: "Open on desktop", systemImage: "arrow.up.right") { openURL(model.agentURL) }
                }
            }
            .padding(16)
        }
        .refreshable { await model.loadChanges() }
        .task { await model.loadChanges() }
    }
}

private struct FileDiffCard: View {
    let diff: AgentDetailModel.FileDiff
    @State private var open = true

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeOut(duration: 0.18)) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(fileName).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).lineLimit(1)
                        Text(directory).font(.caption).foregroundStyle(Palette.faint).lineLimit(1).truncationMode(.head)
                    }
                    Spacer()
                    if diff.change.deleted == true {
                        Text("Deleted").font(.caption).foregroundStyle(Palette.red)
                    } else if diff.change.base.isEmpty {
                        Text("New").font(.caption).foregroundStyle(Palette.green)
                    }
                    Text("+\(diff.added)").font(.caption.monospacedDigit()).foregroundStyle(Palette.green)
                    Text("-\(diff.removed)").font(.caption.monospacedDigit()).foregroundStyle(Palette.red)
                    Image(systemName: "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Palette.faint)
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 56)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                Divider().overlay(Palette.borderSoft)
                if let lines = diff.lines {
                    ScrollView(.horizontal, showsIndicators: false) {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(lines) { line in
                                DiffLineView(line: line)
                            }
                        }
                        .padding(.vertical, 6)
                        .frame(minWidth: 320, alignment: .leading)
                    }
                } else {
                    Text(diff.change.isBinary ? "Binary file. Open it on desktop." : "Too large to show here. Open it on desktop.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                        .padding(14)
                }
            }
        }
        .background(Palette.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.borderSoft, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private var fileName: String { (diff.change.file as NSString).lastPathComponent }
    private var directory: String {
        let dir = (diff.change.file as NSString).deletingLastPathComponent
        return dir.isEmpty ? diff.change.repo : "\(diff.change.repo)/\(dir)"
    }
}

private struct DiffLineView: View {
    let line: DiffLine

    var body: some View {
        if line.kind == .gap {
            Text(line.text)
                .font(.caption)
                .foregroundStyle(Palette.faint)
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.sunken)
        } else {
            HStack(alignment: .top, spacing: 8) {
                Text(number)
                    .frame(width: 30, alignment: .trailing)
                    .foregroundStyle(Palette.faint)
                Text(marker).foregroundStyle(markerColor)
                Text(line.text.isEmpty ? " " : line.text)
                    .foregroundStyle(Palette.text)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .font(.system(size: 12, design: .monospaced))
            .padding(.horizontal, 8)
            .padding(.vertical, 1.5)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(background)
        }
    }

    private var number: String {
        (line.newNumber ?? line.oldNumber).map(String.init) ?? ""
    }

    private var marker: String {
        switch line.kind {
        case .added: "+"
        case .removed: "-"
        default: " "
        }
    }

    private var markerColor: Color {
        line.kind == .added ? Palette.green : line.kind == .removed ? Palette.red : Palette.faint
    }

    private var background: Color {
        switch line.kind {
        case .added: Palette.addedBg
        case .removed: Palette.removedBg
        default: .clear
        }
    }
}

// MARK: Preview

private struct PreviewTab: View {
    let model: AgentDetailModel
    let workspace: Workspace
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Card {
                    Label("Your app preview", systemImage: "safari")
                        .font(.headline)
                        .foregroundStyle(Palette.text)
                    Text("Opens the app \(workspace.name) is running, on its own private address. The link is only for you and works for a few minutes.")
                        .font(.subheadline)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Button {
                        Task {
                            if let url = await model.loadPreview() { openURL(url) }
                        }
                    } label: {
                        HStack(spacing: 8) {
                            if model.loadingPreview { ProgressView().tint(Palette.onPrimary) }
                            Text("Open preview")
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(model.loadingPreview || workspace.status == .stopped)
                    if workspace.status == .stopped {
                        Text("The workspace is stopped, so its app isn't running. Send a message or start the workspace first.")
                            .font(.footnote)
                            .foregroundStyle(Palette.amber)
                    } else if let preview = model.preview, preview.url == nil, !preview.message.isEmpty {
                        Text(preview.message).font(.footnote).foregroundStyle(Palette.amber)
                    } else if let error = model.previewError {
                        Text(error.message).font(.footnote).foregroundStyle(Palette.red)
                    }
                }
                Card {
                    Text("Share the app with your team or anyone with a link on desktop.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                    ActionLink(title: "Open on desktop", systemImage: "arrow.up.right") { openURL(model.agentURL) }
                }
            }
            .padding(16)
        }
    }
}
