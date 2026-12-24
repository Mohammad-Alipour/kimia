# ADR-0002: Always Ask enforcement via client filesystem boundary and explicit session/set_mode

Date: 2026-12-25
Status: Accepted (derived from live Kimi 2.11.0 wire evidence and upstream source at exact release tag)

## Evidence & problem discovered during live verification
Two behaviors in official Kimi Code CLI **2.11.0** caused file writes to execute without `session/request_permission` despite session reporting `mode = default` ("Manual approvals"):

1. **Uninitialized permission mode on `session/new`:** When `session/new` reports `modes.currentModeId = "default"`, skipping `session/set_mode` left agent `wire.jsonl` without a `permission.set_mode` event and `Write` ran without asking. Calling `session/set_mode({ modeId: 'default' })` explicitly emits `permission.set_mode { mode: 'manual' }`.
2. **Built-in `git-cwd-write-approve` policy:** Even with `permission.set_mode: manual` present in `wire.jsonl`, `Write` inside a `git init` workspace still executed without `interaction.request`. Upstream source at tag `@moonshot-ai/kimi-code@2.11.0` explains why:
   - `packages/agent-core-v2/src/agent/permissionPolicy/permissionPolicyService.ts` evaluates policies in order: `[..., YoloModeApprove, DefaultToolApprove, GitCwdWriteApprove, BashReadOnlyApprove, FallbackAsk]`.
   - `packages/agent-core-v2/src/agent/permissionPolicy/policies/git-cwd-write-approve.ts` returns `{ kind: 'approve' }` for `Write` and `Edit` whenever every target path is inside the workspace `cwd` AND `findGitWorkTree(fs, cwd) !== null`. It applies **regardless of `manual` mode**.
   - Therefore, any git repository folder silently auto-approves built-in `Write`/`Edit` in Kimi's `manual` mode. Our non-git fixture tests passed permission checks because `findGitWorkTree` returned `null`; the git-repo GUI test exposed the gap.

## Decision
1. **Always send explicit `session/set_mode`** after `session/new`, `session/resume` and `session/load` (never skip because `currentModeId` already equals requested mode). Restrict modes to `default` and `plan` only; `auto` and `yolo` are blocked at adapter, core and UI levels.
2. **Advertise ACP client filesystem capabilities `fs.readTextFile` and `fs.writeTextFile` as `true` by default** (`fsCapable: true` in `TurnEngine`), routing Kimi file IO through `AcpHostFileSystem` (`packages/acp-server/src/acp-fs/acpFsService.ts` at the pinned tag):
   - `writeText` routes through client `writeTextFile` when `writeTextFile` is true. `appendText` requires both `readTextFile` and `writeTextFile` to avoid local fallback, hence both are enabled.
   - **`onFsWrite` policy in `TurnEngine`:**
     - If this exact canonical target path was already approved via `session/request_permission` (`allow_once` consumes 1 use; Kimi's own "Approve for this session" option grants a bounded count for that exact path only), consume and write without a second prompt.
     - Otherwise (including when Kimi internally auto-approved via `git-cwd-write-approve`), create an app-level **Approve file write** card (`kind: 'app_action'`) bound by SHA-256 digest to path, content length and preview, with explicit `Allow write once` / `Deny write` buttons and expiry timeout. Until the user explicitly clicks Allow, nothing is written. Reject/timeout/expiry throws `RequestError(-32603, ...)`.
     - Writes **outside** authorized workspace roots display an explicit red **OUTSIDE WORKSPACE** card and still require explicit per-action user approval (never pre-authorized by scope).
     - File writes use atomic write-to-temp + rename, preserving existing file permissions, and record audit metadata (no prompt or full file bodies in routine audit logs).
   - **`onFsRead` policy in `TurnEngine`:**
     - Reads are only allowed inside the session's workspace roots (`cwd` and approved `additionalDirectories`, canonicalized with `realpath` ancestor resolution so symlinks cannot escape).
     - Outside-scope reads throw `RequestError(-32603, ...)` — **never `-32002`** — because upstream `AcpHostFileSystem.readText` rethrows any error whose code is not `-32002` rather than treating it as not-found.
     - `-32002` is returned **only** when a file inside the authorized workspace genuinely does not exist on disk.
3. **Keep `terminal: false` at ACP client capabilities:** non-read-only Bash commands use Kimi's own `session/request_permission` bridge (verified live: command string and `approve_once`/`approve_always`/`reject` options delivered; reject prevented execution). Kimi's `bash-read-only` policy auto-runs statically provable read-only shell commands in `manual` mode — this is disclosed verbatim in UI composer/Security views and `README.md`, and never labeled as an OS sandbox.

## Consequences & residual trusted-local limits
- File `Write`/`Edit` operations cannot silently modify files in git or non-git workspaces without an explicit user click in Kimi Bot.
- This is still **trusted-local host execution**, not an OS sandbox: an approved shell command (e.g. Bash/python script) can write files itself once the user approves that shell command; users can review the full command in the permission card before approving. Enforced VM/OS isolation (`SEC-03`) remains explicitly unimplemented and disabled rather than claimed from worktrees or IPC checks.
