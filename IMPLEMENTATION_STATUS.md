# Implementation status — starting ledger
Last initialized: 2026-12-24.
This is the handoff starter, not implemented code. No live provider or macOS build has been run, and no remote has been created by this kit.

- Requested visibility: PRIVATE (confirmed).
- Repository name: kimi-bot; owner: PENDING confirmation on user's Mac.
- Local target: Apple Silicon macOS. Installed CLI version, capabilities, actual Kimi account state: NOT RUN.
- Baseline: docs only; product UI not implemented.

| Slice | State | Evidence | Owner/next action |
| --- | --- | --- | --- |
| 0 Provider and repo proof | NOT STARTED | none | Run real smoke and confirm GitHub owner |
| 1 Real desktop chat | NOT STARTED | none | After capability proof, implement vertical slice |
| 2 Agents/tasks/Git | NOT STARTED | none | Use verified adapter |
| 3 Memory/background/routines | NOT STARTED | none | Build durable scheduler |
| 4 Browser/terminal/MCP/skills | NOT STARTED | none | Implement scoped integrations |
| 5 Computer Use/DMG/hardening | NOT STARTED | none | Consent and signing prerequisites |
| 6 Optional remote/mobile | NOT STARTED | none | Separate scope and authorization |

## Live acceptance ledger (update with real evidence)
| Check | State | Version/environment | Evidence/notes |
| --- | --- | --- | --- |
| CLI path/version architecture | NOT RUN | — | — |
| ACP negotiation | NOT RUN | — | — |
| Official login and real prompt | NOT RUN | — | — |
| Real stream | NOT RUN | — | — |
| Permission reject/allow fixture | NOT RUN | — | — |
| Cancel/cleanup | NOT RUN | — | — |
| Reload/resume | NOT RUN | — | — |
| Supported model/option configuration | NOT RUN | — | — |
| Two-session concurrency (owner opt-in) | NOT RUN | — | — |
| Actual Mac app/DMG installation | NOT RUN | — | — |
| Signed/notarized release | NOT RUN | — | — |
| GitHub remote & CI | NOT RUN | — | — |

## How to update
Use PASS / FAIL / BLOCKED / NOT RUN per check. For features use IMPLEMENTED / PARTIAL / BLOCKED / NOT STARTED, linked to actual tests and requirements. No unobserved claims. Append dated slice update with branch, commit/PR URL, commands and results, limitations, decision and next step. Keep durable work progress across Kimi sessions. Put sanitized live validation details in docs/validation/ and do not add secrets or original real user logs.
