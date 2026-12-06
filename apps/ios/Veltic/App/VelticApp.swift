import SwiftUI
import VelticKit

@main
struct VelticApp: App {
    /// `-VelticMock` runs on deterministic demo data; `-VelticRoute <screen>` opens a screen
    /// for screenshots (see DemoRoute).
    @State private var app: AppModel = {
        let arguments = ProcessInfo.processInfo.arguments
        return arguments.contains("-VelticMock") ? .mock(route: DemoRoute.parse(arguments)) : .live()
    }()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .tint(Palette.accent)
        }
    }
}

/// Signed out, signed in, or deciding which on launch.
struct RootView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            switch app.phase {
            case .launching:
                ProgressView().tint(Palette.muted)
            case .signedOut(let notice):
                SignInView(notice: notice)
                    .transition(.opacity)
            case .signedIn:
                if let session = app.session {
                    MainView(session: session)
                        .environment(session)
                        .transition(.opacity)
                }
            }
        }
        .animation(.easeOut(duration: 0.26), value: app.phase)
        .onAppear { app.launch() }
    }
}
