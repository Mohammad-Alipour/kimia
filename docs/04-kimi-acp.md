# 04 — Kimi adapter integration contract

## Integration target
Use documented `kimi acp` from current supported Kimi Code 2.x; start a subprocess, communicate JSON-RPC over stdin/stdout, use stderr for redacted diagnostics. Prefer official ACP TypeScript SDK verified for actual version; never mix legacy `kimi-cli --wire` messages with 2.x. Treat published docs as reference; runtime negotiation controls feature exposure. Use `kimi --version`, `kimi --help`, `kimi doctor` as applicable, and official `kimi login` only when user authorizes login. Never access stored OAuth tokens or ask user to paste them into this app.

## Binary management and macOS discovery
1. User-selected absolute executable has precedence; validate version, ownership/provenance, executable bit, architecture; display path. Don't silently accept a malicious binary from workspace.
2. Search verified safe user/system executable locations from actual install docs and environment; Finder-launched process may not inherit shell PATH. Prefer a file picker and explicit path override over running arbitrary shell startup scripts or recursively scanning home.
3. If CLI not available or incompatible, display official install instructions and ask before initiating installation/upgrade. Do not silently downgrade or replace the user's installation or modify their Kimi data. For later managed binary distribution: signed/pinned release, architecture, hash and license verified against official release; no upgrade while jobs active.
4. Spawn without shell interpolation (`spawn(binary, ["acp"], { cwd, ... })`), args array, bounded env and timeout. Preserve only necessary env for official login/required toolchain, do not leak unrelated service keys or alter global config.
5. CLI may quit on stdin close or signal; supervise process, track actual PIDs, use graceful stop and bounded cleanup. Never kill unrelated Kimi processes. Keep stderr separate; do not log full user prompts/credentials.

## Protocol lifecycle
Validate using actual SDK types and current official spec. Names here are documented current/optional examples, not frozen shapes. Do not hand-roll unknown JSON shapes.
- `initialize`: negotiate actual protocol version, agent identity/capabilities, auth methods. Only advertise client features actually implemented.
- Auth: if required auth/error is returned (currently documented `authRequired`, -32000), provide official login launch. Kimi 2.x exposes a terminal/device-code flow through `kimi login`; CLI writes its own token. User completes login; recheck/reattach. Don't interpret command success as entitlement evidence. `logout` may affect same official account; warn and require explicit confirmation, don't remove tokens directly.
- `session/new`: choose canonical existing absolute workspace cwd, explicit allowed MCP servers/additional directories when supported. Persist external ID, cwd, capability snapshot, engine version, conversation mapping. Configure supported model/thinking/mode after receiving config options; choose least-privilege mode available.
- `session/load` / `session/resume`: if supported, same cwd as session list/mapping; load may replay history. Deduplicate message IDs/events; do not both append old replay and duplicate local messages. Prefer resume only where local history is complete and capability verified; otherwise load/reconcile. Extra directories only with explicit grants. Handle missing directories and schema changes.
- `session/prompt`: validated text and supported attachments; one active prompt per session; preserve request ID and expected run. Use neutral minimal context and cap size. Stream `session/update` into sanitized normalized text/tool/plan/diff/status events. Never require private model reasoning for UI: display user-visible summaries, tool statuses and actual output. Handle unknown updates forward-compatibly; preserve minimal diagnostic type without sensitive raw data.
- `session/request_permission` reverse RPC: map request ID to correct run/session; record typed pending action, description/arguments, cwd/scope, known offered options; UI offers only valid options. Never fabricate allow option IDs. Validate approval once and scope; deny/cancel/timeout return protocol-supported response, resolve all pending requests on process exit. Tool error is not success. No auto-approve merely because prompt says so.
- `elicitation/create` if advertised: structured user question. If unimplemented don't advertise; accept documented permission fallback. Never answer user questions based on a model guess.
- `fs/read_text_file`, `fs/write_text_file` and terminal methods only advertised if actually implemented and tested. Important: documented Kimi read fallback can bypass apparent client-side restriction when "not found"; terminal may run locally if capability not advertised. Enforced sandbox must be external to CLI and tested. Never turn a denied read into an ordinary not-found response.
- `session/set_config_option` / `session/set_mode`: use options offered by actual session, respond to configuration update events; no hardcoded selector values or hidden default changes. Unsupported model has explicit disabled/choose alternative state; no fallback without approval.
- `session/cancel`: notification interrupts, then await actual terminal state or bounded timeout. If uncertain cleanup mark interrupted; orphan detection. Prompt timeout disposition is distinct from user cancel: on timeout emit one terminal `turn_finished` (`stopReason: 'interrupted'`, `error.dataCode: 'TURN_TIMEOUT'`), mark the session recovery-required and drop all further session updates/permission requests from it, send `session/cancel` and wait a bounded grace period for the underlying `session/prompt` RPC to settle. If settlement is not proven within grace, retire (stop) the process and remove the live session record. Never auto-start queued prompts on a timed-out/quarantined session; new work resumes only after explicit recovery (`conversationRecoverSession` at app level or explicit `openSession` reopen/resume at runtime level). Each turn has at most one terminal outcome (also deduplicated across process exit and late RPC rejection). Explicit user `session/cancel` keeps current queue-clearing rules (`clearQueue` only when requested). Optional steering extension only after capability check; otherwise ordinary queued follow-up. `session/close`, `session/list`, `session/delete`, `session/fork`, `session/resume` optional by capability: deletion destructive and separate from app archive.
- Current docs state unsolicited/background session updates can arrive after a prompt completes. Route by session ID and current event/activity, persist without automatically marking new user task done. Explicitly test spontaneous updates and prevent cross-task leakage.
- Error handling: schema/unknown method, auth, network/transport, provider throttling, exhausted quota, cancellation, process exit, missing model and permission blocked. Record actual stop reason (including output limit or refusal); distinguish final completion from output truncation. Unknown provider failure remains unknown, not fabricated rate-limit status.

## Streaming persistence and IPC coalescing
- `TurnEngine` coalesces `text_delta` and `thought_delta` writes and stream notifications: the first chunk flushes immediately (low first-token latency), subsequent chunks within the same window (default 80 ms, `configureStreamBatching` for tests/diagnostics) accumulate in memory and flush once, and pending text flushes early past 32 KB.
- Forced flush happens before any non-delta event handling (`tool_call`, `tool_update`, `plan`, `turn_finished`, etc.), on matched turn settlement, session close, process exit, `TurnEngine.close()`, and on read-through (`Orchestrator.messagesGet` / `activitiesGet` call `flushPendingStreams()`). No `message_upsert` is fabricated for unflushed empty text.
- Each flush still emits a standard full-snapshot `message_upsert` (renderer replaces by `id`) inserted into `events` normally, so event ordering and `seq` rowid sequence stay intact without schema changes. Background text (`turnId: 'background'`, stored under `bg-<sessionKey>`) and active-turn text use separate pending entries. Hard power-loss/OS SIGKILL of Kimia itself can lose at most one unflushed window (≤ interval) of text in memory.

## Adapter boundary
Define an internal provider interface (names can change with implementation):
```ts
interface AgentProvider {
  probe(): Promise<ProviderAvailability>;
  connect(): Promise<ProviderCapabilities>;
  openSession(input: SessionSpec): Promise<ProviderSession>;
  loadSession(input: SavedSession): Promise<ProviderSession>;
  prompt(input: PromptSpec): Promise<TurnOutcome>;
  cancel(sessionId: string): Promise<void>;
  setOption(sessionId: string, option: SessionOption): Promise<void>;
  respondToPermission(input: PermissionDecision): Promise<void>;
  subscribe(listener: (event: ProviderEvent) => void): () => void;
  close(): Promise<void>;
}
```
Use discriminated event unions with versioned IPC DTOs. Optional operations must either be supported or return typed UnsupportedFeature; no silent no-op. Implement real adapter first; fake only for tests, deterministic simulated fragments/errors and mislabeled events. Handle NDJSON framing, partial chunks, UTF-8, max message length, backpressure, correlation, reverse RPC (while prompt pending), timeouts, cancellation, orphan cleanup and unknown methods via SDK or verified transport. Do not use PTY scrapers for agent streaming.

## Mandatory live smoke gate (Slice 0)
In a newly created temporary fixture repo with no proprietary code or secrets:
1. Record Mac architecture, OS, detected CLI path/version, package SDK version, supported protocol, repo/reference revision/date and exact safe test commands. Preserve redacted evidence under `docs/validation/phase-0.md`.
2. Start ACP subprocess, negotiate, record sanitized capabilities and supported auth methods; prove no token is needed by app beyond CLI's existing authorized login. If unavailable guide official login; no bypass.
3. Create fixture session; send minimal deterministic request such as summarize a tiny public test file; actually observe streamed message and terminal response, then second message preserving context. Save external session ID only in runtime test fixture, not public log.
4. Request an innocuous write on fixture under Always Ask (or documented mode), explicitly reject and verify file unchanged; repeat and approve once with user consent, verify exact content. If a write doesn't generate approval, mark enforcement gap and verify settings/capability; do not claim test passed.
5. Cancel a harmless longer turn, observe cancellation and no orphan process; reload/resume after restart and verify chat deduplication. Test missing path, invalid option, unavailable model/auth by safe fixture/simulator and real test only when practical; never deliberately exhaust quota.
6. Try two independent session prompts only after owner allows usage, note observed concurrency result and limits (not blanket entitlement). Test actual runtime output event mapping, background updates if feasible, timeout/crash/restart and MCP gateway against a harmless fixture server in later slices.
7. Record PASS/FAIL/BLOCKED/NOT RUN for each case, exact expected/observed behavior. If no real provider credentials/macOS, report honestly; pass unit tests do not prove live gate. Re-run when CLI/schema changes.

## Sources
See docs/01-research.md; re-open official current Kimi ACP contract and matching ACP schema during implementation.
