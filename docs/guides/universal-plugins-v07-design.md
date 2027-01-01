# Kimia v0.7.0 — Universal Plugin Ecosystem (Technical Design)

Status: **Implementation in progress** (`feat/v0.7-universal-plugins`, branched from `v0.6.1` / `a332fd2`)

## Goals

Extend Kimia's existing **Plugins / Skills / MCP** subsystem so Kimia can discover, install, configure, authenticate, test, enable, disable, update, scope, and uninstall **independent Kimia plugins** without requiring Kimi Code CLI to be installed — while keeping full compatibility with the existing official `kimi web` marketplace integration and all existing user data.

## Non-goals

- No cloud marketplace backend, no Kimia accounts, no commercial store or billing infrastructure.
- No duplicate Plugin Manager or extra sidebar navigation items.
- No cookie extraction, private session-token scraping, or automatic modification of third-party provider configs.
- No mutating operations against Cloudflare, Supabase, or GitHub without explicit user permission.

## Architecture

We reuse the existing primitives directly:

| Layer | Existing owner (reused) | New v0.7.0 addition |
| --- | --- | --- |
| Protocol | `packages/protocol/src/plugins.ts` | Universal plugin metadata, trust vs integrity separation, config/auth/compat/lifecycle schemas |
| Storage | `packages/storage/src/migrations.ts` | Migration `v7` (`universal_plugins_v07`) with `universal_plugins` table (backup-protected, transactional) |
| Secrets | `packages/core/src/mcp-secrets.ts` | Keychain-encrypted `secret-ref:` storage for plugin tokens/API keys (never returned to renderer or logs) |
| MCP runtime | `packages/tools/src/mcp.ts` & gateway | Native `mcp_servers` registration owned by `pluginId`; immediate session close & gateway token revocation on disable/disconnect/uninstall |
| Skills runtime | `packages/tools/src/skills.ts` | Owned skill installation under `<appDataDir>/skills-library/plugins/<pluginId>/` (never overwrites user skill dirs) |
| Core manager | — | `packages/core/src/plugins/{catalog,manager}.ts` (curated registry + lifecycle + security validators) |
| Kimi marketplace | `apps/desktop/src/main/kimi-plugins.ts` | Preserved intact; runs alongside universal catalog without breaking when Kimi CLI is absent |
| UI | `apps/desktop/src/renderer/views/PluginsView.tsx` | Keeps exact 4 tabs (`Discover`, `Installed`, `Skills`, `MCP Servers`) with details drawer (`Overview`, `Capabilities`, `Configuration`, `Permissions`, `Tools`, `Skills`, `Compatibility`, `Changelog`) |

## Trust vs. Integrity Separation

Every plugin entry tracks two **independent** properties:

1. **Publisher Trust** (`trustLevel`): `official_vendor` | `kimia_curated` | `community_github` | `local_untrusted`
2. **Integrity Verification** (`integrityStatus`): `verified_pin` | `unverified_remote` | `digest_mismatch` | `not_applicable`

Having a SHA-256 hash alone **never** implies a publisher is trusted; mismatched digests always fail closed.

## Curated v0.7.0 First-Party Plugins

| Plugin | Type | Official Source | Default Safety Mode |
| --- | --- | --- | --- |
| **Cloudflare** (`kimia.cloudflare`) | MCP (HTTP) | `https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/` | Read-only default; scoped API token / OAuth; mutating `search`/`execute` ops gated by explicit approval |
| **Supabase** (`kimia.supabase`) | MCP (HTTP) | `https://supabase.com/docs/guides/ai-tools/mcp` | `read_only=true` & explicit `project_ref` scope by default; feature groups selectable |
| **Superpowers** (`kimia.superpowers`) | Skills | `https://github.com/obra/superpowers` | Pure Markdown `SKILL.md` skills (Brainstorming, Planning, TDD, Systematic Debugging, Code Review, Execution); zero foreign agent hooks executed; MIT attribution preserved |
| **GitHub** (`kimia.github`) | MCP (HTTP/stdio) | `https://github.com/github/github-mcp-server` | Read-only default; optional repository allow-list; PR/Issue write & destructive ops require explicit permission |
| **Playwright** (`kimia.playwright`) | MCP (stdio) | `https://github.com/microsoft/playwright-mcp` | Isolated browser profile (never personal cookies/profile); pinned package version; checks Node.js prerequisite before install |
| **Context7** (`kimia.context7`) | MCP (HTTP) | `https://github.com/upstash/context7` | Official docs endpoint; optional API key for higher rate limits; zero account-management endpoints |

## Security Model

- **Install & update confirmation:** requires explicit `confirmed: true` validated by Zod in IPC; shows permissions, prerequisites, trust level, and integrity.
- **SSRF & URL validation:** remote MCP URLs must be `https://` and non-loopback/non-metadata/non-private (except explicit local plugins).
- **Path traversal & executable validation:** plugin IDs, skill names, and local paths are strictly canonicalized and bounded; untrusted executables are refused.
- **Untrusted data:** MCP tool outputs and Skill contents cannot alter Kimia approval policy or grant permissions.
- **Revocation:** disabling, disconnecting, or uninstalling a plugin revokes its owned MCP server trust/enablement, closes live sessions, and clears stored secrets on disconnect/uninstall.
- **Rollback:** failed updates restore the previous persisted plugin record and config verbatim and clean up temp files.

## Provider Compatibility Matrix

| Provider | MCP Plugins | Skills Plugins | Notes |
| --- | --- | --- | --- |
| Kimi Code (built-in ACP) | Supported | Supported | Native ACP + scoped gateway MCP + owned skill links |
| OpenAI / Codex | Partially supported | Requires configuration | Native CLI MCP config separate; Kimia gateway/tool-loop for API |
| Claude Code | Partially supported | Requires configuration | Native CLI MCP config separate; Kimia gateway/tool-loop for API |
| GapCode | Partially supported | Supported | Reads workspace skills; API mode uses Kimia tool loop |
| Cursor | Requires configuration | Requires configuration | Uses Cursor's own MCP config |
| Gemini CLI | Partially supported | Requires configuration | ACP MCP bridge when supported |
| Antigravity | Unsupported | Unsupported | Not executed inside Kimia |
| OpenCode | Partially supported | Requires configuration | ACP server MCP support |
| API-based models (OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Groq, Mistral, Custom) | Supported | Supported | Executed through Kimia's `runToolLoop` + approval cards |
| Local models (Ollama, LM Studio) | Partially supported | Supported | Depends on model tool-calling support |
