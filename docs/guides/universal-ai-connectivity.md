# Universal AI Connectivity & Providers Guide (v0.5.0)

> Status: **Implemented on PR #19 (`feat/v0.5-universal-connectivity`) — NOT merged, NOT tagged, NOT released.**
> Kimia is an independent desktop app; names and marks of third-party services are used only to identify them for interoperability.

## 1. Concepts and domain model

Kimia separates the provider domain concepts instead of conflating every CLI or app into its own "provider" card:

- **Provider**: grouped vendor/platform (`openai`, `anthropic`, `moonshot`, `google`, `cursor`, `opencode`, `openrouter`, `deepseek`, `groq`, `mistral`, `ollama`, `lm-studio`, `custom`). One provider groups its desktop apps, CLIs, agent engines and API.
- **Account / Connection**: a saved, named connection to a provider (`label`, `accountLabel`, `accountTypeLabel`, `methodOptionId`, transport config and encrypted `secretRef`). A user can add multiple accounts/connections for the same provider and use them simultaneously.
- **Model**: discovered live from the provider (`providersFetchModels` / model list endpoint / ACP `configOptions` / Ollama `/api/tags`), or custom-configured model IDs. `capabilities.modelSelection` is:
  - `list`: models come from the provider's real model list for this connection.
  - `freeform`: custom model IDs are accepted alongside any discovered list.
  - `engine-managed`: the agent engine chooses its own model (e.g. Codex CLI session); Kimia shows `Managed by <engine>` and never renders a fake model dropdown.
- **Agent Engine**: `engineId` / `engineLabel` (e.g. `kimi-code` via ACP, `codex`, `claude-code`, `cursor-agent`, `gemini-cli`, `antigravity`, `opencode`, or `*-api` for Kimia's own direct API tool loop).
- **Transport**: `builtin-kimi` (ACP), `api` (direct HTTPS OpenAI/Anthropic/Gemini API with Kimia tool loop), `local` (Ollama HTTP or LM Studio OpenAI-compatible HTTP), `cli` (official non-interactive CLI JSONL), `acp` (external ACP stdio server).
- **Capabilities** (`ProviderCapabilities`): `chat`, `streaming`, `toolCalling`, `agentLevel` (`full-agent` / `limited-agent` / `chat-only`), `modelSelection`. These are computed per connection and model and enforced by the Execution Engine (e.g. `executionMode: 'chat-only'` or Plan `permissionMode` never advertises side-effect tools and never runs writes).

### Connection states (exactly nine)

`Detected`, `Installed`, `Not connected`, `Authentication required`, `Connected`, `Ready to use`, `Connection expired`, `Unavailable`, `Unsupported` (internal enum values: `detected`, `installed`, `not_connected`, `auth_required`, `connected`, `ready`, `connection_expired`, `unavailable`, `unsupported`). Legacy 0.4 values (`available`, `authrequired`, `expired`) are normalized on read.

### Verification levels

`Configured` → `Authenticated` (official CLI status confirmed account auth) → `Connection verified` (live model-list or endpoint verification succeeded) → `Live tested` (a real turn or explicit Live test completed). Status text never claims "Live tested" from config presence alone.

## 2. Supported providers and official connection methods

| Grouped Provider | Connection methods implemented (`methodOptionId`) | Default Agent support | Model selection | Notes / official limits |
| --- | --- | --- | --- | --- |
| **OpenAI** (ChatGPT · Codex) | `openai-codex-oauth` (Continue with ChatGPT via official `codex login`), `openai-codex-device` (device code `codex login --device-auth`), `openai-codex-session` (Use local Codex), `openai-api-key` (direct OpenAI API) | Full Agent Support (API tool loop); Limited Agent Support (Codex CLI read-only sandbox) | `list` (API), `engine-managed` (Codex CLI) | ChatGPT Plus subscription is **not** OpenAI API credit. Codex CLI runs `sandbox_mode="read-only"` + `approval_policy="never"` on every turn **including resume**. |
| **Anthropic** (Claude · Claude Code) | `anthropic-claude-oauth` (official `claude auth login`), `anthropic-claude-session` (local Claude Code session), `anthropic-api-key` (Anthropic Messages API) | Full Agent Support (Messages API + Kimia tool loop); Limited Agent Support (Claude Code headless `--permission-prompts none`) | `list` (API), `engine-managed` (Claude Code) | Claude subscription ≠ Anthropic API credit. Claude CLI gets `--permission-prompts none` (and `--permission-mode plan` in Plan mode); never `--dangerously-skip-permissions`. |
| **Moonshot** (Kimi · Kimi Code) | `moonshot-kimi-builtin` (official Kimi Code ACP on this Mac), `moonshot-api-key` (Moonshot OpenAI-compatible API) | Full Agent Support (built-in Kimi ACP and Moonshot API tool loop) | `list` | Uses existing Kimi Code login via official ACP; API key billing is separate from Kimi subscription quota. |
| **Google** (Gemini · Gemini CLI · Antigravity) | `google-gemini-api-key` (Gemini API), `google-gemini-cli-acp` (`gemini --acp` with ACP `authenticate`), `google-antigravity-acp` (`agy acp` with API key or explicit user-triggered sign-in) | Full Agent Support (Gemini API + ACP agents) | `list` | **Antigravity is never executed by discovery or automated tests** (`agy` version execution skipped; filesystem lookup only). Users must explicitly initiate any Antigravity connection. |
| **Cursor** (Cursor · Cursor Agent) | `cursor-oauth` (Continue with Cursor), `cursor-api-key` (Cursor API key via env), `cursor-session` (local Cursor session) | Limited Agent Support (headless read-only `--mode ask --trust`) | `list` (from `cursor-agent --list-models` when available) | Cursor IDE has no public third-party local inference socket. Auth verified from structured `cursor-agent status --format json` only; non-JSON text is never marked authenticated. |
| **OpenCode** | `opencode-acp` (`opencode acp` stdio ACP, or bundled `opencode-cli` inside OpenCode.app) | Full Agent Support (ACP session + Kimia permission cards) | `list` | OpenCode owns its credentials; Kimia never reads its private token store. |
| **OpenRouter** | `openrouter-api-key` (`https://openrouter.ai/api/v1`) | Full Agent Support (tool-capable models) | `list` + live `$0` free-model discovery | Only models with verified zero pricing in live OpenRouter catalog are labeled `$0`. Rate limits still apply; OpenRouter account key required. |
| **DeepSeek** | `deepseek-api-key` (`https://api.deepseek.com/v1`) | Full Agent Support | `list` | Direct API key; paid per token on DeepSeek plan. |
| **Groq** | `groq-api-key` (`https://api.groq.com/openai/v1`) | Full Agent Support | `list` | API key; free tier availability is determined by account/provider, never promised by Kimia. |
| **Mistral AI** | `mistral-api-key` (`https://api.mistral.ai/v1`) | Full Agent Support | `list` | API key. |
| **Ollama** | `ollama-detected` (auto server `http://127.0.0.1:11434`), `ollama-manual` (custom server address) | Limited Agent Support (Ollama local tool calling via NDJSON stream + Kimia tool loop; depends on local model) | `list` (installed local models) | No account, no subscription, runs locally. Requires model pulled locally; Chat-only fallback is automatic if a model rejects tools. |
| **LM Studio** | `lm-studio-detected` (`http://127.0.0.1:1234/v1`), `lm-studio-manual` (custom address) | Limited Agent Support (local OpenAI-compatible tool loop where supported) | `list` | Local server must have local server mode started by the user. |
| **Custom provider** | `custom-openai-endpoint` (Base URL, optional API key or none, model IDs, Agent/Chat-only mode) | Full Agent Support (when model supports tool calling; truthful downgrade to Chat Only if rejected) | `freeform` | HTTPS required for remote hosts; plain HTTP allowed for loopback (`127.0.0.1`, `localhost`, `::1`) only. |
| **GapCode** (GapGPT · GapCode CLI) | `gapcode-oauth` (`gapcode login`), `gapcode-device` (`gapcode login --device-auth`), `gapcode-session` (read-only `~/.gapcode`), `gapcode-api-key` (GapGPT OpenAI-compatible API) | Limited Agent Support (CLI read-only sandbox); Full Agent Support (API tool loop) | `freeform` (CLI), `list` (API) | GapCode wallet and GapGPT API wallet are separate. CLI runs `sandbox_mode="read-only"` + `approval_policy="never"` on `exec` and `exec resume`; API keys are passed via stdin to isolated `GAPCODE_HOME` only. |

## 3. Tool-calling engine (API & Local connections)

When a connection uses `executionMode: 'agent'` on a tool-capable model, Kimia's `runToolLoop` (`packages/core/src/providers/tool-loop.ts`) runs real multi-step tool calling:

- Workspace tools: `read_file`, `list_directory`, `write_file`, `edit_file`, `run_command`.
- Streaming text & reasoning deltas are forwarded live to chat bubbles; tool calls and results emit real `tool_call` / `tool_update` cards.
- **Approval policy**: every side-effect tool (`write_file`, `edit_file`, `run_command`) requires a real Kimia approval card (`Allow once` / `Reject`). In Plan (`readOnlyPolicy`) mode side-effect tools are never advertised and any model attempt is blocked in code without asking or executing.
- **Path containment & isolation**: paths are resolved against the workspace root, `..` escapes rejected, symlink escapes checked via realpath of nearest existing ancestor, and workspaces inside or equal to Kimia's `appDataDir` are refused.
- **Workspace validation**: `TurnEngine.runExternalTurnJob` never substitutes Kimia's `appDataDir` for a missing workspace. Project/agent runs stop with `WORKSPACE_INVALID`; only standalone chat-only runs (`allowChatSandboxWithoutWorkspace`) use an isolated empty folder under `<appDataDir>/chat-sandbox/<conversationId>` (with `0700` permissions) and never run inside `appDataDir` itself.
- **Bounds & cancellation**: default max 12 steps per turn; AbortSignal is checked before and after model steps, during tool calls, and **again after approval resolves** (closing the cancel-during-approval race). Shell commands run in a process group with timeout and SIGTERM/SIGKILL group cleanup on cancel.
- **Graceful Chat Only fallback**: if a model rejects tool calling on the first request (`TOOLS_UNSUPPORTED`, before any side effect), the model is marked `supportsTools: false`, the user sees a notice, and the turn retries once in plain Chat Only mode.

## 4. Context transfer, provider switching & session isolation

- External session IDs are stored per `(conversationId, agentId, connectionId)`. Switching an agent's connection never passes the previous provider's session ID to a new provider.
- Switching connection requires explicit confirmation in the UI (`ContextSwitchModal`) and in the engine (`orchestrator.setAgentEngineAssignment` throws `CONTEXT_CONFIRMATION_REQUIRED` when `contextConfirmed` is false). No effect is applied on rejection/cancel.
- On confirmed switch:
  - Any active turn for that agent is safely stopped and previous external sessions for the agent are closed before assignment changes.
  - **Fresh (`fresh`)**: only messages created after the switch belong to the new session (so stateless HTTP APIs keep multi-turn continuity on subsequent turns without seeing pre-switch chat). Memory items from before the switch are **not** sent.
  - **Include conversation history (`with-history`)**: user explicitly consents to sending prior chat messages and query-matched saved memory to that provider. The UI states clearly that content leaves the Mac.
- Local chat history, memory and workspace files remain in Kimia's local database untouched.

## 5. Credentials, billing safety and authentication

- API keys are encrypted via Electron `safeStorage` (`SecretCipher`, `kb-safe:v1:`, Keychain item `Kimi Bot Safe Storage`) and stored in `secret_blobs`; only `secretRef` lives in settings KV. Plaintext keys never cross IPC to renderer, are never shown in Manage UI (inputs start blank), and error strings are redacted against known secrets.
- Rotation creates a new sealed blob, updates the reference transactionally, and deletes the old blob. Clearing (`apiKey: ''`) deletes the reference and blob.
- `Test Connection` verifies auth and fetches models (no model prompt). `Live test` sends a tiny real prompt (`Reply with OK only`): it is automatic for local/loopback servers, and **requires explicit user confirmation (`confirmedCost: true`) for non-local hosted APIs** to prevent unexpected billed usage. In automated tests paid external endpoints are never live-prompted without cost confirmation.
- Official login runs the vendor's own CLI login command (or ACP `authenticate`) in Kimia's login modal; Kimia never scrapes cookies, extracts tokens from desktop apps, or copies private app sessions.
- Direct account connection vs CLI: users with API keys (OpenAI, Anthropic, Moonshot, Gemini, OpenRouter, DeepSeek, Groq, Mistral, Custom) and local servers (Ollama, LM Studio) connect **directly without installing any CLI**. Account-based methods that rely on an official CLI OAuth flow (ChatGPT via Codex, Claude via Claude Code, Cursor, OpenCode, Gemini CLI ACP, Antigravity ACP) require that vendor's official CLI because the vendor exposes account OAuth programmatically through that tool; the UI labels this accurately and never shows fake OAuth buttons for services without official flows.

## 6. UI structure (Settings → Providers, inside existing sidebar)

1. Header: **Providers** — *"Connect your AI accounts and local engines."* + **Add provider** button (provider picker sheet).
2. **Connected**: clean rows (logo, provider name, account label, status dot + label, `Manage ›`) — no version strings, paths or badges.
3. **Detected on your Mac**: grouped by provider only for items actually detected on disk (read-only `Info.plist` + CLI lookup + loopback server probe), showing short labels (`ChatGPT · Codex`), `Connect` / `Configure` / `Manage` action based on real state, and subtle `Scan again` button. Detection is strictly read-only: it never launches apps, never installs anything, never logs in, and never executes `agy`.
4. **Explore providers**: search + filter (`All`, `Accounts & agents`, `API`, `Local`) and clean logo cards for all 12 non-custom providers (plus Custom section below). Custom popover/radio controls are used instead of browser `<select>` dropdowns in the entire Providers UI.
5. **Custom provider**: `Display Name`, `Base URL`, `Authentication` (API key / None), `Model`, `Test Connection` (reuses one draft connection on retries — never creates duplicate rows; `Discard draft` cleans up failed tests) and collapsible `Advanced settings` (extra model IDs, Agent vs Chat only).
6. **Manage Provider modal**: account label edit, connection status + verification level, default model custom menu, available model chips (`$0` tag only when pricing verified), `Test Connection`, `Live test` (with cost confirmation box on non-local endpoints), `Reconnect`/`Sign in`, `Add another account`, `Disconnect` (first reads `providersConnectionUsage` and shows affected agents plus a required replacement connection so assignments move with fresh context; built-in Kimi Code ACP offers sign-in/reprobe instead of Disconnect), and collapsed `Advanced settings & diagnostics` (Runtime Version, Protocol, Adapter Type, Supported Capabilities, Last Successful Verification, Endpoint, Executable Path, secret-free Diagnostics, key rotation/clear, binary/base-URL overrides, and Kimi engine Reprobe / Choose binary / Install guide).
7. **Agent Profile → Model & workspace**: custom Provider row + Model row + Workspace row (`AgentProviderSelector.tsx`). Provider picker sheet lists connected accounts, search, `Add another provider` and `Manage providers`. Model row opens custom model sheet (real models for that connection only), or displays `Managed by <engine>` for engine-managed engines. New Agent modal keeps its approved layout and adds a collapsed optional `Provider & model` selector applied after `agentCreate` with fresh context.

## 7. Troubleshooting

- **`Authentication required` after signing in via terminal**: click **Check status** in the connect sheet or **Test Connection** in Manage. Confirm the official CLI's own status (`codex login status`, `claude auth status`) reports logged in; Kimia never guesses auth from non-JSON output or email strings.
- **`Connection expired`**: OAuth/session token expired (detected from explicit expiry error text on a previously verified connection). Use **Reconnect / Sign in** to refresh through the official method.
- **`ENGINE_NOT_FOUND` on OAuth/CLI method**: that account method uses the official CLI. Either install the vendor's official CLI, set the binary path in Advanced settings, or choose an API-key/local method which does not need a CLI.
- **`COST_CONFIRMATION_REQUIRED` on Live test**: expected on non-local endpoints — click **Confirm & send** in Manage only if you accept potential token billing.
- **Ollama/LM Studio not connecting**: ensure the local server is running (`ollama serve` or LM Studio local server start) and models are pulled/loaded. Use **Enter server address manually** if running on a non-default port or another machine (HTTPS or loopback HTTP only).
- **Remote Base URL rejected**: remote endpoints must use `https://`; plain `http://` is allowed only for loopback addresses.
- **Agent didn't switch provider**: check whether you cancelled the context-transfer confirmation — Kimia intentionally leaves the assignment unchanged unless confirmed.

## 8. Verification performed (see `IMPLEMENTATION_STATUS.md` and final report for exact run output)

- `npm run lint`, `npm run typecheck`, `npm test` (Vitest unit + integration including `universal-providers.test.ts`, `universal-agent-tools.test.ts`, `universal-providers-extended.test.ts`, `provider-api-clients.test.ts`, `provider-discovery.test.ts`), `npm run test:e2e` (Playwright Electron with isolated fixture ACP and real UI interactions).
- `npm run smoke:acp` against real installed Kimi Code CLI 2.11.0 (15/15 PASS: real prompt, streaming, permission reject/allow, cancel, resume, concurrent sessions).
- Antigravity (`agy` or Antigravity apps) was **never executed** in development or tests. No paid external API prompt was sent without cost confirmation.
