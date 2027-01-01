# Visual validation evidence (disposable test workspaces only)

All PNG files in this directory are real captures from the Electron app (`page.screenshot` for renderer surfaces and `webContents`/CDP page capture for sandboxed browser pages) on this Apple Silicon Mac (Apple M4 Pro, macOS 27.2.1). They use disposable temporary workspaces and disposable test bots — no real user repositories or credentials appear in them. They are **not** screenshots of the HTML design reference.

## What's new after an upgrade

The [dark dialog](whats-new-dark.png) and [light dialog](whats-new-light.png) were captured in Electron 45.8.2 on macOS 26.6 arm64 with a disposable profile. The normal window was 1440×900 and the minimum window was 1024×720.

## Redesigned messenger UI with fixture ACP engine (`scripts/run-e2e.mjs`, 23 PASS)

| File | What it shows |
| --- | --- |
| `ui-01-main-dark-1440.png` | Pure-black `#000` main canvas, `#121212` roster sidebar with geometric face avatars, capsule composer, real streamed turns and permission cards |
| `ui-02-approval-dark.png` | Inline Always Ask approval card with command/path preview, scope lock, Reject and Allow once |
| `ui-03-computer-panel-dark.png` | Slide-over Computer panel showing real browser page snapshot (captured via CDP from `WebContentsView`), Take control / Hand back lease state and bot Routines |
| `ui-04-profile-dark.png` | Bot profile panel with Routines tab and real enable switch |
| `ui-05-group-dark.png` | Multi-bot group with double-face group avatar, sender name and avatar on bot message, silent untagged announcement |
| `ui-06-git-worktree-modal.png` | Git & worktrees commit dialog showing exact target worktree path and branch before commit |
| `ui-07-light-1440.png` | Complete light theme at 1440×900 (white canvas, dark user bubbles per reference) |
| `ui-08-dark-1024.png` | Minimum-size 1024×720 window in pure-black dark theme with no horizontal overflow |
| `ui-09-after-restart.png` | App after full quit and relaunch restoring messages, group and per-bot composer draft |
| `browser-native-content-capture.png` | Direct browser page capture proving sandbox page pixels (`Hello Browser Fixture`, `Visible Native Browser OK`, and `require=undefined process=undefined kimiBot=undefined`) |

## Real Kimi Code CLI 2.11.0 runs

- `packaged-chat-dark.png`, `packaged-permission-card.png`, `packaged-chat-light.png` — from `scripts/verify-live-gui.mjs` running against installed `~/Applications/Kimi Bot.app` with real Kimi CLI 2.11.0 (9 live checks).
- `live-real-dark.png`, `live-group-dark.png`, `live-computer-dark.png`, `live-profile-dark.png`, `live-profile-routines-dark.png`, `live-light.png` — from `scripts/capture-live-screenshots.mjs` running against installed `~/Applications/Kimi Bot.app` with real Kimi responses in direct and group chat.

## Why browser panel snapshots use CDP page capture

Electron `WebContentsView` renders in a separate native layer above the renderer surface, so DOM screenshot APIs do not composite it into HTML screenshots. The Computer panel therefore defaults to a Snapshot view fed by bounded CDP `Page.captureScreenshot` (`fromSurface: true`) from the real sandboxed `WebContentsView` (and offers a Live view toggle that embeds the native view for direct interaction). This also fixed a real bug where `webContents.capturePage()` hung on unattached tabs and produced blank screenshots.
