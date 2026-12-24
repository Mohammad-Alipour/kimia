# Visual validation evidence (disposable test workspaces only)

All screenshots below were captured from test runs on this Apple Silicon Mac (Apple M4 Pro, macOS 27.2.1) using disposable temporary workspaces and disposable agents. No real user repositories or credentials appear in them.

| File | Source run | What it shows |
| --- | --- | --- |
| `qa-1440-dark.png`, `qa-1440-light.png` | E2E fixture UI (`scripts/run-e2e.mjs`) | Main shell at 1440×900 in dark and light themes |
| `qa-1024-dark.png` | E2E fixture UI | Minimum target layout 1024×720 without clipping |
| `slice1-permission-inline-dark-light.png` | E2E fixture UI | Inline permission cards in dark and light themes |
| `slice1-reopened-history.png` | E2E fixture UI | Restored conversation history after relaunch |
| `packaged-chat-light.png`, `packaged-permission-card.png` | Packaged `.app` live run (`scripts/verify-live-gui.mjs`) | Packaged app connected to real Kimi CLI 2.11.0 and live permission card |
| `live-real-chat-dark.png`, `live-real-chat-light.png` | Unpackaged Electron live run against real Kimi | Real Kimi streamed replies and tool cards |
| `live-real-permission-card.png` | Unpackaged Electron live run against real Kimi | Real `session/request_permission` card |
| `browser-toolbar-ui.png` | E2E fixture UI | Browser workspace toolbar and lease controls |
| `browser-native-content-capture.png` | Native `WebContentsView` capture | White-background rendered page with `Visible Native Browser OK` text |

## Note on CDP screenshots vs native `WebContentsView` capture

Playwright / Chrome DevTools Protocol `Page.captureScreenshot` captures the renderer surface of the top-level window and therefore does **not** composite child native `WebContentsView` surfaces used for isolated browser tabs. `browser-toolbar-ui.png` proves toolbar presence, whereas `browser-native-content-capture.png` was produced by Electron's native `webContents.capturePage()` (with a white background fill and DOM text check) to prove the sandboxed native page itself renders content. Membership in `contentView.children` is additionally asserted programmatically.
