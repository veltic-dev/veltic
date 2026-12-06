import SwiftUI
import UIKit
import VelticKit

/// Sign in with a code: the phone shows a code, you approve it in a signed-in browser.
struct SignInView: View {
    var notice: String?
    @Environment(AppModel.self) private var app
    @State private var model: SignInModel?
    @State private var showAdvanced = false

    var body: some View {
        Group {
            if let model {
                content(model)
            } else {
                Color.clear
            }
        }
        .onAppear {
            if model == nil { model = app.makeSignIn() }
            if app.demoRoute == .signinCode { model?.start() }
        }
        .onDisappear { model?.cancel() }
    }

    @ViewBuilder
    private func content(_ model: SignInModel) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                header
                if let notice, case .idle = model.flow.phase {
                    Card(tone: .attention) {
                        Label(notice, systemImage: "info.circle")
                            .font(.subheadline)
                            .foregroundStyle(Palette.text)
                    }
                }
                switch model.flow.phase {
                case .waiting(let code):
                    CodePanel(code: code, deadline: model.flow.deadline, unreachable: model.flow.unreachable > 0) {
                        model.cancel()
                    }
                case .requesting:
                    progress("Getting a code from \(model.instanceLabel)")
                case .approved:
                    progress("Approved. Loading your work")
                default:
                    start(model)
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 56)
            .padding(.bottom, 40)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 14) {
            Image("Logo")
                .resizable()
                .frame(width: 64, height: 64)
                .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 15, style: .continuous).strokeBorder(.white.opacity(0.1)))
                .accessibilityHidden(true)
            Text("Veltic")
                .font(.largeTitle.weight(.bold))
                .foregroundStyle(Palette.text)
            Text("Answer your agents, follow their work and start new ones from your phone.")
                .font(.title3)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func progress(_ text: String) -> some View {
        HStack(spacing: 12) {
            ProgressView().tint(Palette.muted)
            Text(text).font(.body).foregroundStyle(Palette.muted)
        }
        .frame(maxWidth: .infinity, minHeight: 120)
    }

    @ViewBuilder
    private func start(_ model: SignInModel) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if let problem = problem(model.flow.phase) {
                Card(tone: .danger) {
                    Label(problem, systemImage: "exclamationmark.circle")
                        .font(.subheadline)
                        .foregroundStyle(Palette.text)
                }
            }
            Button(retrying(model.flow.phase) ? "Get a new code" : "Sign in with a code") { model.start() }
                .buttonStyle(PrimaryButtonStyle())
            Text("You'll approve this phone in a browser where you're signed in to \(model.instanceLabel).")
                .font(.footnote)
                .foregroundStyle(Palette.muted)
            AdvancedInstance(model: model, expanded: $showAdvanced)
        }
    }

    private func retrying(_ phase: DeviceFlow.Phase) -> Bool {
        switch phase {
        case .expired, .denied, .failed: true
        default: false
        }
    }

    private func problem(_ phase: DeviceFlow.Phase) -> String? {
        switch phase {
        case .expired: "That code expired before it was approved. Get a new one."
        case .denied: "Sign-in was denied in the browser. Get a new code to try again."
        case .failed(let message): message
        default: nil
        }
    }
}

/// The instance address, for testing against a local API.
private struct AdvancedInstance: View {
    @Bindable var model: SignInModel
    @Binding var expanded: Bool
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                withAnimation(.easeOut(duration: 0.18)) { expanded.toggle() }
            } label: {
                HStack {
                    Text("Advanced").font(.subheadline.weight(.medium))
                    Spacer()
                    Text(model.instanceLabel).font(.footnote).foregroundStyle(Palette.faint)
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .rotationEffect(.degrees(expanded ? 180 : 0))
                }
                .foregroundStyle(Palette.muted)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Instance").font(.footnote.weight(.medium)).foregroundStyle(Palette.muted)
                    TextField("https://app.veltic.dev", text: $model.instanceText)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .focused($focused)
                        .accessibilityIdentifier("instanceField")
                        .onSubmit { _ = model.applyInstance() }
                        .padding(.horizontal, 14)
                        .frame(minHeight: 48)
                        .background(Palette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.borderStrong.opacity(0.6), lineWidth: 1))
                    if let error = model.instanceError {
                        Text(error).font(.footnote).foregroundStyle(Palette.red)
                    }
                    Text("For local testing, enter your computer's address, for example http://192.168.1.20:8787. Signing in to another instance keeps your app.veltic.dev session.")
                        .font(.footnote)
                        .foregroundStyle(Palette.faint)
                        .fixedSize(horizontal: false, vertical: true)
                    if !model.isDefaultInstance {
                        Button("Use app.veltic.dev") { model.resetInstance() }
                            .buttonStyle(QuietButtonStyle())
                    }
                }
                .transition(.opacity)
            }
        }
        .onChange(of: focused) { _, isFocused in
            if !isFocused { _ = model.applyInstance() }
        }
    }
}

/// The code, where to enter it, and the wait for approval.
private struct CodePanel: View {
    let code: DeviceCode
    let deadline: Date?
    let unreachable: Bool
    var cancel: () -> Void
    @Environment(\.openURL) private var openURL
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Card {
                Text("Enter this code on your computer")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Palette.muted)
                Text(code.userCode)
                    .font(.system(size: 44, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Palette.text)
                    .minimumScaleFactor(0.6)
                    .lineLimit(1)
                    .textSelection(.enabled)
                    .accessibilityLabel("Code \(code.userCode.map(String.init).joined(separator: " "))")
                    .accessibilityValue(code.userCode)
                    .accessibilityIdentifier("userCode")
                Button {
                    UIPasteboard.general.string = code.userCode
                    copied = true
                } label: {
                    Label(copied ? "Copied" : "Copy code", systemImage: copied ? "checkmark" : "doc.on.doc")
                }
                .buttonStyle(QuietButtonStyle())
                .sensoryFeedback(.success, trigger: copied)
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("On your computer, open \(Text(code.shortVerificationURI).foregroundStyle(Palette.text).fontWeight(.semibold))")
                    .font(.body)
                    .foregroundStyle(Palette.muted)
                Text("Sign in there if you aren't already, check the code matches, then choose Approve.")
                    .font(.footnote)
                    .foregroundStyle(Palette.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let url = code.approvalURL {
                Button {
                    openURL(url)
                } label: {
                    Label("Open in Safari", systemImage: "safari")
                }
                .buttonStyle(PrimaryButtonStyle())
            }
            TimelineView(.periodic(from: .now, by: 1)) { context in
                HStack(spacing: 10) {
                    ProgressView().tint(Palette.muted)
                    Text(unreachable ? "Can't reach the server. Still trying." : "Waiting for approval")
                        .font(.subheadline)
                        .foregroundStyle(unreachable ? Palette.amber : Palette.muted)
                    Spacer()
                    if let deadline {
                        Text("Expires in \(Self.clock(deadline.timeIntervalSince(context.date)))")
                            .font(.footnote)
                            .monospacedDigit()
                            .foregroundStyle(Palette.faint)
                    }
                }
            }
            Button("Cancel", role: .cancel, action: cancel)
                .font(.body)
                .foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
    }

    static func clock(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded(.up)))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}
