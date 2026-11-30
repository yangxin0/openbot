# OpenBot plan

OpenBot is a self-hosted, open-source alternative to xAI's Grok Bot (always-on AI bots that
work on a computer), with one difference:

- Grok Bot: each user gets ONE cloud computer, and all of that user's bots share it.
- OpenBot: each user can connect MANY computers (laptop, home server, VPS, cloud VM), and each
  bot is bound to one of them. A bot can be rebound to another computer at any time.

## Architecture

```
 browser (web UI) ──https/wss──▶  OpenBot server  ◀──wss (one persistent socket each)── computer agent (Mac)
                                  - users, bots, chats             computer agent (Linux VPS)
                                  - agent loop (LLM calls)         computer agent (...)
                                  - routines (cron, webhooks)
                                  - approvals, memory
```

- The server runs each bot's agent loop and calls the model provider (Anthropic by default;
  xAI Grok and any OpenAI-compatible API also work).
- Tool calls (shell, files, screenshot) go to the bot's bound computer over that computer's one
  persistent WebSocket. The computer only dials out; it never accepts connections.
- A tool call to an offline computer fails at once with a clear message; the bot tells the user.
- Each bot has its own working folder on its computer (default `~/OpenBot/<bot-name>`).
- Stack: Bun + TypeScript, SQLite (`bun:sqlite`), React web UI served by the server,
  computer agent compiled to single-file binaries.

## Steps

Each step is one commit, and every commit passes `bun run check` (lint, type check, tests).

1. [x] Scaffold: Bun + TypeScript repo, Biome linter, GitHub CI (lint, type check, test on every
   push and pull request) and release workflow (computer-agent binaries on `v*` tags),
   AGENTS.md, CLAUDE.md, LESSONS.md, license.
2. [x] Shared protocol between server and computer agent (messages, heartbeat).
3. [x] Server storage: SQLite schema and queries (users, sessions, computers, pairing codes,
   bots, memories, messages, inbox, routines, approvals).
4. [ ] Live events to browsers (one WebSocket per tab, per-user topics) and the API shapes the
   web UI receives.
5. [ ] Hub: registry of connected computers, tool-call dispatch, heartbeat sweep.
6. [ ] Auth: password hashing, sessions, sign-up policy (first user, then admin-created users).
7. [ ] Model providers: Anthropic (streaming, adaptive thinking, server-side compaction,
   refusal fallbacks), OpenAI-compatible (xAI Grok, OpenAI, Ollama), mock (tests and demo).
8. [ ] Tools and approvals: computer tools (shell, read/write/edit/list files, screenshot),
   server tools (memory, routines), per-bot "ask / allow" permissions.
9. [ ] Agent runner: one run at a time per bot, inbox for messages that arrive mid-run,
   stop button, history repair after a crash.
10. [ ] Routines: cron schedules with time zones, webhook triggers.
11. [ ] HTTP API, WebSocket endpoints, server CLI (`serve`, `user add`, `user passwd`).
12. [ ] Computer agent: `join` with a pairing code, `run` (persistent socket, heartbeat,
    reconnect), tool execution, `install-service` (launchd / systemd).
13. [ ] Web UI: sign-in, bot list, chat with live tool output, approval cards, computers page
    with pairing, bot settings (computer binding, model, permissions), memory, routines.
14. [ ] Tests: unit tests and an end-to-end test (two computers, two bots bound to different
    computers, rebinding, approval, offline computer).
15. [ ] Build script for computer binaries (used by the release workflow), install script
    served by the server, Dockerfile, README.
16. [ ] Create the GitHub repository `openbot` (private) and push.

## Not in the first version

Group chats, bot-to-bot calls, Slack/Telegram/email channels, phone apps, live screen view,
templates/sharing, vault for passwords.
