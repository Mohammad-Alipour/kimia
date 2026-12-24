# Phase 0 live validation evidence — Kimi Code CLI + ACP

- Date: 2026-12-24T22:00:18.675Z – 2026-12-24T22:01:10.178Z
- Machine: macOS 27.2.1 (Darwin 27.2.0), architecture arm64, host Node v26.15.1
- CLI: `/Users/example-dev/.kimi-code/bin/kimi`, version `2.11.0`, binary `Mach-O 64-bit executable arm64` (official native install from code.kimi.ai, symlinked to ~/.local/bin/kimi)
- ACP SDK: `@agentclientprotocol/sdk@1.9.0` (Apache-2.0). Upstream MoonshotAI/kimi-code repo main revision checked: `b301689e8edefbf63987905d85a26953dff8848a` (2026-12-24); its acp-server package declares `@agentclientprotocol/sdk: 1.5.0`. Selected 1.9.0 (same compatible 1.x line) and verified live.
- License evidence: Kimi Code CLI MIT License (Copyright (c) 2026 Moonshot AI), fetched from upstream LICENSE; ACP TypeScript SDK Apache-2.0. No upstream source copied into this repository. OpenBot Desktop PolyForm Noncommercial code/assets not used. Grok/Cursor assets not used.
- Auth: reused existing official OAuth login of Kimi Code Desktop in ~/.kimi-code without reading, copying or printing tokens. `kimi doctor` exit 0. PromptContent notice: one transient provider network retry (`TypeError fetch failed`) occurred in an early exploratory probe and Kimi retried itself; smoke itself passed with 0 failures.
- Fixture: fresh temporary directory under os.tmpdir() containing only synthetic public text files (hello.txt alpha=4242, note.txt). Cleaned after run. Raw session IDs are NOT persisted in committed evidence (only count).
- Script: `npm run smoke:acp` (`tsx scripts/smoke-acp.ts`). Raw machine-readable evidence: `docs/validation/smoke-evidence.json`.

## Results (15 PASS / 0 FAIL / 0 BLOCKED)

| Check | State | Duration (ms) | Observed |
| --- | --- | --- | --- |
| ENG-01.cli-version-arch | PASS | - | Kimi CLI 2.11.0 at /Users/example-dev/.kimi-code/bin/kimi (Mach-O 64-bit executable arm64) |
| ACP.negotiation | PASS | 302 | protocolVersion=1, agent=Kimi Code CLI@2.11.0 |
| ENG-03.session-config-negotiated | PASS | 5104 | mode=default, configIds=model,thinking,mode |
| ENG-03.model-switch | PASS | 5 | switched kimi-code/k3.2-flash -> kimi-code/kimi-for-coding -> kimi-code/k3.2-flash |
| ENG-03.invalid-option-rejected | PASS | - | Invalid model rejected with code=-32603: Internal error |
| ENG-04.real-prompt-and-stream | PASS | 7758 | stopReason=end_turn, chunks=1, contains4242=true |
| ENG-05.multi-turn-context | PASS | 1938 | stopReason=end_turn, responseExcerpt="8484" |
| SEC-01.permission-reject-write | PASS | 4939 | permission requested=true, fileUnchanged=true, stop=end_turn |
| SEC-01.permission-allow-once-write | PASS | 4389 | permissionRequested=true, fileExists=true, exactContent=true, stop=end_turn |
| ENG-05.cancel-and-recover | PASS | 9273 | cancelStopReason=cancelled, cancelLatencyMs=11, postCancelPrompt=end_turn |
| ACP.process-clean-shutdown | PASS | - | Process exit after stdin close: code=0, signal=null |
| ENG-05.resume-after-process-restart | PASS | 5661 | resume configOptions=3, recall4242=true, excerpt="4242" |
| ENG-05.load-history-replay | PASS | - | load returned config=3, replayUpdates=29, kinds=usage_update,user_message_chunk,agent_thought_chunk,tool_call,tool_call_update,agent_message_chunk |
| AGT-06.two-session-concurrency | PASS | 10384 | A=11 (end_turn), B=22 (end_turn), temporalOverlap=true |
| ENG-01.missing-workspace-error | PASS | - | nonexistent cwd rejected code=-32603: Internal error |

## Spec discrepancies observed vs documented
1. Unknown `session/set_config_option` value (`model = nonexistent/model-xyz`) was rejected with JSON-RPC **-32603** (`Internal error`) rather than the **-32602** stated in upstream ACP docs. Our adapter therefore matches error by code OR context and never assumes -32602.
2. `session/new` with nonexistent `cwd` also returned **-32603** (`Internal error`) in 2.11.0. Adapter maps and surfaces error message truthfully.
3. `session/update` emits additional update kinds beyond classic ACP v0.23 docs: `session_info_update` and `usage_update`, plus `notice` when client advertises `clientCapabilities.session.notices = {}` (we advertise notices so retry warnings do not pollute assistant chat bubbles). Adapter handles all SDK 1.9.0 variants and forward-compatible unknown types.
4. Capability matrix returned: `loadSession: true`, `sessionCapabilities: {list, resume, close, delete, fork, additionalDirectories}`, `promptCapabilities: {image: true, audio: false, embeddedContext: true}`, `mcpCapabilities: {http: true, sse: true}` (stdio also supported per docs), `auth.logout: {}`, `_meta.steering.supported: true`.
5. Modes negotiated: `default` ("Manual approvals; tools execute normally"), `plan`, `auto`, `yolo`. Kimi Bot policy only permits `default` and `plan` to enforce Always Ask default.
6. Skill discovery: `kimi acp` has no `--skills-dir` flag. Documented project skill roots are `<projectRoot>/.kimi-code/skills/` and `<projectRoot>/.agents/skills/`; user skills `~/.kimi-code/skills/` and `~/.agents/skills/`. Kimi Bot enables reviewed skills via owned symlinks in those documented roots (never touching global config or existing user skills).

## Platform findings
- Kimi Code Desktop 1.8.0 was installed at /Applications/Kimi Code.app, but no standalone `kimi` CLI existed on PATH or in ~/.local/bin. GUI apps on macOS do not inherit shell PATH. Kimi Bot discovers fixed safe absolute paths first and supports explicit binary picker override.
- Computer Use helper binaries (`kb-pty` via forkpty and `kb-cu-helper` via CGEvent/screencapture) compiled natively for arm64 and return truthful TCC status without prompting (`accessibility: false`, `screenRecording: false` until user explicitly grants in System Settings).

## Security-critical finding & adapter fix (post-Slice-0 GUI live verification)
- **Observed on Kimi CLI 2.11.0:** `session/new` returns `modes.currentModeId: "default"`, but if client skips calling `session/set_mode` because the reported mode already matches, engine `wire.jsonl` has **no `permission.set_mode` event** and a `Write` tool call executed **without `session/request_permission`** (reproduced in live GUI run; confirmed from session `wire.jsonl` comparison: permission-prompting session had `permission.set_mode mode:"manual"` while non-prompting session lacked it).
- **Fix applied in `packages/kimi-adapter/src/runtime.ts`:** `openSession` now **always** calls `session/set_mode` explicitly (`default` or `plan`) for every `session/new`, `session/resume` and `session/load`, never skipping on reported `currentModeId`.
- **Re-verified via `KimiRuntime` against real CLI 2.11.0:** Write reject -> `session/request_permission` received with `approve_once` / `approve_always` / `reject` options and file absent; Write allow-once -> permission requested and exact file content `R_OK` written; Bash reject -> permission requested (`Bash`) and file absent. Also documented in unit/integration regression test asserting explicit `session/set_mode` invocation.
- **Observed `messageId` reuse:** Kimi 2.11.0 assigns per-session sequential messageIds (e.g. `msg_0_2`), so two fresh sessions in the same conversation can emit the same `messageId`. Live streaming now persists assistant text keyed by unique app `turn_id` (`appendToTurnMessage`) rather than `messageId`, and timeline order uses insertion `rowid` / first-seen order rather than wall-clock `created_at` (immune to system clock adjustments).
- **Verified MCP forwarding of custom stdio server:** `wire.jsonl` confirmed real Kimi spawned `kimi-bot-teammate-gateway` (`dist/gateway/gateway.mjs`) via `ELECTRON_RUN_AS_NODE=1` and discovered its scoped tools.
