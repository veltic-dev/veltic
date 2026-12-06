import Foundation

/// Runs a refresh at most once at a time. Calls that arrive mid-refresh fold into one more
/// pass and wait for it. The work runs in its own task, so a SwiftUI `.task` being cancelled
/// (a new refresh generation, a tab switch) doesn't cancel the request halfway.
@MainActor
final class Coalescer {
    private var inFlight: Task<Void, Never>?
    private var again = false

    func run(_ work: @escaping @MainActor () async -> Void) async {
        if let inFlight {
            again = true
            await inFlight.value
            return
        }
        let task = Task { @MainActor [weak self] in
            repeat {
                self?.again = false
                await work()
            } while self?.again == true
            self?.inFlight = nil
        }
        inFlight = task
        await task.value
    }
}
