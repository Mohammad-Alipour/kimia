# Kimia 0.4.0 Release Notes

**Release status:** Officially released on GitHub Releases: https://github.com/Mohammad-Alipour/kimia/releases/tag/v0.4.0 (tag `v0.4.0`). Packages are built from the exact merged tag commit and published with owner approval.

## Highlights

- **English-only interface, fully preserved multilingual content.** Every page, menu, button, tooltip, native macOS menu, Menu Bar Tray menu, dialog, notification, error and system message is in English. There is no UI language switcher and no Settings → Language section (Settings has 9 real sections). Legacy `settings.language: 'fa'` values from earlier preview builds are automatically migrated to `'en'` and the macOS system language never changes the UI language.
- **Full RTL and multilingual content support preserved.** Persian and Arabic messages render automatically right-to-left and right-aligned using the bundled Vazirmatn font, with `dir="auto"` detection and Unicode bidi isolation. Persian Markdown lists and tables render with correct direction, mixed Persian/English prose stays readable, and code blocks, inline code, terminal, commands and file paths remain strictly LTR left-aligned.
- **Sidebar toggle to Compact Icon Rail (clear of macOS traffic lights).** Clicking the chat header Toggle Sidebar button (or pressing `⌘B`, or **View → Toggle Sidebar**) collapses the full left sidebar into the compact `88px` icon Rail and restores the exact previous width on a second click. The sidebar column never disappears to `0px`, so controls never overlap macOS traffic-light buttons; rail icons start below the traffic lights and header buttons have `no-drag` window regions for reliable clicks. A short 180ms animation applies (disabled under Reduced Motion), the header button keeps its position and `PanelLeft` icon with `Hide Sidebar` / `Show Sidebar` tooltips, state and width persist across restarts, and drafts/messages/scroll position are never lost. Pinned Bots now render as Grok-style character tiles (60px avatars with 12px centered names) in a dedicated top grid above a hairline divider and clean 54px Bot list rows (36px avatars, 14px names, 13px previews); the inline filter input is replaced by the header Search circle button opening global search.
- **Pure-black Dark Mode and complete Light Mode.** Dark main canvas is exactly `#000000` with controlled dark-grey surfaces and neutral user bubbles. Light Mode and System Theme are preserved, and independent App Icon selection (`Dark` / `Light` / `System`) is preserved separately from interface theme.
- **Agent Profile & layout polish.** Profile tabs (`Overview`, `Knowledge`, `Memory`, `Routines`, `Files`) never clip or overflow the panel. Persian bubble and text edges no longer clip when Agent Profile is open (bubble and transcript geometry use `box-sizing: border-box`). Plugins layout uses scoped `border-box` sizing so percentage widths and padding never push the page under the sidebar.
- **Unified Context Menus & Popovers.** Shared portal-based menus measure real DOM geometry, flip near screen edges, clamp inside the viewport, stay opaque and high-contrast, support Arrow/Home/End keyboard navigation and Escape with focus restoration, and respect Reduced Motion.
- **Plugins, Skills & MCP Servers in one page.** Discover, Installed, Skills and MCP Servers tabs remain unified and backed by the official local `kimi web` server. Installed plugins show official marketplace icons (with sanitized SVG support and distinct brand-mark fallbacks), pinned SHA-256 install/update confirmation, enable/disable toggles and real update availability in the Installed tab.

## macOS native integration

- **Menu Bar Tray icon:** independent template icon showing live counts for active agents, running tasks and pending approvals, with Open Kimia, active agent/conversation links, New Agent, Settings, Check for updates, Emergency Stop and Quit Kimia actions.
- **Window close & background execution:** when Tray or Keep running in the background is enabled, closing the window hides it without stopping running agents; Dock click, Activate or Tray reopens the window with conversation state intact. Explicit Quit always disposes the Tray icon, local plugin server and background helpers cleanly, and prompts clearly if work is still active.
- **Native menus, shortcuts, Dock icon and notifications:** standard macOS menus (`Kimia`, `File`, `Edit`, `View`, `Window`, `Help`) in English with working shortcuts; native notifications respect notification settings and open the app on click; Launch at Login uses macOS Login Items.

## Auto-update & security

- Updates are checked from official `Mohammad-Alipour/kimia` GitHub Releases (stable or beta channel) with an **Ed25519-signed release manifest (`kimia-release.json` + `.sig`)** verified against the production public key embedded in the app, plus **SHA-256 and byte-size verification** of the architecture-specific ZIP download.
- Downgrades, draft releases on stable, untrusted signatures, corrupted downloads and wrong CPU architectures are rejected. Failed/cancelled downloads clean partial files and can be retried.
- Guided in-app install creates a pre-update SQLite backup, locks new task admission, refuses to install while agent runs/approvals are active, swaps bundles atomically via a local helper, relaunches the new version and verifies a healthy launch before deleting the backup; failure triggers automatic rollback to the previous version (or keeps backups safe for manual recovery if schema compatibility forbids rollback).
- Homebrew-managed installs never self-replace and instead show the exact `brew upgrade --cask mohammad-alipour/tap/kimia` command.

## Signing and Gatekeeper note (read before installing)

- Packages in the default channel are **Ad-hoc signed** (`codesign --verify --deep --strict` passes; Bundle ID `ai.kimibot.desktop`), **without an Apple Developer ID certificate and without Apple notarization**.
- macOS Gatekeeper does **not** treat Ad-hoc apps as notarized. On a freshly downloaded DMG, macOS may block first launch. If you trust the release checksums and manifest signature, open **System Settings → Privacy & Security → Open Anyway** (or right-click the app → Open once and confirm). **Do not disable Gatekeeper globally and never run `spctl --master-disable` or `xattr -cr` on untrusted software.**

## Upgrade notes

- Bundle ID (`ai.kimibot.desktop`), default user-data path (`~/Library/Application Support/KimiBot`) and Keychain safe-storage identifiers are unchanged so upgrading from `0.3.1` to `0.4.0` preserves chats, agents, projects, memory, settings, skills, MCP servers and Keychain-stored credentials.
- Earlier preview builds that had Persian UI enabled are migrated to English UI on launch; Persian chat history remains unchanged and still renders RTL.
