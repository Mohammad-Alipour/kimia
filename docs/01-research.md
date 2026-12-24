# 01 — research and reference audit
Research date: 2026-12-24. Public documentation/repository pages were reviewed; no upstream code was cloned, executed, or line-by-line audited, and no installed macOS/Kimi session was tested for this handoff. Revalidate pinned releases during Slice 0. Public product capabilities are documented claims, not an independent verification of all behavior.

## Findings and choices

| Reference | Verified public evidence | Decision |
| --- | --- | --- |
| MoonshotAI/kimi-code | Official current CLI repository, single binary, ACP entry point, official OAuth, subagents, plugins/hooks; MIT license | Use installed 2.x CLI as separate engine, not a fork |
| MoonshotAI/kimi-cli | Older CLI repository is archived; its Wire protocol docs are not the 2.x integration contract | Do not build the new app on the legacy wire mode |
| openbot-hub/openbot | Electron main/preload/Solid renderer, local provider processes, SQLite, sandboxed browser; documents Kimi via `kimi acp` and official `kimi login` | Useful feasibility and architectural reference. PolyForm Noncommercial 1.0.0; no copying/forking/reuse of its code or assets in this project absent separate permission |
| CopilotKit/OpenBot | MIT license; self-hostable assistant stack, different desktop architecture | Optional permissive-code research; do not adopt whole server or container stack for the Kimi-only foundation |
| Grok Bot | Public launch material describes cloud machines, persistent teammates, direct/team chats, independent coordination, workflow teaching, memory, proactive follow-ups and approvals | Product-behavior reference only; not a source-code or exact visual-clone target |
| ACP | Public JSON-RPC protocol with capability negotiation and reverse requests | Use supported version and official schema/SDK, isolate compatibility differences in adapter |
| Electron | Chromium renderer security guidance, sandboxed contexts and typed preload | Choose Electron for embedded browser workspace and one TypeScript stack despite higher resource cost |
| GitHub CLI | Can initialize a remote from an existing repository and push | Owner confirmation, private default, PR workflow |

## Critical gaps to validate
1. Kimi Code desktop app installation may not expose a CLI to Finder-launched processes. Find a usable CLI, don't scrape app internals. Use explicit binary selection and official install if needed.
2. Subscription authentication, model availability, concurrency, limits and account region are runtime/provider rules. The existence of ACP doesn't prove every entitlement; use official login and respect account limits.
3. Kimi permissions are not synonymous with OS sandboxing. Its documentation explicitly notes reads can fall back to local disk if a client reports them missing, and shell commands may execute internally. Verify actual behavior before offering any enforced isolation.
4. ACP 2.x CLI has current capabilities for session create/load/list/resume/close, streaming, permission requests, configuration and MCP; some are optional or version-dependent. Never assume legacy Wire events or REST/WS endpoints.
5. Local background work is not cloud 24/7. A sleeping Mac, network loss, logout or shutdown can halt work; remote runner requires independent authorization and architecture.
6. Exact Grok Bot internal pages, cloud machine implementation and undisclosed features were not accessible; build documented workflows and don't claim total undisclosed parity.
7. Before any redistribution, pin dependency revisions and review exact source license/third-party notices and provider terms. Even MIT code does not grant product branding rights or authorize credential sharing.
8. Native DMG installation on Apple Silicon is feasible, but public distribution requires actual signing/notarization credentials and clean-machine tests.

## Primary evidence and verification links
- Kimi Code official repo: https://github.com/MoonshotAI/kimi-code
- Kimi Code license: https://github.com/MoonshotAI/kimi-code/blob/main/LICENSE
- 2.x ACP implementation contract: https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-acp.md
- Published ACP command docs: https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html
- Command/login: https://moonshotai.github.io/kimi-code/en/reference/kimi-command.html
- Kimi interaction and permissions: https://moonshotai.github.io/kimi-code/en/guides/interaction.html
- Configuration: https://moonshotai.github.io/kimi-code/en/configuration/config-files.html
- MCP workspace trust: https://moonshotai.github.io/kimi-code/en/customization/mcp.html
- Hooks: https://moonshotai.github.io/kimi-code/en/customization/hooks
- Archived legacy CLI: https://github.com/MoonshotAI/kimi-cli
- ACP v1 lifecycle: https://agentclientprotocol.com/protocol/v1/overview
- ACP source/schema: https://github.com/agentclientprotocol/agent-client-protocol
- OpenBot Desktop: https://github.com/openbot-hub/openbot
- OpenBot Desktop license: https://github.com/openbot-hub/openbot/blob/main/LICENSE
- OpenBot product/terms summary: https://api.openbot.run/
- Provider architecture: https://github.com/openbot-hub/openbot/blob/main/docs/architecture/providers.md
- Runtime/agent architecture: https://github.com/openbot-hub/openbot/blob/main/docs/architecture/agents.md
- Reference architecture: https://github.com/openbot-hub/openbot/blob/main/docs/ARCHITECTURE.md
- Agent tools and scoped delegation reference: https://github.com/openbot-hub/openbot/blob/main/docs/openbot-mcp.md
- CopilotKit OpenBot: https://github.com/CopilotKit/OpenBot
- Its license: https://github.com/CopilotKit/OpenBot/blob/main/LICENSE
- Grok Bot official public launch: https://grok.com/news/introducing-grok-bot
- Electron isolation: https://www.electronjs.org/docs/latest/tutorial/context-isolation
- Electron security: https://www.electronjs.org/docs/latest/tutorial/security
- Electron code signing guide: https://www.electronjs.org/docs/latest/tutorial/code-signing
- Apple notarization: https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution
- GitHub repository creation: https://cli.github.com/manual/gh_repo_create
