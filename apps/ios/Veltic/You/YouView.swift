import SwiftUI
import VelticKit

/// You: account, organization, instance, sign out, the build, and what this build can do.
struct YouView: View {
    @Environment(AppModel.self) private var app
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL
    @State private var confirmSignOut = false
    @State private var signingOut = false

    var body: some View {
        List {
            Section {
                HStack(spacing: 14) {
                    Avatar(name: session.me?.name ?? "", size: 48)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(session.me?.name ?? " ").font(.headline).foregroundStyle(Palette.text)
                        Text(session.me?.email ?? " ").font(.subheadline).foregroundStyle(Palette.muted)
                    }
                }
                .padding(.vertical, 6)
                .listRowBackground(Palette.panel)
            }
            Section("Organization") {
                row("Name", session.me?.accountName ?? "")
                row("Your role", session.me?.roleLabel ?? "")
                row("Projects", "\(session.projects.count)")
            }
            Section {
                row("Instance", InstanceURL.label(session.instance))
                if session.isMock { row("Data", "Demo data on this phone") }
                Button {
                    openURL(session.webURL("/settings/personal/sessions"))
                } label: {
                    Label("Signed-in devices on the web", systemImage: "arrow.up.right.square")
                        .foregroundStyle(Palette.accentText)
                }
                .frame(minHeight: 44)
                .listRowBackground(Palette.panel)
            } header: {
                Text("This phone")
            } footer: {
                Text("This phone's session works like a browser sign-in. You can sign it out here or from Settings on the web.")
            }
            Section("What works in this build") {
                ForEach(Self.works, id: \.self) { line in
                    Label(line, systemImage: "checkmark").foregroundStyle(Palette.text).font(.subheadline)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(line)
                        .listRowBackground(Palette.panel)
                }
                ForEach(Self.notYet, id: \.self) { line in
                    Label(line, systemImage: "clock").foregroundStyle(Palette.muted).font(.subheadline)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(line)
                        .listRowBackground(Palette.panel)
                }
            }
            Section {
                Button(role: .destructive) {
                    confirmSignOut = true
                } label: {
                    HStack {
                        Text("Sign out")
                        Spacer()
                        if signingOut { ProgressView() }
                    }
                }
                .frame(minHeight: 44)
                .disabled(signingOut)
                .listRowBackground(Palette.panel)
            } footer: {
                Text("Veltic \(Self.version) (\(Self.build))")
                    .frame(maxWidth: .infinity)
                    .padding(.top, 12)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenBackground()
        .navigationTitle("You")
        .confirmationDialog("Sign out of Veltic on this phone?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) {
                signingOut = true
                Task { await app.signOut() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your agents keep working. Sign in again with a code to come back.")
        }
    }

    private func row(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title).foregroundStyle(Palette.muted)
            Spacer()
            Text(value).foregroundStyle(Palette.text).lineLimit(1)
        }
        .font(.body)
        .frame(minHeight: 44)
        .listRowBackground(Palette.panel)
        .accessibilityElement(children: .combine)
    }

    static let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
    static let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "0"

    static let works = [
        "Sign in with a code from your browser",
        "Needs you: answer questions, see failures, limits and reviews",
        "Live updates while the app is open",
        "Your agents: progress, messages, pause, resume, stop and start",
        "Read-only changes and opening the app preview",
        "Project boards: move tasks and start an agent on one",
        "Start an agent with your default model and a limit",
        "Ask Veltic, with changes that wait for your approval",
    ]

    static let notYet = [
        "Not yet: notifications, widgets and Live Activities",
        "Not yet: phone review, merging and terminals",
    ]
}
