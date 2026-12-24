# 03 — Architecture and data ownership

## Decision: Electron + TypeScript, local-only first
Electron provides embedded Chromium browser surfaces, desktop lifecycle, mature packaging and a single-language stack compatible with the ACP SDK. Tradeoff: larger package/RAM than Tauri; measure, constrain browser processes, unload inactive views, do not spawn an engine per message. Tauri/Swift are viable if the owner prioritizes footprint over Chromium features; changing stack requires an ADR and acceptance of browser integration cost.

Prefer current supported Electron, Node, React, Vite, pnpm and a maintained SQLite driver (e.g. better-sqlite3 only after testing native rebuild/arm64 packaging); strict TypeScript, Zod or equivalent boundary validation, Vitest and Playwright/Electron integration tests, Electron Forge or builder chosen after a signed/unsigned bundle spike. Use lockfile and runtime compatibility evidence. No version guessing. No backend HTTP server, cloud DB, Docker requirement, or microservices for R0–R2.

## Components
```mermaid
flowchart TB
  R[React renderer / trusted local resources] <-->|Typed validated IPC| P[Minimal isolated preload]
  P <--> M[Electron main: app lifecycle + IPC]
  M <--> W[Single runtime owner: scheduler / agents / policy / event stream]
  W <--> D[(SQLite + migrations + local artifact storage)]
  W <--> K[Kimi adapter: ACP SDK + stdio process]
  K <--> B[Official installed Kimi Code CLI]
  W <--> G[Scoped git / worktrees / connectors]
  W <--> T[Scoped terminal and tool gateway]
  M <--> V[Sandboxed separate browser view / profile]
  W <--> V
```
Initially runtime owner may be an in-process service in Electron main with nonblocking I/O. Extract into a packaged local worker/supervised process only when app-window lifecycle and measured load demand it; keep one writer for SQLite and one owner for engine processes. A menu-bar app can keep main alive on window-close; in early slices Quit explicitly stops jobs. R2 worker persistence across full UI exit is a separate tested step. If worker IPC is introduced use user-only Unix domain socket with permissions, authenticated handshake, version negotiation and command scope. No unauthenticated loopback port. Crash recovery is database-based, not by pretending old process handles remain valid.

## Suggested repository layout (do not create empty abstraction layers)
```
apps/desktop/
  src/main/                 # app, windows, IPC, platform integration
  src/preload/              # typed allowlisted bridge
  src/renderer/             # pages, design system, state selectors
packages/
  protocol/                 # IPC and shared domain event DTOs
  core/                     # state machine, scheduler, approval/policy, project and agent services
  kimi-adapter/             # ACP transport, capability mapping, lifecycle, test fake
  storage/                  # DB migrations, transaction and query layer
  tools/                    # scoped git/MCP/terminal; browser adapter boundary
  ui/                       # only if genuinely reusable, otherwise renderer-local
test/                       # disposable fixtures, integration and real-provider smoke
scripts/                    # versioned smoke, packaging/verification scripts
docs/                       # evolving ADRs, validation and user docs
.github/workflows/          # CI after real commands exist
```
Start as a minimal pnpm workspace; avoid empty packages if actual responsibility not yet implemented. External references are not dependencies. Shared protocol has no Electron runtime dependency. Renderer never imports Node, DB, secrets, or raw process APIs. Bind UI to snapshots + stream; backend owns state and enforces authorization.

## Domain model and essential constraints
Use opaque locally generated IDs. UTC timestamps persisted; routines also keep user IANA timezone. Foreign keys on, migrations transactional, indexes for project/status/recent events. Use safe parameterized statements. Avoid storing raw arbitrary protocol content indefinitely; persist sanitized necessary events and message content separately. Suggested records:
- `projects(id,name,description,policy_id,archived_at)`; `repositories(id,project_id,canonical_path,remote_fingerprint,default_ref)`.
- `agents(id,project_id,name,avatar_seed,role,instructions,model_pref,scope,policy_id,status)`; templates are editable drafts; user vs system vs agent authority explicit.
- `conversations(id,project_id,kind,title,archived_at)`; participants; `messages(id,conversation_id,sender_id,thread_id,content,created_at,client_request_id)`; unique sender/request idempotency; direct and group membership enforced.
- `engine_sessions(id,agent_id,conversation_id,task_id,provider_id,external_session_id,cwd,extra_dirs,engine_version,last_capabilities,state)`; unique provider+external session; one in-flight prompt per session; no credential fields.
- `tasks(id,project_id,agent_id,conversation_id,parent_id,root_id,brief,priority,status,attempt,created_at,updated_at,lease,repo_id,worktree_id,client_request_id)`; unique idempotency key; dependency edges acyclic; bounded delegated depth and total child count.
- `runs(id,task_id,engine_session_id,attempt,status,started_at,finished_at,stop_reason,side_effect_state)`; tasks and runs separate; no auto replay of uncertain writes.
- `events(id,aggregate_id,seq,kind,sanitized_payload,created_at)`; monotonic cursor for stream replay, unique aggregate+seq; persist transitions and messages transactionally. UI snapshot with cursor + subsequent events; deduplicate by ID.
- `approvals(id,run_id,external_request_id,tool_identity,arguments_digest,scope,status,expires_at,decision,decided_at)`; once only, expire on engine restart; never grant via model message.
- `worktrees(id,repo_id,task_id,path,branch,base_commit,status)`; unique live writer per worktree, lease and user-approved cleanup.
- `memory_entries(id,owner_type,owner_id,body,source_ref,visibility,state,revision,created_at,updated_at)`; FTS index with scope filter; candidate vs confirmed; delete associated index entries.
- `routines(id,agent_id,trigger,timezone,scope,budgets,enabled,missed_policy,next_at,config_revision)`; `routine_runs(routine_id,scheduled_at,task_id,status)`; unique routine+occurrence; effective scope never silently expands.
- `attachments/artifacts` (owner/project, logical name, canonical app path, content type, size/hash, provenance, retention); skill manifests, MCP definitions, provider config refs, browser profile metadata; secrets stored outside DB in Keychain, not copied from Kimi.
- `audit_events` owner identity, action class, scoped target, outcome and minimal safe metadata; no prompt bodies or tokens in routine logs.
This is a proposed schema, not a command to create all tables at once. Introduce migrations with vertical slices and document real schema. Use SQLite WAL on local disk with tested backup/restore and checkpoint; no shared network DB files.

## Task lifecycle
```
QUEUED -> RUNNING -> COMPLETED
           |   |   -> WAITING_FOR_APPROVAL / WAITING_FOR_USER
           |   |   -> WAITING_FOR_DEPENDENCY / RATE_LIMITED
           |   |   -> FAILED / INTERRUPTED / CANCEL_REQUESTED
           |   -> NEEDS_REVIEW -> COMPLETED (owner accepts)
CANCEL_REQUESTED -> CANCELLED or INTERRUPTED (if outcome unknown)
Any nonterminal waiting state -> QUEUED or RUNNING only after valid resolution
```
Use explicit transition table; terminal states immutable except a new attempt. Approval waiting is independent from active engine occupancy; count actual occupied resources. Cancel notification and actual completion are distinct. For crash or lost connection, mark uncertain work INTERRUPTED, reconcile session history/worktree/process, never blindly resend a prompt. Persist approvals and exact task receipt before acknowledging. Process ownership and expensive work are recoverable. Concurrency cap defaults low (e.g. 2, locally configurable within provider terms); adapt backpressure to observed errors, not marketing limits.

## Agent orchestration
Profile = stored instructions and grants, not an engine instance. Session per agent conversation plus separate task sessions where useful; profile instructions are injected using a documented mechanism or explicit context, never hidden global config mutation. Build a local scoped MCP tool gateway (register only on supported session configuration after confirmation):
- `list_agents`, `delegate_task`, `get_task`, `read_task_result`, `send_message`, `request_review`, optional `attach_artifact`.
- Runtime assigns sender/project identity from trusted client/connection metadata, not agent-supplied author fields; validate target allowlist and permissions. No agent-created/edited grants.
- Return durable task IDs and use bounded waits/event summaries. Model-generated task spec is proposal, executor validates work scope and limits. Use DAG dependencies, child-result references and root-run budget. Block delegation cycles, self-delegation unless explicitly supported, duplicate idempotency keys, runaway replies and excessive fan-out.
- Group default: agents idle until direct @mention or explicitly delegated; manager can coordinate. Prevent every response reawakening all members. Notifications are selective.
- No automatic commit/push/merge from a generic response. Every potentially disruptive operation is separately classified/gated. Worktrees isolate normal edits, not filesystem/security.
- Context selection: project instructions + agent role + relevant confirmed memory + compact task references, bound by size/token budget when known; preserve provenance, separate untrusted contents. Prefer structured SQLite FTS initially, no vector service or model fine-tuning assumption.

## Background and remote
Local jobs survive closing the window if host remains awake and background mode enabled. Expose menu bar status and pause; Quit clearly distinguishes terminating vs keeping a separately installed runtime. Recovery after sleep/logout/crash is explicit. Schedule in app-owned worker with durable occurrence IDs and IANA timezone/DST rules; no double start. Login launch only opt-in with platform-supported method, reversible. An energized remote worker for actual 24/7 and remote clients is Slice 6, with encrypted pairing, revocable identity, authorization and explicit data placement; never mirror the local CLI's credentials.

## Data and events
Main/worker has command endpoints for snapshots, task/send/cancel/approve, agent/project CRUD, logs, file selection and policy. Avoid public generic `exec`, `readFile(anyPath)` or unrestricted IPC channels. Validate sender origin/window and payload; use opaque IDs and canonical authorized targets. Browser view must be separate from application UI and cannot call application preload. App-generated capability/approval events are not instructions. Test out-of-order, partial, duplicate and unknown provider updates. Use small batched UI updates and virtualized long conversations. Export only selected data with explicit destination and consent; raw diagnostic traces opt-in and redacted.
