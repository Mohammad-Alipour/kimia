# Kimia Roadmap

Language: **English** · Companion: [README.md](README.md) · [CHANGELOG.md](CHANGELOG.md)

This roadmap is a living planning document, **not** a delivery commitment. Items under **Planned / Not Started** are ideas and directions only — **none of them are implemented or enabled in the app today**, and Kimia never ships placeholder or disabled UI controls for them.

## Shipped in Kimia `0.3.0` (publicly released 2026-12-28)

- Real Kimi Code CLI `2.x` integration over official ACP (`2.11.0` verified): handshake, official login flow, streaming, Always Ask permission allow/reject, cancellation and recovery.
- Persistent agents (bots), direct and group chats, `@mention` delegation, task DAGs and Git worktrees with explicit review and commit/draft-PR confirmation.
- Scoped local MCP gateway with per-session bearer tokens and Keychain-encrypted secrets (`safeStorage`), secret rotation/deletion and legacy/mixed plaintext migration.
- Browser workspace with agent tab leases and approval gating on `browser_click` and `browser_type` (including non-submit typing).
- Skills staging and review, memory FTS with confirmation states, cron routines, integrated PTY terminal and opt-in target-locked Computer Use leases with TCC gating.
- Custom GitHub Releases updater (`electron-updater` removed): Ed25519-signed manifest verified against a pinned public key, streaming SHA-256, anti-downgrade SemVer checks, guided install with SQLite backup, launch-health gating, Gatekeeper-pending backup retention and guarded rollback.
- Independent `arm64` (Apple Silicon) and `x64` (Intel) Ad-hoc-signed DMG and ZIP packages, Apache-2.0 license (`LICENSE` + `NOTICE`), English (default) and Persian (RTL) UI, pure-black Dark and Light themes, independent Dark/Light/System Dock App Icon picker.
- Public repository, public `v0.3.0` GitHub Release with signed manifest, GitHub-hosted `macos-15` CI/Release pipelines and the operational public Homebrew tap (`brew install --cask mohammad-alipour/tap/kimia`) with non-conflicting Homebrew-managed mode verified on a real Mac.

## Near-term maintenance & stabilization (small, tested increments)

1. **`0.3.1` maintenance release:** Homebrew Cask template formatting clean-up (`brew style`-clean output), repository documentation corrections following the public launch, and updated Release Notes packaging.
2. **Real-world updater validation:** end-to-end live update checks from `0.3.0` to a public patch release (detection, download progress, signature/SHA-256 verification, guided install, restart, data preservation, offline/cancel/retry behavior and safe rollback verification). Homebrew upgrade verified with a real `0.3.0 → 0.3.1` transition once published.
3. **Physical Intel (`x64`) runtime verification:** run and verify the Intel package on a real Intel Mac (or documented Rosetta environment) in addition to the existing structural `lipo` and `codesign` checks.
4. **Computer Use physical validation with TCC:** run owner-authorized native click/type/scroll checks with Accessibility and Screen Recording explicitly granted on a test Mac (not auto-granted; CI never simulates success).
5. **Tracked existing gaps (`IMPLEMENTATION_STATUS.md`):** `ENG-06` (context-usage header indicator, only if supported by negotiated ACP capabilities without fabricated numbers) and `AUT-04` (broader screen-action workflow teaching and redaction UX).
6. **Optional Apple Developer ID (not required):** only if the owner later decides to purchase a Developer ID certificate to reduce first-launch Open Anyway friction and stabilize Keychain ACLs. Ad-hoc releases remain supported by the pipeline (`use_developer_id`).

## Planned / Not Started (roadmap only — NOT implemented)

The items below are **future directions under consideration**. None of them exist in Kimia `0.3.x` code, none have user-facing switches today, and each requires a separate design proposal, threat model and explicit owner scope approval before any implementation begins.

- **Kimia user account (optional, never required for local use):** an optional account layer for users who want cross-device identity. Local-only use without an account must remain a first-class, full-featured path; no tracking or mandatory sign-in.
- **Secure settings synchronization across devices:** end-to-end encrypted sync of non-secret preferences and workspace layout across a user's Macs, with explicit conflict resolution, per-device opt-in and clear data residency. **Secrets are never synced in plaintext.**
- **GitHub connection and project synchronization:** deeper GitHub integration (e.g. authenticated GitHub operations, issue/PR awareness and optional project metadata sync across machines) using official OAuth / GitHub App flows with scoped, revocable permissions — never storing GitHub tokens in plain files or syncing private repository contents to third-party servers by default.
- **Synchronization of Skills, Plugins and MCP servers:** optional sync of skill definitions, plugin manifests and MCP server configurations (URLs, commands and non-secret settings). **MCP API keys and credentials remain local in macOS Keychain by default**; any credential sync would require explicit opt-in and end-to-end encryption with separate review.
- **Cloud computer / isolated cloud sandbox (proposal only — NOT implemented):** remote cloud computer environments for agents (analogous to Grok Bot's cloud computer settings). Requires real sandbox provisioning, isolation/audit guarantees and explicit owner cost/security review; Kimia deliberately shows no Cloud Computer UI today because local trusted execution is what exists.
- **Dedicated Secret Vault UI (proposal only — NOT implemented):** user-facing vault for logins, payments, contact details and environment secrets beyond today's encrypted MCP credential storage in macOS Keychain. Requires a separate threat model, per-item unlock/access policy and autofill design; no Vault tab or mock vault data is shipped.
- **Windows and Linux support:** packaging, native helper equivalents, path/permission models and CI coverage for Windows and Linux. Today packaging and native Swift helpers target macOS only; cross-platform support is a substantial future engineering track and will only be announced when real tested pipelines exist.
- **Additional model providers and engine options:** beyond the official Kimi Code CLI engine, supporting other officially documented ACP-compatible agents or model providers with their own official authentication and clear provider boundaries — never reverse-engineered endpoints, cookie scraping or silent API billing substitution.

## Longer-term hardening (not started)

- **`SEC-03` — OS-level sandboxing for tool execution:** evaluate real sandbox profiles (`sandbox-exec` or stronger isolation) to complement the Always Ask permission model. Current execution is explicitly disclosed as **trusted local, not an OS sandbox**.
- **Brand & legal review:** periodic review of third-party brand/asset attributions and `THIRD_PARTY_NOTICES.md` compliance on each release.
