import Foundation

/// The demo world from the mockups (Lumen, Ferryman, Kava, Aldera, BugNest), shaped exactly
/// like /v1 responses. Used by previews, screenshots and `-VelticMock`.
public enum MockData {
    public enum ID {
        public static let lumen = "3f6c1a2e-0b1d-4c8e-9a51-6d2f8e7a1b01"
        public static let ferryman = "3f6c1a2e-0b1d-4c8e-9a51-6d2f8e7a1b02"
        public static let kava = "3f6c1a2e-0b1d-4c8e-9a51-6d2f8e7a1b03"
        public static let aldera = "3f6c1a2e-0b1d-4c8e-9a51-6d2f8e7a1b04"
        public static let bugnest = "3f6c1a2e-0b1d-4c8e-9a51-6d2f8e7a1b05"

        public static let csv = "8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c01"
        public static let signin = "8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c02"
        public static let authAPI = "8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c03"
        public static let reviewNav = "8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c04"
        public static let reading = "8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c05"
        public static let dates = "8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c06"
        public static let filters = "8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c07"

        public static let lum21 = "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5d21"
        public static let lum19 = "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5d19"
        public static let review19 = "7c3f4e5d-8a9b-4c0d-a1e2-f3a4b5c6d719"
    }

    public static let me = Me(
        userId: "user-pawel", name: "Pawel Nowak", email: "pawel@example.com", accountId: "acc-larkspur",
        accountName: "Larkspur", accountSlug: "larkspur", role: "owner", guest: false,
        prefs: ["today": [.string(ID.lumen), .string(ID.ferryman)]], prefsRevision: 3,
        projects: projects.map(\.ref), runtime: Runtime(mode: "mock", codingTools: [], model: "GPT-6 Astra"))

    public static let projects: [Project] = [
        Project(id: ID.lumen, name: "Lumen", key: "LUM", description: "Customer analytics for small teams", mark: "L", color: "violet", memberIds: ["user-pawel", "user-sarah"]),
        Project(id: ID.ferryman, name: "Ferryman", key: "FER", description: "Shipment tools and workflows", mark: "F", color: "sage", memberIds: ["user-pawel"]),
        Project(id: ID.kava, name: "Kava", key: "KAV", description: "A quieter place to read", mark: "K", color: "clay", memberIds: ["user-pawel", "user-sarah"]),
        Project(id: ID.aldera, name: "Aldera", key: "ACU", description: "Code review across related repositories", mark: "A", color: "sky", memberIds: ["user-pawel", "user-sarah", "user-olga"]),
        Project(id: ID.bugnest, name: "BugNest", key: "BUG", description: "Frontend failures and regression tests", mark: "B", color: "teal", memberIds: ["user-pawel"]),
    ]

    public static let repositories: [String: [Repository]] = [
        ID.lumen: [
            Repository(id: "9d0e1f2a-0000-4000-8000-000000000001", projectId: ID.lumen, slug: "lumen-web", name: "lumen-web"),
            Repository(id: "9d0e1f2a-0000-4000-8000-000000000002", projectId: ID.lumen, slug: "lumen-api", name: "lumen-api"),
        ],
        ID.ferryman: [Repository(id: "9d0e1f2a-0000-4000-8000-000000000003", projectId: ID.ferryman, slug: "ferryman", name: "ferryman")],
        ID.kava: [Repository(id: "9d0e1f2a-0000-4000-8000-000000000004", projectId: ID.kava, slug: "kava-ios", name: "kava-ios")],
        ID.aldera: [Repository(id: "9d0e1f2a-0000-4000-8000-000000000005", projectId: ID.aldera, slug: "aldera-web", name: "aldera-web")],
        ID.bugnest: [Repository(id: "9d0e1f2a-0000-4000-8000-000000000006", projectId: ID.bugnest, slug: "bugnest", name: "bugnest")],
    ]

    static func ago(_ minutes: Double, from now: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: now.addingTimeInterval(-minutes * 60))
    }

    static func workspaces(now: Date) -> [Workspace] {
        [
            Workspace(
                id: ID.csv, projectId: ID.ferryman, name: "CSV validation", status: .waiting, model: "Claude Sonnet 5.5",
                body: [
                    "progress": "Needs your choice on unknown columns",
                    "usage": ["model": 0.09, "compute": 0.03, "limit": 10],
                    "question": "Some customer files include extra columns we don't recognise. Should unknown columns be ignored, or should the whole import be rejected?",
                    "changeCount": 1,
                ], revision: 6, updatedAt: ago(4, from: now)),
            Workspace(
                id: ID.signin, projectId: ID.lumen, taskId: ID.lum21, name: "Email sign-in", status: .running, model: "GPT-6 Astra",
                body: [
                    "progress": "Connecting the sign-in form to the API",
                    "usage": ["model": 1.84, "compute": 0.42, "limit": 10],
                    "changeCount": 2,
                    "engine": "live",
                    "appRunning": true,
                    "live": [
                        "turn": "pending", "steps": 9, "planFor": 1,
                        "plan": [
                            ["id": "fields", "text": "Add the email field and validation", "status": "done"],
                            ["id": "api", "text": "Connect the form to the sign-in API", "status": "in_progress"],
                            ["id": "email", "text": "Send the magic link email", "status": "pending"],
                            ["id": "check", "text": "Check the flow in the browser", "status": "pending"],
                        ],
                    ],
                ], revision: 14, updatedAt: ago(1, from: now)),
            Workspace(
                id: ID.authAPI, projectId: ID.lumen, name: "Auth API", status: .running, model: "DeepSeek V4.1 Flash",
                body: [
                    "progress": "Testing token expiry and replay protection",
                    "usage": ["model": 3.96, "compute": 0.47, "limit": 5],
                    "changeCount": 4,
                ], revision: 9, updatedAt: ago(2, from: now)),
            Workspace(
                id: ID.reviewNav, projectId: ID.aldera, name: "Review navigation", status: .running, model: "GPT-6 Astra",
                body: [
                    "progress": "Refining keyboard navigation between files",
                    "usage": ["model": 0.21, "compute": 0.04, "limit": 10],
                    "changeCount": 3,
                ], revision: 4, updatedAt: ago(6, from: now)),
            Workspace(
                id: ID.dates, projectId: ID.bugnest, name: "Flaky date tests", status: .failed, model: "Claude Haiku 5.5",
                body: [
                    "progress": "Two date tests fail when CI runs in another time zone.",
                    "usage": ["model": 0.66, "compute": 0.18, "limit": 10],
                    "changeCount": 2,
                ], revision: 11, updatedAt: ago(26, from: now)),
            Workspace(
                id: ID.reading, projectId: ID.kava, name: "Reading mode", status: .paused, model: "Gemini 3.1 Pro",
                body: [
                    "progress": "Paused at its spending limit",
                    "pauseReason": "limit",
                    "usage": ["model": 4.62, "compute": 0.38, "limit": 5],
                    "changeCount": 6,
                ], revision: 21, updatedAt: ago(48, from: now)),
            Workspace(
                id: ID.filters, projectId: ID.lumen, taskId: ID.lum19, name: "Dashboard filters", status: .stopped, model: "GPT-6 Astra",
                body: [
                    "progress": "Stopped · files and app data retained",
                    "usage": ["model": 2.1, "compute": 0.35, "limit": 10],
                    "changeCount": 0,
                ], revision: 17, updatedAt: ago(180, from: now)),
        ]
    }

    static func tool(
        _ seq: Int, _ description: String, kind: String, name: String, input: String, status: String = "completed",
        ms: Double = 1400, step: String? = nil, at: String
    ) -> AgentEvent {
        var tool: [String: JSONValue] = [
            "id": .string("tool-\(seq)"), "name": .string(name), "label": .string(input), "input": .string(input),
            "description": .string(description), "kind": .string(kind), "status": .string(status), "startedAt": .string(at),
            "output": "", "durationMs": .number(ms),
        ]
        if let step { tool["stepId"] = .string(step) }
        return AgentEvent(seq: seq, kind: "tool", text: description, data: ["tool": .object(tool)], createdAt: at)
    }

    static func events(now: Date) -> [String: [AgentEvent]] {
        let t = { (minutes: Double) in ago(minutes, from: now) }
        return [
            ID.csv: [
                AgentEvent(seq: 1, kind: "user", text: "Validate uploaded CSV files before importing shipments, and explain anything you reject.", createdAt: t(32)),
                AgentEvent(seq: 2, kind: "agent", text: "I'll check the importer and the sample files first.", createdAt: t(31)),
                tool(3, "Read the shipment importer", kind: "read", name: "read", input: "{\"path\":\"src/import/shipments.ts\"}", ms: 120, at: t(30)),
                tool(4, "Read the sample CSV files", kind: "read", name: "read", input: "{\"path\":\"fixtures/customers/\"}", ms: 340, at: t(29)),
                tool(5, "Add header validation", kind: "edit", name: "edit", input: "{\"path\":\"src/import/validate.ts\"}", ms: 900, at: t(24)),
                tool(6, "Run the checks", kind: "command", name: "bash", input: "pnpm test import", ms: 8200, at: t(20)),
                AgentEvent(seq: 7, kind: "agent", text: "Required columns are validated now and 12 tests pass. Three customer files include columns the importer doesn't know.", createdAt: t(6)),
                AgentEvent(
                    seq: 8, kind: "question",
                    text: "Some customer files include extra columns we don't recognise. Should unknown columns be ignored, or should the whole import be rejected?",
                    data: ["options": ["Ignore unknown columns", "Reject the import"]], createdAt: t(4)),
            ],
            ID.signin: [
                AgentEvent(seq: 1, kind: "user", text: "Add email sign-in with a magic link to the web app and the API.", createdAt: t(58)),
                AgentEvent(seq: 2, kind: "agent", text: "This touches both repositories, so I'll work through a short plan.", createdAt: t(57)),
                AgentEvent(seq: 3, kind: "plan", text: "Plan", data: ["plan": [
                    ["id": "fields", "text": "Add the email field and validation", "status": "in_progress"],
                    ["id": "api", "text": "Connect the form to the sign-in API", "status": "pending"],
                    ["id": "email", "text": "Send the magic link email", "status": "pending"],
                    ["id": "check", "text": "Check the flow in the browser", "status": "pending"],
                ]], createdAt: t(57)),
                tool(4, "Read the login page", kind: "read", name: "read", input: "{\"path\":\"src/pages/login.tsx\"}", ms: 90, step: "fields", at: t(55)),
                tool(5, "Add the email field and its validation", kind: "edit", name: "edit", input: "{\"path\":\"src/pages/login.tsx\"}", ms: 1100, step: "fields", at: t(50)),
                tool(6, "Run the checks", kind: "command", name: "bash", input: "pnpm test login", ms: 6400, step: "fields", at: t(46)),
                AgentEvent(seq: 7, kind: "agent", text: "The email field validates on submit and all 8 checks pass.", data: ["stepId": "fields"], createdAt: t(45)),
                AgentEvent(seq: 8, kind: "plan", text: "Plan", data: ["plan": [
                    ["id": "fields", "text": "Add the email field and validation", "status": "done"],
                    ["id": "api", "text": "Connect the form to the sign-in API", "status": "in_progress"],
                    ["id": "email", "text": "Send the magic link email", "status": "pending"],
                    ["id": "check", "text": "Check the flow in the browser", "status": "pending"],
                ]], createdAt: t(44)),
                AgentEvent(seq: 9, kind: "system", text: "Handed the token endpoint to Auth API. It works on the server side in parallel.", createdAt: t(40)),
                tool(10, "Read the auth routes", kind: "read", name: "read", input: "{\"path\":\"lumen-api/src/routes/auth.ts\"}", ms: 80, step: "api", at: t(12)),
                tool(11, "Call the sign-in endpoint from the form", kind: "edit", name: "edit", input: "{\"path\":\"src/pages/login.tsx\"}", ms: 1500, step: "api", at: t(8)),
                tool(12, "Start the web app", kind: "start", name: "start_app", input: "{\"command\":\"pnpm dev\"}", ms: 2800, step: "api", at: t(5)),
                tool(13, "Run the checks", kind: "command", name: "bash", input: "pnpm test", status: "running", ms: 0, step: "api", at: t(1)),
            ],
            ID.authAPI: [
                AgentEvent(seq: 1, kind: "user", text: "Build the token endpoint for email sign-in, with expiry and replay protection.", createdAt: t(41)),
                tool(2, "Add the token table", kind: "edit", name: "edit", input: "{\"path\":\"src/db/tokens.ts\"}", ms: 700, at: t(36)),
                tool(3, "Add the verify endpoint", kind: "edit", name: "edit", input: "{\"path\":\"src/routes/auth.ts\"}", ms: 1300, at: t(22)),
                AgentEvent(seq: 4, kind: "agent", text: "Tokens expire after ten minutes and can be used once. Testing replay protection now.", createdAt: t(3)),
            ],
            ID.reviewNav: [
                AgentEvent(seq: 1, kind: "user", text: "Make it faster to move between files in a review with the keyboard.", createdAt: t(20)),
                AgentEvent(seq: 2, kind: "agent", text: "J and K now move between files; I'm adding focus rings next.", createdAt: t(6)),
            ],
            ID.dates: [
                AgentEvent(seq: 1, kind: "user", text: "Find out why the date tests fail on CI but pass locally.", createdAt: t(70)),
                tool(2, "Run the date tests in UTC", kind: "command", name: "bash", input: "TZ=UTC pnpm test dates", status: "failed", ms: 5100, at: t(30)),
                AgentEvent(seq: 3, kind: "check", text: "Check failed: 2 of 41 date tests fail when the time zone is UTC.", data: ["checkStatus": "failed", "revision": 11], createdAt: t(26)),
            ],
            ID.reading: [
                AgentEvent(seq: 1, kind: "user", text: "Add a reading mode with adjustable type size and a sepia theme.", createdAt: t(240)),
                AgentEvent(seq: 2, kind: "system", text: "Agent paused at its $5.00 spending limit. App processes keep running.", createdAt: t(48)),
            ],
            ID.filters: [
                AgentEvent(seq: 1, kind: "user", text: "Remember the dashboard filters between visits.", createdAt: t(400)),
                AgentEvent(seq: 2, kind: "agent", text: "Filters are saved per dashboard and restored on load. Shared for review as LUM-19.", createdAt: t(200)),
                AgentEvent(seq: 3, kind: "system", text: "Workspace stopped. Files and app data are kept.", createdAt: t(180)),
            ],
        ]
    }

    static func tasks(now: Date) -> [String: [BoardTask]] {
        let t = { (minutes: Double) in ago(minutes, from: now) }
        return [
            ID.lumen: [
                BoardTask(id: ID.lum21, projectId: ID.lumen, key: "LUM-21", title: "Email sign-in", description: "Let customers sign in with a magic link sent to their email.", status: .doing, assigneeUserId: "user-pawel", repos: ["lumen-web", "lumen-api"], revision: 5, updatedAt: t(30)),
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5d22", projectId: ID.lumen, key: "LUM-22", title: "Rate limit the auth API", description: "Limit sign-in attempts per address and per IP.", status: .todo, priority: "high", assigneeUserId: "user-sarah", repos: ["lumen-api"], revision: 2, updatedAt: t(90)),
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5d23", projectId: ID.lumen, key: "LUM-23", title: "CSV export for a date range", description: "Export the selected date range and show a toast when the file is ready.", status: .todo, assigneeUserId: "user-pawel", repos: ["lumen-web"], revision: 1, updatedAt: t(200)),
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5d24", projectId: ID.lumen, key: "LUM-24", title: "Mobile layout for charts", description: "Charts overflow on phones narrower than 390 points.", status: .todo, assigneeUserId: "user-pawel", repos: ["lumen-web"], revision: 1, updatedAt: t(300)),
                BoardTask(id: ID.lum19, projectId: ID.lumen, key: "LUM-19", title: "Remember dashboard filters", description: "Keep each dashboard's filters between visits.", status: .review, assigneeUserId: "user-sarah", repos: ["lumen-web"], revision: 8, updatedAt: t(120)),
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5d17", projectId: ID.lumen, key: "LUM-17", title: "Onboarding checklist", description: "", status: .done, assigneeUserId: "user-sarah", repos: ["lumen-web"], revision: 12, updatedAt: t(2000)),
            ],
            ID.ferryman: [
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5e01", projectId: ID.ferryman, key: "FER-8", title: "Validate CSV imports", description: "Reject or explain files the importer can't read.", status: .doing, assigneeUserId: "user-pawel", repos: ["ferryman"], revision: 3, updatedAt: t(40)),
            ],
            ID.kava: [
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5f01", projectId: ID.kava, key: "KAV-4", title: "Reading mode", description: "Adjustable type size and a sepia theme.", status: .doing, assigneeUserId: "user-pawel", repos: ["kava-ios"], revision: 4, updatedAt: t(300)),
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c5f02", projectId: ID.kava, key: "KAV-5", title: "Offline articles", description: "", status: .todo, assigneeUserId: "user-sarah", repos: ["kava-ios"], revision: 1, updatedAt: t(900)),
            ],
            ID.aldera: [
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c6a01", projectId: ID.aldera, key: "ACU-12", title: "Review navigation", description: "Keyboard navigation between files in a review.", status: .doing, assigneeUserId: "user-pawel", repos: ["aldera-web"], revision: 2, updatedAt: t(60)),
            ],
            ID.bugnest: [
                BoardTask(id: "5b2e3d4c-6f7a-4b8c-9d0e-1f2a3b4c6b01", projectId: ID.bugnest, key: "BUG-3", title: "Flaky date tests", description: "Date tests fail on CI in UTC.", status: .doing, assigneeUserId: "user-pawel", repos: ["bugnest"], revision: 6, updatedAt: t(70)),
            ],
        ]
    }

    static let reviews = [
        ReviewWaiting(id: ID.review19, projectId: ID.lumen, taskId: ID.lum19, taskKey: "LUM-19", taskTitle: "Remember dashboard filters", authorName: "Sarah", files: 2),
    ]

    static let brief = CompanionHome.Brief(newCount: 3, stillOpenCount: 2, items: [
        .init(id: "b1", title: "Checkout drops on Safari 26 when the card form autofills", problem: "Autofill clears the postcode field, so 4% of Safari checkouts fail.", severity: "p1", product: "Lumen", deskName: "Product watch"),
        .init(id: "b2", title: "Sign-up emails land in spam for Outlook addresses", problem: "The sending domain has no DMARC record.", severity: "p2", product: "Lumen", deskName: "Product watch"),
        .init(id: "b3", title: "The board loads slowly on projects with 400 tasks", problem: "Every card fetches its agent status separately.", severity: "p2", product: "Aldera", deskName: "Performance desk", change: "updated"),
    ])

    static let changes: [String: WorkspaceChanges] = [
        ID.signin: WorkspaceChanges(changes: [
            .init(
                repo: "lumen-web", file: "src/pages/login.tsx",
                base: """
                export function Login() {
                  const [email, setEmail] = useState('');
                  async function submit(event) {
                    event.preventDefault();
                    await fetch('/api/auth/password', { method: 'POST' });
                  }
                  return <form onSubmit={submit}>
                    <h1>Welcome back.</h1>
                    <input aria-label="Email address" value={email} onChange={e => setEmail(e.target.value)} />
                    <button>Continue</button>
                  </form>;
                }
                """,
                content: """
                export function Login() {
                  const [email, setEmail] = useState('');
                  const [error, setError] = useState('');
                  async function submit(event) {
                    event.preventDefault();
                    if (!email.includes('@')) return setError('Enter a valid email');
                    await fetch('/api/auth/email', { method: 'POST', body: JSON.stringify({ email }) });
                  }
                  return <form onSubmit={submit}>
                    <h1>Welcome back.</h1>
                    <input aria-label="Email address" value={email} onChange={e => setEmail(e.target.value)} />
                    <p role="alert">{error}</p>
                    <button>Continue with email</button>
                  </form>;
                }
                """),
            .init(
                repo: "lumen-api", file: "src/routes/auth.ts", base: "",
                content: """
                export async function requestLink(email: string) {
                  const token = await tokens.issue(email, { expiresIn: '10m', once: true });
                  await mail.send(email, linkFor(token));
                }
                """),
        ]),
    ]
}

extension MockData {
    /// Ask's scripted answers: what needs you, else what your agents are doing.
    static func askReply(for question: String) -> AskReply {
        let refs: [String: AskRef] = [
            "[agent:csv]": AskRef(kind: "agent", id: ID.csv, label: "CSV validation", status: "waiting", projectId: ID.ferryman),
            "[agent:dates]": AskRef(kind: "agent", id: ID.dates, label: "Flaky date tests", status: "failed", projectId: ID.bugnest),
            "[agent:signin]": AskRef(kind: "agent", id: ID.signin, label: "Email sign-in", status: "running", projectId: ID.lumen),
            "[task:lum19]": AskRef(kind: "task", id: ID.lum19, label: "Remember dashboard filters", status: "review", projectId: ID.lumen, key: "LUM-19"),
        ]
        if question.lowercased().contains("doing") || question.lowercased().contains("working") {
            return AskReply(
                text: "Three agents are working. [agent:signin] is connecting the sign-in form to the API and has spent **$2.26 of $10.00**. Auth API is testing replay protection, close to its $5.00 limit.",
                refs: refs, followups: [AskFollowup(label: "What needs me?", q: "What needs me?")])
        }
        return AskReply(
            text: "Two decisions are waiting. [agent:csv] asks whether to ignore unknown columns or reject the whole import, and [agent:dates] has a failing check in UTC. Sarah also shared [task:lum19] for your review.",
            refs: refs,
            followups: [
                AskFollowup(label: "What are my agents doing?", q: "What are my agents doing?"),
                AskFollowup(label: "Why did the date tests fail?", q: "Why did the date tests fail?", agentId: ID.dates),
            ],
            plan: .answer(
                id: "plan-csv-8", workspaceId: ID.csv, agentName: "CSV validation", seq: 8,
                question: "Should unknown columns be ignored, or should the whole import be rejected?",
                answer: "Ignore unknown columns"))
    }
}
