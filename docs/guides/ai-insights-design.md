# Kimia v0.6.0 — AI Insights & Model Intelligence Design

> **Status:** Implementation branch `feat/v0.6-ai-insights` (base `v0.5.0` / `c2deb10`). Not merged, tagged, or released.
> **Last verified:** 2027-01-01.

## 1. Goals & Non-Goals

AI Insights turns Kimia into a local-first AI usage, quota, pricing, benchmarking, and model-selection workspace without modifying the approved v0.5.0 UX, native macOS Liquid Glass `NSMenu`, `88px` Compact Rail, 9 Settings sections, or English-only UI chrome.

- **No fake data:** Unknown metrics stay `null` and render as `Unknown`, `Not recorded`, or `Unavailable` — never `0` or fabricated estimates.
- **No silent spend:** Live paid model calls, account quota probes requiring inference, or paid benchmark runs are strictly opt-in behind explicit user confirmation.
- **No credential scraping:** Never extract cookies/tokens/sessions from third-party apps or call private/reverse-engineered endpoints.
- **Local-first privacy:** Analytics never store raw user prompt/response text; exports redact all secrets.

## 2. Architecture & Module Boundaries

| Layer | Module | Responsibility |
|---|---|---|
| Protocol | `packages/protocol/src/insights.ts` | Zod schemas & types for Usage Ledger records, Quota snapshots, Pricing rules, Budgets, Model Catalog entries, External Benchmarks, Kimia Benchmark Lab suites/runs, Recommendations, Analytics filters, IPC contracts. |
| Storage | `packages/storage/src/migrations.ts` (v5) | Idempotent SQLite tables: `usage_events`, `usage_attempts`, `account_quota_snapshots`, `pricing_versions`, `insights_budgets`, `benchmark_results_external`, `benchmark_runs`, `benchmark_case_results`, `model_catalog_overrides`. Zero changes to existing v1–v4 tables. |
| Core | `packages/core/src/insights/capability-matrix.ts` | Honest, source-backed capability matrix for all 14 grouped providers / 21 methods covering usage, streaming usage, billing, quota, reset windows, and rate-limit headers. |
| Core | `packages/core/src/insights/pricing.ts` | Versioned pricing registry using **integer nanodollars (`BigInt`)** to eliminate floating-point drift. Supports input, output, cached input, cache write, reasoning, context tiers, free tier, subscription, credits, and currency. Historical records pin `pricing_version` and never rewrite retroactively. |
| Core | `packages/core/src/insights/usage-ledger.ts` | Idempotent `UsageCollector` & `UsageLedger` distinguishing `Request`, `Turn`, `Session`, and `Attempt`. Deduplicates streaming updates, retries, reconnects, tool loops, and late post-cancel usage events. |
| Core | `packages/core/src/insights/quota-service.ts` | `AccountQuotaService` separating **Total Provider Account Usage** from **Usage Recorded in Kimia**. Supports manual refresh with backoff, stale indicators, exact reset countdowns, and rate-limit headers (never triggers inference to probe quota). |
| Core | `packages/core/src/insights/model-catalog.ts` | Dynamic `ModelCatalogService` merging live discovered models from connected accounts with known metadata (unknown stays `null`). Separates alias, requested model, and actual served model. |
| Core | `packages/core/src/insights/external-benchmarks.ts` | Provenance-tracked registry for external benchmark sources (`Artificial Analysis`, `SWE-bench Verified`, `LiveCodeBench`, `Terminal-Bench`, `LMArena`, `GPQA Diamond`, `MMLU-Pro`, `AIME`, `BFCL`, `GAIA`, `MMMU`). Sources that restrict automated redistribution display official links and licensing notes rather than scraped scores. |
| Core | `packages/core/src/insights/benchmark-lab.ts` | Local versioned test suites across all 19 requested categories (deterministic reference grading, structured-output schema checks, rubric/human grading, opt-in LLM-as-a-judge). Pre-run cost estimator, hard budget/request/token/time/concurrency limits, cancellation, Emergency Stop, and honest `sandbox-exec` isolation notice (code-execution cases blocked when OS sandbox cannot guarantee isolation). |
| Core | `packages/core/src/insights/recommendation-engine.ts` | Explainable `ModelRecommendationEngine` with task-type presets, user priorities, configurable weights, connected-account filtering, Pareto Frontier (`Quality` vs `Speed` vs `Cost`), cost-per-successful-task, confidence levels, and `Insufficient evidence` fallback. Applying a recommendation invokes the existing context-isolation confirmation flow. |
| Core | `packages/core/src/insights/service.ts` | Single backend facade wired into `Orchestrator` and `apps/desktop/src/main/ipc.ts`. Handles CSV/JSON export, budget alert evaluation via existing notification pipeline, retention, and deletion. |
| Renderer | `apps/desktop/src/renderer/views/InsightsView.tsx` (+ sub-components) | Standalone sidebar route (`activeView === 'insights'`) with 5 tabs: `Overview`, `Usage`, `Accounts & Limits`, `Benchmarks` (External + Kimia Benchmark Lab), `Compare Models` (with integrated Smart Recommendation). Uses `AppSelect`, `#000000` dark / light / system themes, crisp SVG charts, sortable tables, tooltips, drill-down (`Usage → Agent → Session → Turn → Request`). |

## 3. Data Correctness Rules

1. **Token accounting without double counting:**
   - OpenAI/Codex/OpenRouter/Groq/Mistral/DeepSeek: `prompt_tokens` includes `cached_tokens`; `completion_tokens` includes `reasoning_tokens`. `total_tokens = input + output` (never add cached or reasoning on top).
   - Anthropic: `input_tokens` excludes `cache_read_input_tokens` and `cache_creation_input_tokens`; `total_tokens = input + cache_read + cache_write + output`.
   - Google Gemini: `promptTokenCount` excludes `candidatesTokenCount` and `thoughtsTokenCount` (when reported separately); preserve provider-reported `totalTokenCount` when valid.
   - Ollama / LM Studio: locally measured `prompt_eval_count` / `eval_count` labeled `locally_measured` when present.
   - CLI / ACP engines without structured usage fields: store `null` tokens with `usage_source = 'unavailable'` — never fabricate token counts.
2. **Idempotency key:** `(request_id, attempt_id)` unique index in `usage_attempts`. Late usage updates upsert only if the incoming event carries strictly more complete/final fields (e.g., `final > partial`, `provider_reported > estimated`).
3. **Failed/cancelled attempts:** Any attempt that consumed tokens or cost persists with `status = 'failed' | 'cancelled'` so spend is never hidden.
4. **Integer precision:** All costs computed and stored in integer **nanodollars** (`1 USD = 1_000_000_000 nUSD`) as `TEXT`/`INTEGER` strings (converted cleanly for display). Zero IEEE-754 rounding drift.
5. **Pre-v0.6 history:** Messages created before v0.6.0 are **never** backfilled with fake token counts; they appear as `Not recorded`.

## 4. Provider Capability Matrix (Summary)

Full machine-readable matrix lives in `packages/core/src/insights/capability-matrix.ts` (21 methods across all 14 grouped providers). Key highlights:

- **API/Local with streaming/response usage:** OpenAI API, Anthropic API, Google Gemini API, OpenRouter, DeepSeek, Moonshot API, Groq, Mistral, GapGPT API, Ollama, LM Studio, Custom OpenAI-Compatible.
- **OpenRouter:** Live model pricing via public `/api/v1/models` endpoint (no auth required for catalog).
- **Rate-limit headers:** OpenAI, Anthropic, Groq, Mistral, DeepSeek, OpenRouter expose `x-ratelimit-*` / `anthropic-ratelimit-*` headers on live responses; cached strictly from real responses (never probed via paid inference).
- **Subscription CLIs / ACP (`Kimi Code`, `Codex`, `Claude Code`, `GapCode CLI`, `Gemini CLI`, `Antigravity`, `Cursor`, `OpenCode`):** Report usage only when official structured output/ACP notifications include it. Total account balance / weekly rolling windows are marked `unavailable` unless the vendor exposes an official documented API.

## 5. Phased Execution & Acceptance Criteria

- **Phase 1 — Usage Infrastructure:** Schema v5 migration, `UsageLedger`, `PricingRegistry`, `capability-matrix.ts`, runtime hooks in `TurnEngine`, `api-clients.ts`, `tool-loop.ts`, `kimi-adapter`. Acceptance: unit/integration tests cover streaming, missing usage, duplicates, late cancel events, retries, failed-with-usage, double-counting prevention, integer cost precision.
- **Phase 2 — Analytics & Accounts:** `AnalyticsService`, `AccountQuotaService`, CSV/JSON export, drill-down queries, `Overview` / `Usage` / `Accounts & Limits` UI. Acceptance: zero fake numbers, total account vs Kimia usage separated, reset countdowns accurate, empty states truthful.
- **Phase 3 — Pricing & Model Catalog:** Versioned pricing updates (incl. OpenRouter live catalog support), `Budgets & Alerts` wired into existing notifications, dynamic `ModelCatalogService`. Acceptance: historical cost unchanged when pricing changes, budget warning vs hard-limit distinction clear.
- **Phase 4 — External Benchmarks:** Source registry with provenance, verification status, official URLs, licensing disclosure, comparison rules preventing invalid aggregation. Acceptance: no scraped/fabricated scores, self-reported separated from independent.
- **Phase 5 — Kimia Benchmark Lab:** 19-category versioned test suites, deterministic/rubric/opt-in judge evaluators, pre-run cost estimate + confirmation, hard limits, cancellation/Emergency Stop, isolated temp workspaces with honest `sandbox-exec` gating. Acceptance: no paid run without confirmation, high-risk code execution blocked without true OS isolation.
- **Phase 6 — Smart Recommendations:** Task presets, priority modes, configurable weights, connected-account awareness, Pareto Frontier, confidence & `Insufficient evidence`, apply-to-agent via existing context confirmation modal. Acceptance: explainable scores, never ranks unverified models best.
- **Phase 7 — Release Readiness:** Full lint, strict typecheck, unit/integration, Electron E2E, secret scan, production build, arm64/x64 packaging & verification, Preview install + 12 real screenshots, updated docs, PR opened and CI green.

## 6. Security & Privacy

- Raw prompt/response bodies are **never** stored in `usage_attempts` or analytics exports.
- Secret values/API keys are never written to SQLite insight tables, logs, or screenshots.
- External telemetry is **disabled** (zero outbound analytics).
- Benchmark code execution is gated: Kimia's macOS `sandbox-exec` is a filesystem deny-list (not a full VM/container sandbox), so test cases requiring arbitrary untrusted code execution are blocked unless explicitly gated and disclosed.

## Settings → Usage UI & Official CLI Quota Probe Results (2027-01-01)

AI Insights moved from the main sidebar and Compact Rail into **`Settings → Usage`** (immediately after `Providers`, 10 Settings sections total; legacy `insights` maps to `usage`) with 4 tabs: **`Accounts`** (default), **`Activity`**, **`Benchmarks`**, and **`Compare Models`**.

Read-only local CLI probes (zero paid inference, zero cookie extraction):

| CLI / Provider | Installed Version | Official Non-Interactive Quota Endpoint | Observed Result |
| --- | --- | --- | --- |
| Codex (`openai`) | `0.169.0` | `codex app-server` JSON-RPC (`initialize` → `initialized` → `account/read`, `account/rateLimits/read`, `account/usage/read`) | **Live-verified:** returned `accountId`, `planType: "plus"`, `rateLimitsByLimitId.codex` 5-hour window (`300m`, 28% used / 72% remaining), weekly window (`10080m`, 4% used / 96% remaining), and `account/usage/read` (`lifetimeTokens: 749,411,058`, 9d streak). |
| GapCode (`gapcode`) | `0.180.0` | `gapcode app-server` JSON-RPC (`initialize` → `initialized` → `account/read`, `account/rateLimits/read`) | **Live-verified:** root cause of earlier timeout was missing `initialized` notification! Returned `planType: "pro"`, 5-hour window (`300m`, 3% used / 97% remaining), weekly window (`10080m`, 21% used / 79% remaining). Note: `account/usage/read` returns HTTP 404 HTML on GapGPT backend and is skipped. |
| Kimi Code (`moonshot`) | `2.11.0` | Fullscreen TUI `/usage` (no non-interactive subcommand) | Unavailable non-interactively; raw PTY `/usage` did not render inside alt-screen TUI. Moonshot **API** balance (`GET /v1/users/me/balance`) remains supported for API key connections. |
| Claude Code (`anthropic`) | `2.1.328` | Interactive `/usage` (no `--usage` flag) | Stops at interactive folder trust prompt in new directories; Kimia does not auto-accept trust prompts or modify `~/.claude`. |
| Cursor Agent (`cursor`) | `2026.10.22` | `status`/`whoami` auth status only | Quota unavailable. |
| Gemini CLI / OpenCode | Not installed | — | Not probed on this Mac. |
