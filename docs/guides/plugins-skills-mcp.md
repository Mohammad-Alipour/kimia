Language: **English** · Back to [README](../../README.md) · Related: [Settings](settings.md) · [Security](security-privacy.md)

# Plugins, Skills & MCP Servers

Open **Plugins** from the button at the bottom of the left sidebar or native menu **File → Open Plugins…**. Everything lives in one standalone page with four tabs: **Discover**, **Installed**, **Skills**, and **MCP Servers**.

## Real backend (official `kimi web` local server)

Kimia does not scrape websites or use unofficial APIs for plugins. Plugin management talks to the official local Kimi Code server spawned on demand by the separately installed **Kimi Code CLI**:

- Kimia launches `kimi web --port <ephemeral> --no-open --json --log-level error` bound strictly to loopback (`127.0.0.1`), parses `{ origin, token }` from stdout and keeps the bearer token only in Electron main memory (never exposed to the renderer or logs).
- It calls the server's `/api/v1/plugins` endpoints (`GET /plugins/marketplace`, `GET /plugins`, `GET /plugins/:id`, `POST /plugins/preview`, `POST /plugins`, `:enable`, `:disable`, `:remove`).
- The child server uses a minimal scrubbed environment (no unrelated secret environment variables), stops after an idle timeout (default 3 minutes) and is explicitly disposed and killed on app quit so no orphan server remains.
- Marketplace installs and previews pass pinned `expected_version` and `expected_sha256` from the official marketplace catalog. The renderer **cannot** call install or remove without `confirmed: true` validated by Zod in the IPC contract.

## Discover

- **Live catalog:** lists the official and curated entries returned by your Kimi CLI marketplace (not hardcoded demo plugins). Card headers show the official icon, name, version, readable description, category tag (`Official` / `Curated`), `Paid` badge when applicable, and `Install` / `Update` action or `Enabled` / `Installed` state.
- **Filters & search:** category filter pills (`All`, `Official`, `Curated`, `Installed`) plus a search box over name, description and keywords. `Refresh` button re-fetches the catalog and installed list (`Refresh` icon spins while refreshing).
- **Icons:** official `icon_url` images are proxied by main over HTTPS only, size-capped (`512 KB`) and magic-byte verified (`PNG`, `JPEG`, `WebP`, `GIF`, or **sanitized SVG**). SVG sanitization removes `<script>`, `<style>`, `<foreignObject>`, frames/objects, `on*` handlers, `javascript:` URLs and external resource references before embedding as `data:image/svg+xml`. When an icon is still loading, unavailable or fails, plugins show distinct vector brand marks (Cloudflare, Supabase, Vercel, Chrome DevTools, etc.) or a theme-safe colored monogram — never broken images.

## Install, details and update flow

- Clicking **Install** or **Update** opens a confirmation modal showing the source and pinned `SHA-256` digest (and full pinned digest when present). Nothing is installed without clicking **Install plugin / Install update**.
- **Plugin details** (`Details` button or clicking a card title):
  - For **installed** plugins it queries local installed metadata (`pluginGetInfo`) — fast and works offline — listing real skills, MCP servers (transport, command/args or URL, environment variable **key names only**, never secret values), enabled state, hook/command counts and diagnostics, plus official icon and author/license/homepage from manifest when present.
  - For **marketplace previews** it uses the official server's preview endpoint with pinned version/SHA-256; unknown pre-install hook counts are labeled truthfully rather than fabricated as zero.
- Updates are detected by comparing installed version with marketplace version (`comparePluginVersions`): Discover shows **Update**, and **Installed** shows an Update button, update badge and summary banner for any installed plugin with a newer catalog version.

## Installed

- Lists all plugins installed for your Kimi user account (shared with Kimi Code CLI because plugins belong to the user account, not a single Kimia project). Shows version, `Enabled`/`Disabled` badge, skill/MCP/hook counts, `Local source` badge for non-catalog sources, and diagnostics if `state != 'ok'` or `hasErrors`.
- **Enable/disable switch:** toggles plugin state through the official server (`pluginSetEnabled`). New agent sessions pick up plugin changes on session start (already-running sessions may need a new session to load newly enabled MCP servers/skills).
- **Remove:** asks for confirmation, then calls `pluginRemove`. Errors from the server surface inline (never fake success).

### Offline and network failure behavior

- Marketplace requests use bounded timeouts and retries on transport errors. If the marketplace endpoint is unreachable or returns an error, **Discover** shows a clear error card with a working **Retry** button (`plugins-market-error`) and keeps your Installed tab usable.
- Because **Installed** and **Details (installed)** read from the local Kimi server and local filesystem, your installed plugins remain listed, icon-badged (via cached/official catalog URL or local icon/brand fallback) and manageable when the remote marketplace catalog cannot be reached.
- Icon downloads fail closed to brand marks/monograms (cached negatively for 60 seconds so failing URLs are not spammed).

## Skills tab

- Lists skills discovered from Kimi Code skill directories (`~/.kimi-code/skills`, `~/.agents/skills`, project skill folders) plus Kimia's own **app skills library** (`<appDataDir>/skills-library`), with scope, enabled status and review state.
- Custom skill authoring / import creates a reviewed `SKILL.md` entry in the library. **Staged** skills require explicit review & approval before enabling. **Enable** creates an owned symlink into the documented Kimi skill directory; **Disable** removes only Kimia-owned links and never deletes native user skill folders.
- Recorded browser workflows can be saved as staged skill drafts and replayed only after explicit review and confirmation.

## MCP Servers tab

- Manage custom MCP server definitions (transport `stdio` command/args or `http` URL, scope `global` or `project`, enabled state). Plugin-bundled MCP servers belong to their plugin and are shown with their plugin details.
- **Secrets in Keychain:** environment variable values marked secret (such as API tokens) are stored encrypted using macOS Keychain-backed `safeStorage` (or encrypted with app-managed secret cipher), never written in plaintext into `mcp.json` backups or diagnostics, and masked in API responses (`__KB_SECRET_SET__`).
- **Trust & connection testing:** `Test connection` spawns the MCP server / connects client to verify handshake and lists negotiated tools. Changing transport URL/command or rotating/deleting secrets **resets trust** so the server must be tested and explicitly trusted/enabled again before agent sessions can use it (prevents silent command/endpoint hijack).
- **Agent scope filtering:** enabled MCP tools exposed to an agent session are filtered by that agent's scope and settings (`allowedMcpServerIds`, `allowBrowser`, etc.) through the scoped local MCP gateway, and disabling an MCP server or revoking scope immediately closes live sessions and revokes gateway tokens.

## Permissions & approvals

Plugins can bundle skills, MCP servers and hooks that run code on your Mac under your user account — only install plugins you trust. Kimia's **Always Ask** policy still gates non-read-only shell commands and file writes through client/ACP permission cards, and automatic `YOLO` mode is blocked by app policy.
