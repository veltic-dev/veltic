import SwiftUI
import VelticKit

/// Ask Veltic: questions about your work, answered from what you can see. Refs open the
/// agent or task; a prepared change waits for Approve.
struct AskView: View {
    @Bindable var model: AskModel
    var open: (Route) -> Void
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL
    @FocusState private var focused: Bool

    static let suggestions = ["What needs me?", "What are my agents doing?", "What changed while I was away?"]

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if model.turns.isEmpty {
                    intro
                }
                ForEach(model.turns) { turn in
                    TurnView(turn: turn, isLast: turn.id == model.turns.last?.id, model: model, open: open)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { input }
        .environment(\.openURL, OpenURLAction { url in
            guard let route = Self.route(for: url) else { return .systemAction }
            open(route)
            return .handled
        })
    }

    private var intro: some View {
        VStack(alignment: .leading, spacing: 14) {
            Image(systemName: "sparkle")
                .font(.system(size: 26))
                .foregroundStyle(Palette.accent)
            Text("Ask about your work").font(.title2.weight(.semibold)).foregroundStyle(Palette.text)
            Text("Veltic answers from your projects and your own agents. It sees only what you can see, and any change waits for your approval.")
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 8) {
                ForEach(Self.suggestions, id: \.self) { suggestion in
                    Button {
                        model.ask(suggestion)
                    } label: {
                        HStack {
                            Text(suggestion)
                            Spacer()
                            Image(systemName: "arrow.up.right").font(.footnote).foregroundStyle(Palette.faint)
                        }
                    }
                    .buttonStyle(ChoiceButtonStyle())
                }
            }
            .padding(.top, 4)
        }
        .padding(.top, 12)
    }

    private var input: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .bottom, spacing: 10) {
                TextField("Ask about your work", text: $model.draft, axis: .vertical)
                    .lineLimit(1...4)
                    .focused($focused)
                    .submitLabel(.send)
                    .onSubmit { model.ask() }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(minHeight: 46)
                    .background(Palette.panel, in: RoundedRectangle(cornerRadius: 23, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 23, style: .continuous).strokeBorder(focused ? Palette.borderStrong : Palette.border, lineWidth: 1))
                Button {
                    if model.busy { model.stop() } else { model.ask() }
                } label: {
                    Image(systemName: model.busy ? "stop.fill" : "arrow.up")
                        .font(.system(size: model.busy ? 14 : 18, weight: .semibold))
                        .foregroundStyle(model.busy || model.canAsk ? Palette.onPrimary : Palette.faint)
                        .frame(width: 46, height: 46)
                        .background(model.busy || model.canAsk ? Palette.primary : Palette.raised, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(!model.busy && !model.canAsk)
                .accessibilityLabel(model.busy ? "Stop answering" : "Ask")
            }
            HStack {
                Text("Sees only what you can see. Actions wait for your approval.")
                    .font(.caption)
                    .foregroundStyle(Palette.faint)
                Spacer()
                if !model.turns.isEmpty {
                    Button("New conversation") { model.newConversation() }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Palette.accentText)
                        .frame(minHeight: 44)
                }
            }
            .padding(.leading, 16)
        }
        .padding(.horizontal, 12)
        .padding(.top, 10)
        .background(.bar)
        .overlay(alignment: .top) { Rectangle().fill(Palette.borderSoft).frame(height: 0.5) }
    }

    /// veltic-ref://agent/<id>, task/<project>/<id> and project/<id> links in answers.
    static func route(for url: URL) -> Route? {
        guard url.scheme == "veltic-ref" else { return nil }
        let parts = url.pathComponents.filter { $0 != "/" }
        switch url.host() {
        case "agent": return parts.first.map { .agent($0) }
        case "task": return parts.count == 2 ? .board(parts[0], task: parts[1]) : nil
        case "project": return parts.first.map { .board($0) }
        default: return nil
        }
    }
}

private struct TurnView: View {
    let turn: AskModel.Turn
    let isLast: Bool
    let model: AskModel
    var open: (Route) -> Void
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Spacer(minLength: 48)
                Text(turn.question)
                    .font(.body)
                    .foregroundStyle(Palette.text)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Palette.accentWash, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Palette.accentBg, lineWidth: 1))
            }
            answer
            if let reply = turn.reply {
                if let plan = reply.plan { PlanCard(plan: plan, state: turn.plan) { Task { await model.approve(turn) } } }
                if let handoff = reply.handoff {
                    Card {
                        Text(handoff.title).font(.headline).foregroundStyle(Palette.text)
                        Text(handoff.body).font(.subheadline).foregroundStyle(Palette.muted)
                        ActionLink(title: handoff.button, systemImage: "arrow.up.right") { openURL(webURL(handoff.link)) }
                    }
                }
                if isLast, !reply.followups.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(reply.followups, id: \.self) { followup in
                                Button(followup.label) { model.ask(followup.q) }
                                    .buttonStyle(QuietButtonStyle())
                                    .disabled(model.busy)
                            }
                        }
                    }
                    .scrollClipDisabled()
                }
            }
        }
    }

    @ViewBuilder
    private var answer: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "sparkle").font(.caption).foregroundStyle(Palette.accent)
                Text("Veltic").font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
                if turn.reply?.live == true { Text("Live AI").font(.caption2).foregroundStyle(Palette.faint) }
            }
            switch turn.status {
            case .thinking:
                Text("Thinking")
                    .font(.body)
                    .foregroundStyle(Palette.muted)
                    .phaseAnimator([1.0, 0.45]) { text, opacity in text.opacity(opacity) } animation: { _ in .easeInOut(duration: 0.8) }
            case .streaming:
                Text(turn.text).font(.body).foregroundStyle(Palette.text)
            case .done:
                if let reply = turn.reply {
                    Text(Self.attributed(reply)).font(.body).foregroundStyle(Palette.text).textSelection(.enabled)
                } else {
                    Text(turn.text).font(.body).foregroundStyle(Palette.text)
                }
            case .failed(let message):
                if !turn.text.isEmpty { Text(turn.text).font(.body).foregroundStyle(Palette.text) }
                Label(message, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(Palette.amber)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    /// The answer with **bold** and tappable refs (agent, task, project).
    static func attributed(_ reply: AskReply) -> AttributedString {
        var result = AttributedString()
        for piece in reply.pieces {
            switch piece {
            case .text(let text):
                result += AttributedString(text)
            case .bold(let text):
                var bold = AttributedString(text)
                bold.inlinePresentationIntent = .stronglyEmphasized
                result += bold
            case .ref(let ref):
                var link = AttributedString(ref.key.map { "\($0) \(ref.label)" } ?? ref.label)
                let path =
                    switch ref.kind {
                    case "agent": "agent/\(ref.id)"
                    case "task": "task/\(ref.projectId)/\(ref.id)"
                    default: "project/\(ref.id)"
                    }
                link.link = URL(string: "veltic-ref://\(path)")
                link.foregroundColor = Palette.accentText
                link.inlinePresentationIntent = .stronglyEmphasized
                result += link
            }
        }
        return result
    }

    private func webURL(_ link: JSONValue) -> URL {
        switch link["kind"]?.string {
        case "workspace": session.agentURL(link["workspaceId"]?.string ?? "")
        case "task": session.taskURL(projectId: link["projectId"]?.string ?? "", taskId: link["taskId"]?.string)
        case "project": session.webURL("/projects/\(link["projectId"]?.string ?? "")")
        case "agents": session.webURL("/agents")
        case "repo": session.webURL("/repositories/\(link["repoId"]?.string ?? "")")
        default: session.webURL("/")
        }
    }
}

/// A change Ask prepared: its facts, and Approve. Approving runs it once.
private struct PlanCard: View {
    let plan: AskPlan
    let state: AskModel.Turn.PlanState
    var approve: () -> Void

    var body: some View {
        Card(tone: .accent) {
            Label(plan.title, systemImage: "checklist")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Palette.accentText)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(plan.rows.enumerated()), id: \.offset) { _, row in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(row.0).font(.footnote).foregroundStyle(Palette.faint).frame(width: 92, alignment: .leading)
                        Text(row.1).font(.subheadline).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            switch state {
            case .waiting:
                Button(plan.action, action: approve)
                    .buttonStyle(PrimaryButtonStyle())
                    .padding(.top, 4)
                Text("Nothing runs until you approve.").font(.caption).foregroundStyle(Palette.faint)
            case .applying:
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Applying").font(.subheadline).foregroundStyle(Palette.muted)
                }
                .frame(minHeight: 44)
            case .done(let note):
                Label(note, systemImage: "checkmark.circle.fill").font(.subheadline.weight(.medium)).foregroundStyle(Palette.green)
            case .notApplied(let note):
                Label(note, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(Palette.amber)
            }
        }
    }
}
