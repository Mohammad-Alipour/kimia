# Universal AI Connectivity (v0.5.0)

Kimia `0.5.0` adds a unified multi-provider architecture so different agents can run on different AI platforms, APIs or local inference engines at the same time — all through official APIs, OAuth flows, ACP or documented CLI interfaces. No desktop app's cookies, tokens or private files are ever scraped, and the built-in Kimi Code ACP engine remains the default and is fully preserved.

## Architecture & Common Contract

All connection types sit behind one contract (`packages/protocol/src/providers.ts`) and one manager/runner pair in `packages/core/src/providers/`:

- **`UniversalProviderManager`** (`manager.ts`): owns the provider catalog (`catalog.ts`), connection CRUD, status probing, model discovery, official login terminals and per-agent engine assignments.
- **`UniversalTurnRunner`** (`executors.ts`): implements `ExternalTurnExecutor` and executes turns for non-default connections across five transport kinds:
  - `builtin-kimi` — existing built-in `Kimi Code` ACP engine via `TurnEngine` and `KimiRuntime` (full tool calls, approvals, MCP, skills, memory, session resume; untouched default path).
  - `api` — direct HTTP API providers (`apiStyle`: `openai` OpenAI-compatible SSE, `anthropic` Messages API SSE, `gemini` `streamGenerateContent` SSE, plus `ollama` local NDJSON chat).
  - `local` — local inference servers (Ollama native `/api/chat` + `/api/tags`, LM Studio `/v1/chat/completions` + `/v1/models`) with no account required.
  - `cli` — official headless CLI engines (`codex` via `codex exec --json` / `codex exec resume`, `claude` via `claude -p --output-format stream-json`, `cursor-agent` via `cursor-agent -p --output-format stream-json --trust --mode ask`). Session/thread IDs are captured from real CLI output and reused (`--resume` / `codex exec resume`) for multi-turn context.
  - `acp` — external Agent Client Protocol servers (`gemini --acp`, `opencode acp` including the official `opencode-cli` binary bundled in `OpenCode.app`, and `agy acp`) via `AcpProcess` stdio JSON-RPC. External ACP permission requests are bridged into Kimia's real approval cards (with digest, expiry, audit and cancel invalidation) — external agents never bypass Kimia approvals silently.

### Per-Agent Engines and Simultaneous Accounts

![Per-agent engine selector in Agent Profile](../media/v05-agent-engine-selector.png)

- Multiple connection profiles can be stored and active simultaneously (e.g., OpenAI API key + OpenRouter key + local Ollama + Claude Code session).
- Each agent's engine assignment (`{ connectionId, model }`) is stored in additive settings KV keys (`universalProviders.connections.v1` and `universalProviders.assignments.v1`) — **no SQLite schema migration or `schemaVersion` bump is required**. Switching an agent's engine closes its previous sessions so the next turn cleanly uses the new provider; unassigned agents keep using built-in Kimi (`default-kimi`).
- Agents that run on non-Kimi connections use the **same** `TurnEngine` queue, concurrency limits, `activeBySession` tracking, cancellation (`conversationCancel`), Emergency Stop gates, run bookkeeping and message persistence (`store.appendToTurnMessage`) and stream events (`message_upsert`) as built-in Kimi. External provider auth errors do **not** overwrite built-in Kimi's `engineStatus.authState`.

## Connection States (English UI)

UI badges use the exact required English labels (`providerConnectionStateLabel`):
`Installed`, `Available`, `Authentication Required`, `Connected`, `Ready to Use`, `Update Required`, `Unsupported`.
Status is computed from real evidence (official CLI status commands, live HTTP probes or real ACP handshakes), never hardcoded per card.

## Automatic AI Discovery (`Detected on this Mac`)

![Detected on this Mac in the real packaged v0.5.0 app](../media/v05-detected-on-mac.png)

`scanLocalAiTools` (`discovery.ts`) scans read-only, non-personal sources:

1. **Desktop apps:** reads `Contents/Info.plist` (`CFBundleIdentifier` and `CFBundleShortVersionString`) of `.app` bundles in `/Applications` and `~/Applications` only. It never launches apps, never reads app user-data folders, keychains, cookies or session files.
2. **CLI tools:** resolves executable binaries from `PATH` plus standard macOS install directories (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.kimi-code/bin`, etc.) and OpenCode's bundled `Contents/Resources/opencode-cli`. Runs `--version` (skipped for `agy`, which is never executed during scanning) and official read-only status commands (`codex login status`, `claude auth status`, `cursor-agent status --format json`) with short timeouts and a scrubbed `minimalChildEnv`. Email addresses and long tokens in CLI output are never surfaced in detail strings.
3. **Local servers:** probes loopback `http://127.0.0.1:11434` (Ollama `/api/tags` and `/api/version`) and `http://127.0.0.1:1234/v1/models` (LM Studio). Reachable servers show `Ready to Use` with their real model count.

Clicking **Connect** on a detected item opens the official setup flow for that provider (preselecting OAuth sign-in when the tool reports `Authentication Required`).

![Provider catalog with real methods and official docs](../media/v05-providers-catalog.png)

![Smart provider setup modal](../media/v05-provider-setup-modal.png)

## Provider Coverage and Official Connection Methods

| Required item | Real official methods implemented in Kimia | Honest limitations / product constraints |
|---|---|---|
| **OpenAI ChatGPT / Codex** | 1) OpenAI API key via official OpenAI REST API (no CLI needed). 2) Sign in with ChatGPT via official `codex login` OAuth inside Kimia's PTY terminal. 3) Existing authorized Codex session via `codex exec --json` (and `codex exec resume` for follow-ups). | ChatGPT/Codex desktop app has no public embeddable engine API for third-party apps; its stored session/cookies are never extracted. ChatGPT subscription OAuth (Codex) and metered OpenAI API billing are separate billing models. |
| **Anthropic Claude / Claude Code** | 1) Anthropic API key via official Messages API (`/v1/messages` SSE + `/v1/models`). 2) Sign in with Claude account via official `claude auth login` (interactive PTY terminal in Kimia — supports browser URL and paste-code input). 3) Existing Claude Code local session via `claude -p --output-format stream-json` (`--resume` on follow-ups). | Claude desktop app has no public embeddable engine API; cookies/tokens are never read. Headless Claude runs without permission bypass (`--permission-prompts none`), so tool prompts not already allowed are denied. |
| **Kimi / Kimi Code** | Built-in Kimi Code ACP engine (`kimi acp` — full tools, approvals, MCP and approvals) plus Moonshot AI API key connection (`https://api.moonshot.ai/v1` OpenAI-compatible). Kimi desktop app also detected passively. | Kimi desktop chat app is separate from the Kimi Code CLI engine. Moonshot platform API keys are billed separately from consumer Kimi subscriptions. |
| **Google Gemini / Gemini CLI** | 1) Gemini API key via official `generativelanguage.googleapis.com/v1beta` (`streamGenerateContent?alt=sse`, `x-goog-api-key` header, live `/v1beta/models` list filtered to `generateContent`). 2) Gemini CLI via official ACP (`gemini --acp`), with ACP `authenticate` and/or optional `GEMINI_API_KEY`. | Gemini CLI ACP requires Gemini CLI installed. ACP auth methods are discovered live from `initialize.authMethods`. |
| **Google Antigravity** | Official Antigravity CLI ACP server (`agy acp`), with official `agy acp --login` terminal sign-in, ACP `oauth-personal` (`authenticate`) or `GEMINI_API_KEY` support. Antigravity desktop/IDE apps are detected passively via `Info.plist` metadata. | Antigravity IDE/App internal conversations are not exposed as a public engine API; official external ACP access is Antigravity CLI (`agy acp`) and requires `agy` installed and signed in (or a Gemini API key). Per owner instruction, Antigravity (`agy` / Antigravity apps) was **never executed in automated tests** (scanner also never executes `agy --version`); runtime use on a user's Mac requires their own `agy` installation and sign-in. |
| **Cursor** | Official Cursor Agent CLI (`cursor-agent`): browser OAuth via `cursor-agent login` (PTY), Cursor API key via `CURSOR_API_KEY` (environment, never argv), or existing local session. Live model listing via `cursor-agent` where available and custom model IDs. | Cursor IDE has no public local third-party inference socket. Headless turns run in `--mode ask` (read-only Q&A) with `--trust` for workspace trust and without `--yolo`/`-f`, so shell/write actions are never auto-approved. |
| **OpenCode** | Official OpenCode ACP server (`opencode acp`), auto-discovered from PATH or `OpenCode.app/Contents/Resources/opencode-cli`, plus `opencode acp --login` terminal sign-in and model options from ACP `session/new`. | OpenCode manages its own provider credentials (`opencode auth login`); Kimia never extracts OpenCode's credential store. |
| **OpenAI (API)** | Official `https://api.openai.com/v1` OpenAI-compatible `/chat/completions` SSE + `/models` with API key. | Billed per OpenAI API token pricing. |
| **Anthropic (API)** | Official `https://api.anthropic.com/v1` Messages API SSE + `/models` with `x-api-key` and `anthropic-version`. | Billed per Anthropic API token pricing. |
| **Google Gemini (API)** | Official `https://generativelanguage.googleapis.com/v1beta` SSE streaming + `/models` list. | Project tier quotas (free/paid tiers depend on Google AI Studio key tier). |
| **OpenRouter** | Official `https://openrouter.ai/api/v1` OpenAI-compatible API + live model list with per-model pricing notes and **live `$0` free-model catalog** (`/api/v1/models`). | Live model/pricing catalog fetch works without a key; **running** any model on OpenRouter (including `$0` models) requires an OpenRouter API key. `$0` models are subject to OpenRouter free-tier rate limits and provider terms — never labeled unlimited. |
| **DeepSeek** | Official `https://api.deepseek.com/v1` OpenAI-compatible API + `/models`. | Paid per-token API pricing per DeepSeek rate card. |
| **Moonshot AI** | Official `https://api.moonshot.ai/v1` OpenAI-compatible API + `/models`. | Separate from consumer Kimi chat subscriptions. |
| **Groq** | Official `https://api.groq.com/openai/v1` OpenAI-compatible API + `/models`. | Free developer tier vs paid quotas depend on your Groq plan and per-model rate limits. |
| **Mistral AI** | Official `https://api.mistral.ai/v1` OpenAI-compatible API + `/models`. | Plan/free-tier availability per Mistral La Plateforme terms. |
| **Ollama** | Native Ollama HTTP API (`/api/version`, `/api/tags` real installed models, `/api/chat` NDJSON streaming) on `http://127.0.0.1:11434` (editable local URL). | No account or API key needed. Requires Ollama app or `ollama serve` running and models pulled locally; hardware RAM/VRAM limits apply. |
| **LM Studio** | Official OpenAI-compatible local server on `http://127.0.0.1:1234/v1` (`/v1/models`, `/v1/chat/completions` SSE). | No account or API key needed. Requires LM Studio local server started and models loaded/downloaded. |
| **OpenAI-Compatible / Custom Base URL / Custom Model Config** | Any OpenAI-compatible `baseUrl` with optional API key, auto `/models` discovery and manual `customModelsText` model IDs. | Base URL must be HTTPS for remote hosts; cleartext `http://` is only allowed for local loopback (`127.0.0.1`/`localhost`/`::1`). URLs with embedded credentials and link-local `169.254.*` metadata IPs are rejected. |

## Secrets, Security and Data Compatibility

- **API keys / tokens are encrypted with Electron `safeStorage` (macOS Keychain)** using Kimia's existing `SecretCipher` (`createElectronSecretCipher`, `kb-safe:v1:` envelope, historical `"Kimi Bot Safe Storage"` Keychain key preserved). Plaintext keys are never written to SQLite KV, JSON files or logs. Secret ciphertext lives only in the `secret_blobs` table addressed by a random UUID ref; public IPC objects expose only `hasSecret: boolean`, never ciphertext or `secretRef`.
- **Rotation & deletion:** updating a key encrypts the new value, writes the new blob and deletes the old blob in a single SQLite transaction. Saving the masked placeholder `__KB_SECRET_SET__` preserves the existing secret; `Clear` (`apiKey: ''`) revokes it. Deleting a connection deletes its secret blob and remaps assigned agents back to `default-kimi`.
- **Redaction:** HTTP and CLI error messages run through secret redaction (`redactSecretsInText`) before being surfaced or stored so a provider echoing a key in an error cannot leak it into chat notices.
- **CLI child processes** spawn with `shell: false` and a scrubbed `minimalChildEnv` (never inheriting all host shell env vars); secrets are passed via environment variables, not command-line arguments visible in `ps`. Prompts for Claude/Codex CLI are piped via `stdin` rather than long argv strings.
- **Data preservation:** Bundle ID (`ai.kimibot.desktop`), default data directory (`~/Library/Application Support/KimiBot`), database file (`kimi-bot.sqlite`), Keychain safe-storage identifiers and SQLite schema version (`4`) are unchanged. Existing conversations, agents, settings, skills, plugins and MCP secrets continue to work without migration; older 0.4.x builds simply ignore the additive provider KV keys.

## Free & Local Models Transparency

- Ollama `/api/tags` and LM Studio `/v1/models` return models actually installed/served on the user's machine — never a hardcoded fake model list.
- OpenRouter "live $0 models" filter uses OpenRouter's live `pricing.prompt` and `pricing.completion` numeric fields (`=== 0` for both); a model whose ID ends with `:free` but carries non-zero pricing is **not** marked free.
- Pricing notes (`$X / 1M input · $Y / 1M output`) are computed from live catalog `pricing` numbers where exposed.

## Verification Summary (v0.5.0 branch)

- **Unit / integration tests:** OpenAI-compatible SSE streaming (including split TCP chunk boundaries), Anthropic Messages SSE, Gemini SSE, Ollama NDJSON, URL security and key redaction run against real loopback HTTP servers. Full `Orchestrator` + SQLite + `TurnEngine` integration tests cover: Keychain blob sealing/rotation/deletion and zero plaintext leakage over IPC-shaped objects; two different agents running on two different providers simultaneously with persisted streaming and mid-stream cancellation; Claude JSONL session resume (`--resume` on turn 2); Cursor JSONL delta deduplication and safe `--trust --mode ask` flags (asserting no `--yolo`/`-f`); and external ACP over real stdio subprocess with real session model discovery and real Kimia permission cards resolved via `approvalDecide`.
- **Real non-fixture engine checks on macOS:**
  - Built-in **Kimi Code CLI 2.11.0 ACP smoke suite**: `15 PASS / 0 FAIL / 0 BLOCKED`.
  - **OpenCode ACP real handshake** using the official `OpenCode.app` bundled binary: handshake succeeded and returned **41 real models** from `session/new`.
  - **Cursor Agent real CLI**: workspace-trust and session-auth behavior verified on the actual installed `cursor-agent` binary; Cursor's real server response (`Your stored authentication is invalid` when its local token expired) is surfaced truthfully and classified as `Authentication Required` with a working official sign-in action rather than a fake response. Cursor turn execution after re-login requires an authenticated Cursor session on the user's machine (interactive browser OAuth cannot be completed non-interactively without the user's Google/OpenAI/Cursor account).
  - Real macOS AI discovery verified on the test Mac (`ChatGPT`, `Claude`, `Cursor`, `Kimi`, `Kimi Code`, `OpenCode` desktop apps via `Info.plist`, and `codex`, `claude`, `kimi`, `cursor-agent` and bundled `opencode-cli` CLIs with versions and real auth status).
- **Electron E2E (47 steps total):** existing 46 regression steps pass unchanged, plus step 47 which exercises catalog completeness/no `Coming Soon`/English-only UI, automatic discovery rendering, connecting a custom OpenAI-compatible endpoint through the real Setup modal, Keychain secret masking in the Edit modal, per-agent engine assignment through Agent Profile UI, a **real HTTP SSE chat turn streamed into a real chat bubble**, and a **real PTY OAuth login modal** flow (URL extraction, pasting code into PTY via `terminalWrite` and verifying child process output).
- **Explicitly not executed:** real paid OpenAI/Anthropic/Gemini API calls (require owner's real API keys and would incur cost; their wire protocols are tested against real HTTP servers and error/auth shapes), Antigravity execution (excluded per owner instruction), and real browser OAuth account consent for third-party accounts (requires the human user's interactive account login — the in-app PTY login path itself is tested end-to-end).
