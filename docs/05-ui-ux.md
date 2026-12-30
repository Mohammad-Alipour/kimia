# 05 — Original macOS desktop UX specification

> **Owner direction addendum (2026-12-30 — final v0.4.0 UI audit pass):** Based on the live Grok Bot `1.16.0` Audit (`Grok-Bot-Desktop-UI-Audit.zip`) and owner overrides: dark main canvas is **pure black `#000000`** (audit suggestion `#121214` and earlier `#121212` superseded); user message bubbles are **neutral grey** (`#2e2e34` dark / `#202020` light) instead of bot-colored or coral; assistant messages share a consistent visual system aligned on a fixed left edge; **default language is English with complete Persian UI localization** selectable under **Settings → Language** (instant, persisted, left sidebar fixed on left, Persian labels RTL in Vazirmatn, code always LTR left-aligned, native macOS menus English); compact **88px** avatar rail on collapse; **Global Quick Switch (`⌘K`)** opened by header circle Search vs separate **Filter agents…** input; Grok-measured `780px` centered `46px` composer with real native Speech dictation and Voice Mode; compact non-overlapping Plugins catalog; full-area File Preview with line numbers and contextual composer; independent macOS Tray status icon. Kimia retains its own logo, geometric avatars and original code — no proprietary Grok assets copied or bundled.

## Design direction
A refined desktop teammate workspace, prioritizing conversations and outcomes over a dashboard. Public Grok Bot/OpenBot workflows inform the IA, not the exact UI. Designing a visually independent interface is intentional: no screenshot tracing, extracted assets, identical palette/layout metrics, proprietary logos or wording. Use a new bespoke geometric mark (three offset arcs around a dot, subject to owner brand review) and user-generated or original geometric avatars, not Grok/Kimi marks. Working title is descriptive/unofficial until final brand selection. Keep controls native-feeling and utilitarian.

Create an original design system: cool neutral slate surfaces, warm ivory light theme, muted teal accent with blue-violet secondary accent reserved for selected states; avoid a visually identical source palette. System font / SF-compatible fallback; JetBrains Mono or system monospace for code; 4/8 px rhythm, moderately rounded 8–12 px surfaces, subtle borders, no ornamental gradients/oversized hero banners. Use native macOS titlebar traffic lights, correct draggable zones and menu shortcuts. Responsive desktop min 1024×720; baseline QA 1440×900 and 1280×800. Inspector collapses first on smaller windows; remember widths. Light/dark/system setting, high contrast, reduced-motion preference.

## Information architecture
- Sidebar (resizable): project/workspace switch, New Agent / New Chat, quick search, pinned chats, agents with real states (idle, working, needs you, unavailable), channels/groups, main views Tasks, Routines, Skills/Tools, Settings. Lower section shows connection and active jobs. Optional compact mode.
- Conversation area: simple agent/group header with role/model/status and action menu; real chronological chat with quiet user styling, clearly marked tool event rows, inline approval/question cards, task/result links, attachment and diff summaries. Composer is always reachable with keyboard, multiline, paste/drop files, mention completion, model/config picker (only available capabilities), Send/Stop. Do not show fake percentage progress; real elapsed time/state, actual step list when provider provides plan. Keep activity separate from user-visible response.
- Context inspector (optional): tabs Files / Changes / Activity / Browser. Contextual, only when relevant, not permanently eating chat width. Full-pane editor/diff/terminal/browser can open without overlaid modal clutter. Render safe markdown and code with copy/provenance. Browser has visible origin, profile, security status, Take Over and Release controls.
- Task center: list filtered by project/agent/status, Needs You priority, task details with parent/child handoff, attempts, source and artifacts. A task can be opened in center or restored as thread. Approval shows scope/effect and actions; queue/resume/cancel stays visible and correct.
- Global approval inbox and notification indicator: real pending count, timestamp, workspace, operation, arguments, expiry and explicit allow once/deny (session approval only if documented and safe).
- Routines: list with enabled/paused, last/next timestamps, scope/budget; create from natural language as editable draft, then explicit enable. Missing permissions show Needs Setup, not fake active schedule.
- Skills and tools: installed / pending review / available, scopes, version, source, capabilities and changes; edit/revoke, test connector. No unverified auto-install marketplace.
- Settings: engine path/version/auth/model diagnostics, concurrency, permission defaults, launch at login/background, storage/export/delete, logs, appearance, keyboard, about/disclaimer, updates. No secrets visible in logs. Clearly differentiate an app-local preference and CLI global setting.
- Agent creation: choose blank/template or describe role, inspect editable draft (name, instructions, model, repo, tools, memory and authority), save. Only user confirms scope. Onboarding empty states matter; do not hide required CLI or auth setup behind silent failures.

## Key interaction contracts
| Interaction | Success behavior | Failure/edge case |
| --- | --- | --- |
| New project | Native directory picker, validate, show canonical repo and scope | permission denied / path removed / non-git workspace clearly explained |
| Send | persist then show queued/sending, stream incrementally, actual stop reason | recoverable exact error, auth required, rate limit, retry only when safe |
| Stop | cancel request then actual stopping/cancelled | timeout -> interrupted, no pretend stop |
| Delegate | real task created and linked, assigned agent status updates | no permission / limit / duplicate displayed |
| Group message | explicit mentions, recipients obvious, no unsolicited fan-out | inactive or unavailable agent left out or queued according to settings |
| Approve | details + named option, state disabled on submission, confirmation of actual outcome | timeout/duplicate/revoked -> unavailable, no automatic approve |
| Chat reopen | persisted messages, stable scroll, no duplicate replay | missing provider session -> explicit recovery/new session, keep local history |
| Switch projects | preserve pending runs and enforce scope | no leaking prior project files/memory |
| Worktree | diff, branch, base SHA, test status, review | dirty conflict -> warn, stop before cleanup |
| Browser | manual take over from agent, visible lock/consent | blocked permission/hung page -> stop and restore |
| Routine | preview next occurrence, consent, status & history | host asleep/offline policy, missed run or retry state |
| Close/Quit | user choice clearly reflects background behavior | warning for active work before termination |

## UX quality checklist
- Screen readers, semantic roles, labels, focus restoration, keyboard navigation, accessible context menus, reduced motion, minimum hit targets; shortcuts: Cmd+K search, Cmd+N new chat (with scope), Cmd+Enter submit, Esc dismiss/cancel confirmation not accidental destructive stop.
- Compose supports Persian/Arabic mixed bidi text and IME without accidental submit; per-message direction auto. Strings centralized and RTL layout tested when localization ships.
- Skeleton only while actually loading; meaningful empty state with real action. No filler badges, decorative fake counters, floating panels for every feature, charts without actual data, explanatory copy that repeats labels.
- Do not auto-scroll when reader is examining older messages; show new-message affordance. Virtualize long histories; streaming batching; attachment previews respect safe type/size.
- At each slice run screenshot/interaction QA at baseline and min size, light/dark, keyboard/focus, long titles, long code, multiline text, reduced motion, offline/approval state. Fix clipping and unintended overlap. Record evidence without private user chats or secrets. Dev fixtures clearly labeled; production must start empty.
