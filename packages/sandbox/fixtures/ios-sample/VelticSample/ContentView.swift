import SwiftUI

struct ContentView: View {
    @State private var tapped = false

    var body: some View {
        VStack(spacing: 16) {
            Text(tapped ? "Button tapped" : "Hello from Veltic")
                .accessibilityIdentifier("statusText")
            Button("Tap me") {
                tapped = true
            }
            .accessibilityIdentifier("tapButton")
        }
        .padding(24)
    }
}
