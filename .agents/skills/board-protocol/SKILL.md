---
name: board-protocol
description: Invariants for the shared project Kanban. Use when changing packages/board, task states/events or the boundary with private agent scheduling.
---

# Board engine protocol

`packages/board` is the only production module allowed to mutate `tasks.status`. Follow IMPLEMENTATION_PLAN.md §4. The static mockup simulates this state locally; it is not a production scheduler.

## Shared task state

```text
todo → doing → review → done
         ↑       │        │
         └───────┴────────┘ explicit return or reopen
```

- Authorize tenant and project membership. Validate expected task version to handle concurrent edits; persist the transition and sanitized public event atomically.
- Tasks have a human assignee and may span several same-project repositories. Several private agents may work on one task. A shared task is not a globally exclusive worker claim.
- Public task events include only intentional shared fields and outcomes. Do not include agent prompts, private model events, terminal output, private repository refs, private links or another developer’s agent name.
- Code review is an explicitly published snapshot. Moving a card to Done alone never merges code; merge requires the Git service and its revision/policy checks.

## Private scheduling

Private agent execution leases, capacity reservations, retries and handoffs belong to `packages/agents`, not the shared board. Acquire capacity atomically; bound retries and preserve context across failure. Waiting or paused agents do not burn model execution capacity, but their app processes can remain running and billable. Do not stop the sandbox merely because a shared task is blocked.

Connected agents must have the same owner/project and explicit context/repository scopes. Cross-developer collaboration goes through shared tasks, published code and preview grants.

## Verification

Test concurrent version conflicts, invalid transitions, sanitized public event payloads, foreign-project access, two users sharing a task without sharing workspaces, and crash-safe event/transition persistence. Test private lease/capacity races separately in the agent coordinator.
