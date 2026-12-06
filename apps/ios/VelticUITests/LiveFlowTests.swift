import XCTest

/// The whole phone flow against a real instance: sign in with a code, answer a question,
/// message an agent, move a task, start an agent, Ask Veltic, a live update and sign out.
/// Skipped unless TEST_RUNNER_VELTIC_LIVE_URL is set. A helper outside the simulator
/// approves the code it writes to VELTIC_SHOTS/code.txt and makes the live change once
/// live-ready.txt appears.
@MainActor
final class LiveFlowTests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment
    private var shots = URL(fileURLWithPath: NSTemporaryDirectory())

    func testRealFlow() throws {
        guard let instance = environment["VELTIC_LIVE_URL"] else {
            throw XCTSkip("Set TEST_RUNNER_VELTIC_LIVE_URL to run against an instance.")
        }
        shots = URL(fileURLWithPath: environment["VELTIC_SHOTS"] ?? NSTemporaryDirectory())
        try? FileManager.default.createDirectory(at: shots, withIntermediateDirectories: true)
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()

        // Start signed out.
        if app.navigationBars["Needs you"].waitForExistence(timeout: 6) { signOut(app) }

        // Sign in with a code against the instance, set under Advanced.
        XCTAssertTrue(app.buttons["Sign in with a code"].waitForExistence(timeout: 10))
        button(app, beginsWith: "Advanced").tap()
        let field = app.textFields["instanceField"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 60) + instance + "\n")
        shot("01-signin-advanced")
        app.buttons["Sign in with a code"].tap()
        let code = app.staticTexts["userCode"]
        XCTAssertTrue(code.waitForExistence(timeout: 20))
        let userCode = try XCTUnwrap(code.value as? String)
        try userCode.write(to: shots.appending(path: "code.txt"), atomically: true, encoding: .utf8)
        shot("02-code")
        XCTAssertTrue(app.navigationBars["Needs you"].waitForExistence(timeout: 180), "The code wasn't approved in time")
        sleep(2)
        shot("03-home")

        // Answer the first question on Home inline.
        let answer = app.buttons.matching(identifier: "quickAnswer").firstMatch
        if answer.waitForExistence(timeout: 10) {
            record("answered-with", answer.label)
            answer.tap()
            XCTAssertTrue(text(app, contains: "Answer sent").waitForExistence(timeout: 15))
            shot("04-answered")
        } else {
            record("no-question", "Home had no question to answer")
        }

        // Agents list, then Email sign-in: send a message.
        button(app, beginsWith: "Agents").tap()
        XCTAssertTrue(app.navigationBars["My agents"].waitForExistence(timeout: 10))
        sleep(1)
        shot("05-agents")
        button(app, contains: "Email sign-in").tap()
        XCTAssertTrue(app.navigationBars["Email sign-in"].waitForExistence(timeout: 10))
        sleep(2)
        shot("06-agent")
        let composer = app.descendants(matching: .any)["composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        composer.tap()
        let message = "Please keep the GitHub button below the email field."
        composer.typeText(message)
        app.buttons["Send message"].tap()
        XCTAssertTrue(text(app, contains: "keep the GitHub button").waitForExistence(timeout: 15))
        sleep(1)
        shot("07-agent-sent")
        button(app, beginsWith: "Changes").tap()
        sleep(2)
        shot("08-changes")
        app.buttons["Preview"].firstMatch.tap()
        sleep(1)
        shot("09-preview")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // A change made elsewhere arrives live: the helper pauses Review navigation (Aldera).
        XCTAssertTrue(app.navigationBars["My agents"].waitForExistence(timeout: 10))
        app.buttons["Filter by project"].tap()
        app.buttons["Aldera"].firstMatch.tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Review navigation")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        try "\(Date().timeIntervalSince1970)".write(to: shots.appending(path: "live-ready.txt"), atomically: true, encoding: .utf8)
        let paused = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Review navigation", "Paused")).firstMatch
        if paused.waitForExistence(timeout: 40) {
            record("live-seen", "\(Date().timeIntervalSince1970)")
        } else {
            record("live-seen", "not seen")
        }
        shot("10-live")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Showing")).firstMatch.tap()
        app.buttons["All projects"].firstMatch.tap()

        // Projects: Lumen's board, move a task, then start an agent on the board.
        button(app, beginsWith: "Projects").tap()
        XCTAssertTrue(app.navigationBars["Projects"].waitForExistence(timeout: 10))
        sleep(1)
        shot("11-projects")
        button(app, contains: "Lumen").tap()
        XCTAssertTrue(app.navigationBars["Lumen"].waitForExistence(timeout: 10))
        button(app, beginsWith: "To do").tap()
        sleep(1)
        shot("12-board")
        button(app, contains: "Empty state for a new workspace").tap()
        let move = app.buttons["In progress"].firstMatch
        XCTAssertTrue(move.waitForExistence(timeout: 5))
        sleep(1)
        shot("13-task")
        move.tap()
        XCTAssertTrue(text(app, contains: "Moved LUM-25").waitForExistence(timeout: 15))
        shot("14-moved")
        app.buttons["Start an agent in this project"].tap()
        let prompt = app.descendants(matching: .any)["startPrompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        prompt.tap()
        prompt.typeText("Add a loading state to the sign-in button.")
        sleep(1)
        shot("15-start")
        app.buttons["Start agent"].tap()
        XCTAssertTrue(app.navigationBars["Add a loading state to the sign-in button"].waitForExistence(timeout: 20))
        sleep(2)
        shot("16-started")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Ask Veltic from the centre button.
        // The centre button (the Agents toolbar + opens the same sheet).
        hittable(app.buttons.matching(NSPredicate(format: "label == %@", "Start an agent")), "Start an agent").tap()
        app.buttons["Ask Veltic"].firstMatch.tap()
        app.buttons["What needs me?"].tap()
        XCTAssertTrue(app.buttons["New conversation"].waitForExistence(timeout: 20))
        let stop = app.buttons["Stop answering"]
        let finished = NSPredicate(format: "exists == false")
        wait(for: [expectation(for: finished, evaluatedWith: stop)], timeout: 60)
        sleep(1)
        shot("17-ask")
        app.buttons["Close"].tap()

        // Sign out.
        signOut(app)
        XCTAssertTrue(app.buttons["Sign in with a code"].waitForExistence(timeout: 15))
        shot("18-signed-out")
    }

    private func signOut(_ app: XCUIApplication) {
        button(app, beginsWith: "You").tap()
        let signOut = app.buttons.matching(NSPredicate(format: "label == %@", "Sign out"))
        for _ in 0..<6 where !signOut.firstMatch.isHittable { app.swipeUp() }
        hittable(signOut, "Sign out").tap()
        sleep(1)
        // The confirmation dialog's button is the tappable one now; the row sits behind it.
        for index in stride(from: signOut.count - 1, through: 0, by: -1) where signOut.element(boundBy: index).isHittable {
            signOut.element(boundBy: index).tap()
            return
        }
        XCTFail("No Sign out confirmation")
    }

    private func button(_ app: XCUIApplication, beginsWith prefix: String) -> XCUIElement {
        hittable(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)), "starting \(prefix)")
    }

    private func button(_ app: XCUIApplication, contains text: String) -> XCUIElement {
        hittable(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", text)), "containing \(text)")
    }

    /// The first match a finger could tap, waiting up to ten seconds for one.
    private func hittable(_ query: XCUIElementQuery, _ description: String) -> XCUIElement {
        let deadline = Date().addingTimeInterval(10)
        repeat {
            for index in 0..<query.count where query.element(boundBy: index).isHittable {
                return query.element(boundBy: index)
            }
            usleep(250_000)
        } while Date() < deadline
        shot("failure")
        record("failure-tree", XCUIApplication().debugDescription)
        XCTFail("No tappable button \(description)")
        return query.firstMatch
    }

    private func text(_ app: XCUIApplication, contains text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func shot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        try? screenshot.pngRepresentation.write(to: shots.appending(path: "\(name).png"))
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func record(_ name: String, _ value: String) {
        try? value.write(to: shots.appending(path: "\(name).txt"), atomically: true, encoding: .utf8)
    }
}
