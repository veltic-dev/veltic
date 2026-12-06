# Security policy

## Report privately

Use GitHub private vulnerability reporting: open this repository's **Security** tab, choose **Advisories**, then **Report a vulnerability**. This requires the maintainer to enable private vulnerability reporting before publication.

You can also report by email to `security@veltic.dev`. Do not post vulnerabilities, credentials or private workspace content in public issues or pull requests.

Include the affected revision, impact, minimal reproduction and relevant deployment configuration. Redact secrets and other people's data. There is no guaranteed response time or bug bounty at present.

## Scope

Reports about Veltic's code and deployment boundaries are welcome, especially:

- Tenant, membership and owner privacy invariants, including direct URLs, Git objects, events, previews and terminal streams.
- Authentication, session handling, authorization and revocation.
- Sandbox isolation, scoped credentials, default-deny egress and integration brokers.
- Secret storage/redaction, durable operations and revision checks protecting shared changes.

[AGENTS.md](AGENTS.md) and [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) define these boundaries and remaining verification gates. Include whether a finding affects mock mode, live mode or both.

## Supported versions

Only the latest `main` is supported for security fixes. There are no maintained release branches yet. Self-host installation and hosted durability gates are still in progress.
