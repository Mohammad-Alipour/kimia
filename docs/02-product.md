# 02 — Product requirements

## Objective and users
Single-owner, multi-project desktop AI teammate workspace. First target: developer/product owner who runs Kimi Code on an Apple Silicon Mac, uses private GitHub/GitLab repositories and wants stable Tech Lead, Backend, Frontend, QA and DevOps teammates. General-purpose work is supported later via scoped browser, tools and connectors. The primary experience is assigning work in natural language and receiving usable/verifiable results.

Independent unofficial application, product name Kimi Bot, repo `kimi-bot`. Kimi is the default engine; there is no dependency on a Grok/OpenBot subscription. The product must never imply limitless usage, true 24/7 local execution, or official affiliation.

## Release horizons
R0: verified provider + local app. R1: useful persistent team with groups, Git, task control, memory and approvals. R2: daily driver with routines, browser/tool ecosystem, native installation. R3: separate opt-in remote execution/mobile/team sharing. R0-R2 are the requested desktop deliverable; R3 is a consequential extension but must stay in the roadmap. Every requirement below has a corresponding test/gate; later features remain visibly unavailable until shipped. No requirement can be marked done from a mock.

## Functional requirements and acceptance matrix
| ID | Requirement / deliverable | Slice | Observable acceptance |
| --- | --- | --- | --- |
| ENG-01 | Detect installed Kimi 2.x, version, engine path; explicit path override and official install instructions | 0–1 | Finder launch detects chosen binary; missing, old and broken versions have precise recovery |
| ENG-02 | Official account auth / sign-in, retry on expiry; no secret copying | 0–1 | real authorized prompt; expired/disconnected state returns sign-in flow |
| ENG-03 | Model, thinking and modes from negotiated config, not static list | 1 | changes actual session model/mode; unsupported option disabled; restart restores supported preference |
| ENG-04 | Stream real text, plan, tool activity, file diffs, notices, stop reasons, user questions, permission requests | 1 | visible incremental updates and correct end state on real prompt; no hidden reasoning requirement |
| ENG-05 | Session persistence and reopen/resume, cancel and steering if advertised | 1 | restart reopens same session; cancel interrupts; supported follow-up delivered exactly once; unsupported steering queues |
| ENG-06 | Usage and rate limits, capacity/backpressure | 2 | only actual provider values; unknown shows unavailable; throttled job pauses with reason; no implicit alternate provider |
| PRJ-01 | Create/edit/archive projects, select local folders, multiple repos, workspace rules and access | 1–2 | project and repo links persist; no writes outside granted target in enforced mode |
| AGT-01 | Create persistent agent with name, original avatar, role, instructions, model, scope, skills, tool settings | 1–2 | agent survives app launch and has its own profile and chat |
| AGT-02 | Create by natural language (draft profile then approve), role templates (Tech Lead, Backend, Frontend, QA, DevOps, General) | 2 | creation draft can be edited, saved; template is real session context, not a new model |
| AGT-03 | Agent direct chat, threads, pins, archive, delete/export, search, attachments and rename | 1–2 | persisted thread history and attachment; deleted app data handled with explicit provider-deletion choice |
| AGT-04 | Group chats/channels, @mention one or more agents, silent unless addressed or delegated | 2 | one message to chosen agent(s); uninvolved agents remain silent; message ordering stable |
| AGT-05 | Peer messaging, manager delegation, task receipt, read results and follow-up | 2 | Tech Lead assigns specialist real task, reference results and summarize; scoped tools reject unrelated agent |
| AGT-06 | Parallel runs, one active turn per session, concurrency cap, no infinite peer loops | 2 | independent jobs run concurrently within configured limits; same thread queues in order |
| JOB-01 | Durable task list, status, queue/priority, owners, dependencies, retry/recover, cancel, history and notifications | 2 | queued/running/waiting/failed/review states match real events; restart does not duplicate side effects |
| JOB-02 | Project-specific agent rules, execution defaults and approval policy | 2 | project instructions applied, permissions cannot be changed by delegated prompt |
| JOB-03 | Files, attachments, generated artifacts, previews and explicit export | 2–3 | artifact references real file, scoped preview, export and deletion; unsafe paths rejected |
| GIT-01 | Repo inspection, branch/worktree manager, diff and test results | 2 | simultaneous writers use unique worktrees, read-only review can inspect without changes |
| GIT-02 | Commit/PR workflows and review, GitHub/GitLab links; issue tracker (Linear/Jira) via approved auth/MCP | 3–5 | validate owner and branch, display actual diff, create draft PR only after approval; connector failure visible |
| MEM-01 | Persistent private agent memory, project shared memory and explicit user preferences | 3 | edit/reject/delete memories; provenance/permissions; restart persists; other projects cannot retrieve |
| MEM-02 | FTS search, selective context retrieval, summarization with source links, feedback-driven memory candidates | 3 | find prior decisions, budget context, memory drafts require confirmation; no model fine-tuning claim |
| SEC-01 | Approvals inbox (operation, arguments, workspace, agent, scope, expiration), deny, allow once, user question | 1–2 | unanswered requests wait/expire safely, rejection never executes, user approval not reusable outside scope |
| SEC-02 | Session/agent/project authorization, audit log, redaction, permission revocation, emergency stop | 2–3 | user revokes scope, blocked future actions; security events persist without secrets |
| SEC-03 | Enforced isolation option for untrusted workspaces / automation | 5–6 | separately provisioned VM or tested OS boundary with explicit mounts; no claim from worktree or IPC alone |
| AUT-01 | Native local background runner, menu bar, Dock, app lifecycle, launch at login opt-in | 3 | window close does not stop active task when enabled; real restart/reconciliation; Quit offers clear stop/keep-worker behavior |
| AUT-02 | Routines: manual/scheduled/event-capable, timezone, missed-run policy, pause/disable, bounded retries | 3 | opt-in schedule triggers once; restart/sleep behavior visible; no surprise catch-up or duplicates |
| AUT-03 | Proactive work: opt-in agent inbox monitoring, reminder on stalled handoff, periodic check | 3 | explicit scope/cadence, max budget, cooldown and stop control; no unbounded loops |
| AUT-04 | Workflow teaching/recording, workflow draft skill, edit/review/replay | 5 | visible recording indicator/stop; redact sensitive steps, approved replay with scoped tools, never record passwords |
| WEB-01 | Embedded browser panel, tab management, per-workspace profiles, manual login and agent browser tools | 4 | navigate, observe, click/form on harmless test site; profile separation; take over/revoke access |
| WEB-02 | Browser history/downloads/artifacts, screenshot, page inspect / structured snapshots; external-action approvals | 4 | browser action results verifiable; untrusted page cannot access desktop IPC; downloads quarantined for explicit use |
| DES-01 | Integrated terminal with workspace scope and results, process lifetime and cancellation | 4 | real command output/exit code, no renderer shell bridge; terminal commands subject to policy |
| DES-02 | Computer use: optional macOS Accessibility/Screen Recording, visible action log, exclusive per-target lease, takeover | 5 | system prompts obtained knowingly; only chosen target; stop on revoke/permission denial |
| EXT-01 | Skills manager: inspect, import, version, enable per scope, author/review/revoke | 4 | show exact files/hash, stage untrusted skill before enable; Kimi session sees only approved skill mechanism |
| EXT-02 | MCP manager: stdout/HTTP supported transports, per-workspace scope, auth, tool inventory, diagnostics | 4 | connect safe test MCP, request approval for sensitive action, deny untrusted server, report failure |
| EXT-03 | Connector presets for issue trackers, Git hosts and productivity tools; no mandatory separate paid service | 4–5 | approved official MCP/CLI/OAuth routes; permissions and unavailable connector state visible |
| DEV-01 | Original desktop UI, Quick Switch, ⌘K, keyboard navigation, dark/light/system, resilient loading states | 1–2 | usable 1024×720 and larger, no clipping; accessible tab order, reduced motion; IME/paste |
| DEV-02 | Settings/preferences, onboarding, local data location, export/backup diagnostics and privacy | 3 | export, backup/restore with dry-run, sanitized support bundle; no telemetry by default |
| DEV-03 | Native Apple Silicon `Kimi Bot.app` in `KimiBot-arm64.dmg`, versioning, update with verification and rollback instructions | 1/5 | drag app into /Applications; launch via Finder/Dock/Spotlight without manually opening Terminal; releases signed/notarized only with credentials; development artifact labeled |
| REM-01 | Explicit remote runner on separately configured machine and secure phone/web control | 6 | authenticated encrypted pairing, revocation, no wildcard access, tasks continue on awake remote host even when local laptop off |
| REM-02 | Optional additional ACP providers, provider-specific entitlement and model selection | 6 | user adds provider explicitly, no automatic substitution/billing or invisible uploads |
| REM-03 | Optional voice/text accessibility and collaboration/sharing | 6 | user-authorized capture, least privilege; no recording when disabled; secure membership and access revoke |

## Critical user journeys
- **First run:** detect engine → select CLI / install via official flow → auth check → project folder picker → create agent → real chat → approval → response and artifact.
- **Coding team:** create project with multiple repos → invite specialists → ask Tech Lead in DM/group → agent delegates with task brief and repo selection → create separate worktree per writer → live visibility → tests → review result/diff → user approves draft PR (no silent merge).
- **Routine:** create routine from prompt, review trigger/timezone/scope/budget → opt in → next scheduled run while host awake → notification/result → pause/edit/revoke. Sleep policy shown explicitly.
- **Browser collaboration:** choose tab/profile → user signs in manually → agent sees scoped page → approvals for external writes → user takeover → release lease → audit/download result.
- **Recovery:** provider throttles/exits or app restarts → accurate interrupted/waiting label → reconcile persisted session/task → user decides resume or retry if side effect uncertain → no duplicate execution.

## Non-functional requirements
- Reliability: crash-safe SQLite commits, idempotent commands, bounded queues and backoff, no data loss in ordinary shutdown/restart. Test sleep/wake and disk full handling.
- Latency: measure app cold start and input-to-render streaming overhead on target Mac; establish baseline before promising numbers. Batch high-frequency rendering and virtualize long histories. Record p50/p95 and RSS under 1/3/5 active sessions, without costly real load tests.
- Privacy: local-first by default; model/provider necessarily receives prompt and selected context; website sees browser traffic. Clear disclosure. Telemetry off, logs redacted, no credentials in SQLite.
- Accessibility: full keyboard operation, focus, labels, contrast, reduced motion, screen-reader cues for live messages (avoid reading every delta), RTL text support.
- Release: signed/notarized distribution only when authorized credentials available. Track missing real Mac or provider checks separately from automated tests.
