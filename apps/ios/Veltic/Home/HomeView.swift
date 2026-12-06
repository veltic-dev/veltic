import SwiftUI
import VelticKit

/// Home: Needs you first (questions answer inline), then Working now, the Morning brief and
/// Today pins. Pull to refresh; the account stream refreshes it live.
struct HomeView: View {
    let model: HomeModel
    @Environment(Session.self) private var session
    @Environment(Navigator.self) private var navigator
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                intro
                if model.isLoading {
                    SkeletonCard(lines: 4)
                    SkeletonCard(lines: 2)
                } else if let error = model.error {
                    Card {
                        EmptyState(systemImage: error.isOffline ? "wifi.slash" : "exclamationmark.circle", title: error.title, message: error.message, actionTitle: "Try again") {
                            Task { await model.refresh() }
                        }
                    }
                } else if let home = model.home {
                    needs(home)
                    askField
                    working(home)
                    brief(home)
                    today(home)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 28)
        }
        .defaultScrollAnchor(app.demoRoute == .homeBrief ? .bottom : .top)
        .screenBackground()
        .refreshable { await model.refresh() }
        .navigationTitle("Needs you")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    navigator.select(.you)
                } label: {
                    Avatar(name: session.me?.name ?? "", size: 32)
                }
                .accessibilityLabel("You")
            }
        }
        .task { await model.refresh() }
        .task { await demoAnswer() }
    }

    private var intro: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(Format.day()) · \(Format.greeting(session.me?.name ?? ""))")
                .font(.subheadline)
                .foregroundStyle(Palette.faint)
            Text(model.isLoading ? " " : model.subtitle)
                .font(.title3)
                .foregroundStyle(Palette.muted)
        }
        .padding(.horizontal, 4)
        .padding(.top, 2)
    }

    @ViewBuilder
    private func needs(_ home: CompanionHome) -> some View {
        if home.needsYou.isEmpty {
            Card {
                EmptyState(
                    systemImage: "checkmark.circle", title: "You're caught up",
                    message: "Questions, spending limits and reviews appear here when you can act on them.")
            }
        } else {
            VStack(spacing: 12) {
                ForEach(home.needsYou) { need in
                    NeedCard(need: need, state: model.state(of: need)) { option in
                        Task { await model.answer(need, with: option) }
                    } act: {
                        act(on: need)
                    }
                }
            }
        }
    }

    /// Opens Ask Veltic in the centre sheet.
    private var askField: some View {
        Button {
            navigator.askVeltic()
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "sparkle").foregroundStyle(Palette.accent)
                Text("Ask about your work").foregroundStyle(Palette.faint)
                Spacer()
                Image(systemName: "arrow.up")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.muted)
                    .frame(width: 32, height: 32)
                    .background(Palette.raised, in: Circle())
            }
            .font(.body)
            .padding(.leading, 16)
            .padding(.trailing, 10)
            .frame(minHeight: 54)
            .background(Palette.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.border, lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .padding(.top, 4)
        .accessibilityLabel("Ask Veltic about your work")
    }

    private func act(on need: CompanionHome.Need) {
        switch need.kind {
        case .question where need.requiresSecureInput:
            if let agent = need.agent { openURL(session.webURL("/agents/\(agent.id)", query: [URLQueryItem(name: "do", value: "keys")])) }
        case .question, .failure:
            if let agent = need.agent { navigator.push(.agent(agent.id)) }
        case .limit:
            if let agent = need.agent { openURL(session.agentURL(agent.id)) }
        case .review:
            openURL(session.taskURL(projectId: need.project.id, taskId: need.task?.id))
        case .other:
            if let agent = need.agent { navigator.push(.agent(agent.id)) }
        }
    }

    @ViewBuilder
    private func working(_ home: CompanionHome) -> some View {
        if !home.workingNow.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(title: "Working now", count: home.workingNow.count)
                    .padding(.top, 8)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(home.workingNow) { agent in
                            Button {
                                navigator.push(.agent(agent.id))
                            } label: {
                                WorkingCard(agent: agent)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 16)
                }
                .padding(.horizontal, -16)
                .scrollClipDisabled()
            }
        }
    }

    @ViewBuilder
    private func brief(_ home: CompanionHome) -> some View {
        if !home.brief.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(title: "Morning brief", trailing: "From your Desks")
                    .padding(.top, 8)
                Card {
                    HStack(spacing: 28) {
                        stat(home.brief.newCount, "new")
                        stat(home.brief.stillOpenCount, "still open")
                    }
                    if !home.brief.items.isEmpty {
                        Divider().overlay(Palette.borderSoft)
                        ForEach(home.brief.items) { item in
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Circle()
                                    .fill(item.urgent ? Palette.red : item.finding.severity == "p1" ? Palette.amber : Palette.faint)
                                    .frame(width: 7, height: 7)
                                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(item.finding.title).font(.subheadline).foregroundStyle(Palette.text)
                                    Text([item.product.name, item.deskName].compactMap { $0 }.joined(separator: " · "))
                                        .font(.footnote)
                                        .foregroundStyle(Palette.faint)
                                }
                            }
                            .padding(.vertical, 2)
                            .accessibilityElement(children: .combine)
                        }
                    }
                    ActionLink(title: "Open the brief on the web") { openURL(session.webURL("/")) }
                }
            }
        }
    }

    private func stat(_ value: Int, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(value)").font(.title2.weight(.semibold)).monospacedDigit().foregroundStyle(Palette.text)
            Text(label).font(.footnote).foregroundStyle(Palette.muted)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func today(_ home: CompanionHome) -> some View {
        if !home.today.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(title: "Today", trailing: "Pinned projects")
                    .padding(.top, 8)
                Card(padding: 0) {
                    VStack(spacing: 0) {
                        ForEach(Array(home.today.enumerated()), id: \.element.id) { index, pin in
                            if index > 0 { Divider().overlay(Palette.borderSoft).padding(.leading, 60) }
                            Button {
                                navigator.push(.board(pin.project.id))
                            } label: {
                                HStack(spacing: 14) {
                                    ProjectMark(project: pin.project, size: 32)
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(pin.project.name).font(.body.weight(.medium)).foregroundStyle(Palette.text)
                                        Text(pin.summary).font(.footnote).foregroundStyle(pin.facts.needsYou > 0 ? Palette.amber : Palette.muted)
                                    }
                                    Spacer()
                                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.faint)
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 12)
                                .frame(minHeight: 60)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
    }

    /// Mock-only: answers the first question so the screenshot shows the answered state.
    private func demoAnswer() async {
        guard app.demoRoute == .answer else { return }
        for _ in 0..<40 where model.home == nil { try? await Task.sleep(for: .milliseconds(100)) }
        guard let need = model.needsYou.first(where: { !$0.quickAnswers.isEmpty }), let option = need.quickAnswers.last else { return }
        try? await Task.sleep(for: .milliseconds(600))
        await model.answer(need, with: option)
    }
}

/// One thing that needs you. Questions offer their options inline; once sent, the card shows
/// the answer and never offers to send it again.
struct NeedCard: View {
    let need: CompanionHome.Need
    let state: HomeModel.AnswerState?
    var answer: (String) -> Void
    var act: () -> Void

    var body: some View {
        Card(tone: need.kind == .review ? .plain : need.kind == .failure ? .danger : .attention) {
            HStack(alignment: .firstTextBaseline) {
                Label(need.label, systemImage: icon)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(tint)
                Spacer()
                Text(need.project.name).font(.footnote).foregroundStyle(Palette.muted)
            }
            Text(need.title)
                .font(.title3.weight(.semibold))
                .foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
            Text(need.text)
                .font(need.kind == .question ? .body : .subheadline)
                .foregroundStyle(need.kind == .question ? Palette.text.opacity(0.88) : Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            answers
            ActionLink(title: actionTitle, systemImage: opensWeb ? "arrow.up.right" : "arrow.right", action: act)
        }
        .animation(.easeOut(duration: 0.18), value: state)
    }

    @ViewBuilder
    private var answers: some View {
        if !need.quickAnswers.isEmpty {
            switch state {
            case .sent(let option):
                VStack(alignment: .leading, spacing: 4) {
                    Label("Answered: \(option)", systemImage: "checkmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Palette.green)
                    Text("\(need.agent?.name ?? "The agent") is continuing.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                }
                .padding(.vertical, 6)
                .transition(.opacity)
            default:
                if state == .superseded {
                    Label("This question changed. Check it and answer again.", systemImage: "arrow.clockwise")
                        .font(.footnote)
                        .foregroundStyle(Palette.amber)
                }
                VStack(spacing: 8) {
                    ForEach(need.quickAnswers, id: \.self) { option in
                        Button {
                            answer(option)
                        } label: {
                            HStack {
                                Text(option).multilineTextAlignment(.leading)
                                Spacer(minLength: 8)
                                if case .sending(let sending) = state, sending == option {
                                    ProgressView().controlSize(.small)
                                }
                            }
                        }
                        .buttonStyle(ChoiceButtonStyle(selected: state == .sending(option)))
                        .disabled(isSending)
                        .accessibilityIdentifier("quickAnswer")
                    }
                }
                .padding(.top, 2)
                .sensoryFeedback(.selection, trigger: isSending)
            }
        }
    }

    private var isSending: Bool {
        if case .sending = state { return true }
        return false
    }

    private var opensWeb: Bool {
        need.kind == .limit || need.kind == .review || need.requiresSecureInput
    }

    private var actionTitle: String {
        switch need.kind {
        case .question: need.requiresSecureInput ? "Add keys on the web" : "Answer agent"
        case .failure: "Inspect issue"
        case .limit: "Raise limit on the web"
        case .review: "Review on desktop"
        case .other: "Open"
        }
    }

    private var icon: String {
        switch need.kind {
        case .question: need.requiresSecureInput ? "key" : "bubble.left"
        case .failure: "exclamationmark.triangle"
        case .limit: "gauge.with.needle"
        case .review: "arrow.triangle.branch"
        case .other: "circle"
        }
    }

    private var tint: Color {
        switch need.kind {
        case .review: Palette.accentText
        case .failure: Palette.red
        default: Palette.amber
        }
    }
}

/// A working agent in the Home strip.
struct WorkingCard: View {
    let agent: CompanionHome.Working

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(agent.project.name).font(.footnote).foregroundStyle(Palette.muted).lineLimit(1)
                Spacer()
                StatusTag(status: agent.status)
            }
            Text(agent.name).font(.headline).foregroundStyle(Palette.text).lineLimit(1)
            Text(agent.currentPlanStep ?? agent.status.label)
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
                .lineLimit(2, reservesSpace: true)
            BudgetBar(fraction: agent.fraction, atLimit: agent.spend >= agent.limit, near: agent.fraction >= 0.8)
                .padding(.top, 2)
            Text("\(Format.money(agent.spend)) of \(Format.money(agent.limit))")
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(agent.fraction >= 0.8 ? Palette.amber : Palette.faint)
        }
        .padding(14)
        .frame(width: 272, alignment: .leading)
        .background(Palette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Palette.borderSoft, lineWidth: 1))
        .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the agent")
    }
}
