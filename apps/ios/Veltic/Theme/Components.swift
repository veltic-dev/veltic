import SwiftUI
import VelticKit

/// A bordered surface. Attention cards (questions, limits) are faintly warm, like the web.
struct Card<Content: View>: View {
    enum Tone { case plain, attention, danger, accent }
    var tone: Tone = .plain
    var padding: CGFloat = 16
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(background, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(border, lineWidth: 1))
    }

    private var background: Color {
        switch tone {
        case .attention: Palette.amberWash
        case .accent: Palette.accentWash
        default: Palette.panel
        }
    }

    private var border: Color {
        switch tone {
        case .attention: Palette.amberLine
        case .danger: Palette.redLine
        case .accent: Palette.accentBg
        case .plain: Palette.borderSoft
        }
    }
}

/// A small state dot; working agents breathe unless Reduce Motion is on.
struct StatusDot: View {
    var color: Color
    var pulsing = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 8, height: 8)
            .phaseAnimator(pulsing && !reduceMotion ? [1.0, 0.4] : [1.0]) { dot, opacity in
                dot.opacity(opacity)
            } animation: { _ in .easeInOut(duration: 1.1) }
            .accessibilityHidden(true)
    }
}

/// A dot plus a short label, always paired so color is never the only signal.
struct StatusTag: View {
    var status: WorkspaceStatus
    var atLimit = false

    var body: some View {
        HStack(spacing: 6) {
            StatusDot(color: Palette.status(status, atLimit: atLimit), pulsing: status == .running)
            Text(status.tag(atLimit: atLimit))
                .font(.footnote)
                .foregroundStyle(status == .waiting || atLimit ? Palette.amber : status == .failed ? Palette.red : Palette.muted)
                .lineLimit(1)
        }
    }
}

/// Spend against a limit.
struct BudgetBar: View {
    var fraction: Double
    var atLimit = false
    var near = false

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(Palette.raised)
                Capsule()
                    .fill(atLimit ? Palette.red : near ? Palette.amber : Palette.accent)
                    .frame(width: max(4, geometry.size.width * min(1, max(0, fraction))))
            }
        }
        .frame(height: 4)
        .accessibilityHidden(true)
    }
}

/// A project's mark: its initial on its identity color.
struct ProjectMark: View {
    var project: ProjectRef
    var size: CGFloat = 30

    var body: some View {
        let color = Palette.project(project.color)
        RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
            .fill(color.opacity(0.18))
            .overlay(RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).strokeBorder(color.opacity(0.35), lineWidth: 1))
            .overlay(Text(project.initial).font(.system(size: size * 0.46, weight: .semibold)).foregroundStyle(color))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

/// Initials in a circle, for You and the Home toolbar.
struct Avatar: View {
    var name: String
    var size: CGFloat = 32

    var body: some View {
        Circle()
            .fill(Palette.accentBg)
            .overlay(Text(Format.initials(name)).font(.system(size: size * 0.4, weight: .semibold)).foregroundStyle(Palette.accentText))
            .frame(width: size, height: size)
    }
}

struct SectionTitle: View {
    var title: String
    var count: Int?
    var trailing: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title).font(.headline).foregroundStyle(Palette.text)
            if let count { Text("\(count)").font(.subheadline).foregroundStyle(Palette.faint).monospacedDigit() }
            Spacer()
            if let trailing { Text(trailing).font(.footnote).foregroundStyle(Palette.faint) }
        }
        .padding(.horizontal, 4)
        .accessibilityAddTraits(.isHeader)
    }
}

/// Primary: the near-white action. Full width, 50 points tall.
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 50)
            .padding(.horizontal, 16)
            .foregroundStyle(Palette.onPrimary)
            .background(Palette.primary.opacity(isEnabled ? 1 : 0.35), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .opacity(configuration.isPressed ? 0.8 : 1)
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Secondary: a raised, bordered choice such as a quick answer. At least 48 points tall.
struct ChoiceButtonStyle: ButtonStyle {
    var selected = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .padding(.horizontal, 16)
            .foregroundStyle(isEnabled ? Palette.text : Palette.faint)
            .background(
                configuration.isPressed ? Palette.raisedHover : selected ? Palette.accentBg : Palette.raised,
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(selected ? Palette.accent.opacity(0.6) : Palette.border, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

/// A compact bordered button for secondary actions (Pause, Open on the web).
struct QuietButtonStyle: ButtonStyle {
    var tint: Color = Palette.text

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.medium))
            .frame(minHeight: 44)
            .padding(.horizontal, 14)
            .foregroundStyle(tint)
            .background(configuration.isPressed ? Palette.raisedHover : Palette.raised, in: Capsule())
            .overlay(Capsule().strokeBorder(Palette.border, lineWidth: 1))
            .contentShape(Capsule())
    }
}

/// "Answer agent →": the card's one link to act.
struct ActionLink: View {
    var title: String
    var systemImage = "arrow.right"
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).font(.subheadline.weight(.semibold))
                Image(systemName: systemImage).font(.footnote.weight(.semibold))
            }
            .foregroundStyle(Palette.accentText)
            .frame(minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Grey placeholder blocks while the first load runs.
struct SkeletonBlock: View {
    var width: CGFloat? = nil
    var height: CGFloat = 14
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        RoundedRectangle(cornerRadius: 6, style: .continuous)
            .fill(Palette.raised)
            .frame(width: width, height: height)
            .frame(maxWidth: width == nil ? .infinity : nil, alignment: .leading)
            .phaseAnimator(reduceMotion ? [1.0] : [1.0, 0.5]) { block, opacity in
                block.opacity(opacity)
            } animation: { _ in .easeInOut(duration: 0.9) }
    }
}

struct SkeletonCard: View {
    var lines = 3

    var body: some View {
        Card {
            SkeletonBlock(width: 120, height: 12)
            SkeletonBlock(width: 200, height: 20)
            ForEach(0..<lines, id: \.self) { index in
                SkeletonBlock(width: index == lines - 1 ? 160 : nil, height: 12)
            }
        }
        .accessibilityLabel("Loading")
    }
}

/// A calm empty or error state with an optional action.
struct EmptyState: View {
    var systemImage: String
    var title: String
    var message: String
    var actionTitle: String?
    var action: (() -> Void)?

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: systemImage)
                .font(.system(size: 30, weight: .regular))
                .foregroundStyle(Palette.faint)
                .padding(.bottom, 4)
            Text(title).font(.headline).foregroundStyle(Palette.text)
            Text(message).font(.subheadline).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            if let actionTitle, let action {
                Button(actionTitle, action: action).buttonStyle(QuietButtonStyle()).padding(.top, 6)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 32)
        .padding(.horizontal, 20)
    }
}

extension APIError {
    var title: String {
        switch self {
        case .offline: "You're offline"
        case .unauthorized: "Signed out"
        case .notFound: "Not available"
        case .decoding: "Update needed"
        default: "Something went wrong"
        }
    }
}
