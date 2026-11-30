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
4. [x] Live events to browsers (one WebSocket per tab, per-user topics) and the API shapes the
   web UI receives.
5. [x] Hub: registry of connected computers, tool-call dispatch, heartbeat sweep.
6. [x] Auth: password hashing, sessions, sign-up policy (first user, then admin-created users).
7. [x] Model providers: Anthropic (streaming, adaptive thinking, server-side compaction,
   refusal fallbacks), OpenAI-compatible (xAI Grok, OpenAI, Ollama), mock (tests and demo).
8. [x] Tools and approvals: computer tools (shell, read/write/edit/list files, screenshot),
   server tools (memory, routines), per-bot "ask / allow" permissions.
9. [x] Agent runner: one run at a time per bot, inbox for messages that arrive mid-run,
   stop button, history repair after a crash.
10. [x] Routines: cron schedules with time zones, webhook triggers.
11. [x] HTTP API, WebSocket endpoints, server CLI (`serve`, `user add`, `user passwd`).
12. [x] Computer agent: `join` with a pairing code, `run` (persistent socket, heartbeat,
    reconnect), tool execution, `install-service` (launchd / systemd).
13. [x] Web UI: sign-in, bot list, chat with live tool output, approval cards, computers page
    with pairing, bot settings (computer binding, model, permissions), memory, routines.
14. [x] Model providers, part 2: OpenAI Responses API and OpenAI Chat Completions next to
    Anthropic, and any number of providers from configuration (`OPENBOT_PROVIDERS`).
15. [x] Tests: end-to-end test with the real computer agent (two computers, two bots bound to
    different computers, rebinding, approval, offline computer).
16. [x] Build script for computer binaries, install script served by the server, Dockerfile;
    the release workflow publishes the binaries and a server Docker image; README.
17. [x] Create the public GitHub repository `openbot`, push, and check that CI passes.

## Version 0.2: group chats and bot-to-bot calls

Grok Bot has group chats (2 to 6 bots plus the user, bots can message each other) and
bot-to-bot calls. In OpenBot these become the way bots on **different computers** work
together: a bot on your Mac can ask the bot on your VPS to check the server, and a group chat
can hold bots spread over three machines.

### Concepts

- **Thread**: one conversation of one bot, stored in the Anthropic format as today. A bot has
  its main thread (the 1:1 chat), one thread per group chat it belongs to, and one thread per
  bot that calls it (`call:<caller>`), so it remembers earlier requests from the same caller.
  Memory and the computer binding stay per bot, shared by all its threads.
- **One run at a time per bot.** A bot works on one thread at a time; input for its other
  threads waits in the inbox (each inbox item names its thread). Tool calls still go to the
  bot's own bound computer.
- **Group chat**: a shared transcript (the user's messages and the bots' replies) plus 2 to 6
  member bots, one of them the lead.
  - A message goes to the bots it @mentions; a message with no mention goes to the lead.
  - When a bot is addressed, its turn starts with the group messages it has not seen yet, so
    it knows the whole conversation without spending model calls on every message.
  - A bot's final reply is posted to the group. If it @mentions other members, they are
    addressed next. At most 12 bot replies follow one user message; then the chat pauses with
    a notice until the user writes again.
  - Tool activity stays in the bot's own thread. The user sees it folded under the bot's reply
    (with approval cards); other bots see only replies, which keeps their context small.
- **Bot-to-bot call**: tools `list_bots` (names, roles, computers, online state) and
  `ask_bot {bot, message}`. The callee runs in its `call:<caller>` thread on its own computer;
  its final reply becomes the caller's tool result. Calls can nest at most 3 deep, a bot
  already in the call chain cannot be called again (no cycles), and a call gives up after
  30 minutes. Approvals inside a call go to the user as usual.

### Data and API

- Schema versioning with `PRAGMA user_version` and ordered migrations, from now on.
- `messages`, `inbox` and `approvals` get `thread_id` (`main` for existing rows).
- New tables: `chats`, `chat_members` (with lead), `chat_messages` (shared transcript, with
  the author bot and the mentions), `bot_calls` (caller, callee, request, reply, status, depth).
- REST resources:
  - `/api/chats`, `/api/chats/:id` (GET, POST; GET, PATCH, DELETE)
  - `/api/chats/:id/members`, `/api/chats/:id/members/:botId` (POST; PATCH lead, DELETE)
  - `/api/chats/:id/messages` (GET the transcript; POST a user message, 202)
  - `/api/bots/:id/threads`, `/api/bots/:id/threads/:threadId/messages` (GET)
  - `/api/bots/:id/calls` (GET recent calls to and from the bot)
- Live events for chat messages, per-thread deltas and bot states.

### Steps

18. [ ] Schema migrations and threads: `user_version` migrations; `thread_id` on messages,
    inbox and approvals; the 1:1 chat becomes thread `main`. No behavior change; tests.
19. [ ] Runner per thread: one run per bot, picking the thread with the oldest input; history,
    context block and system prompt per thread; thread REST resources; tests.
20. [ ] Bot-to-bot calls: `list_bots` and `ask_bot`, call threads, `bot_calls`, depth, cycle
    and time limits, mock-model commands for tests; unit and API tests.
21. [ ] Group chats on the server: tables, REST resources, mention routing and the lead,
    unseen-message catch-up, posting replies, the 12-reply limit, live events; tests.
22. [ ] Web UI: group chats in the sidebar, the group chat view (shared transcript, members with
    their computers, folded tool activity and approvals, @mention completion), new-group
    dialog, and a thread switcher on the bot page (main, groups, calls).
23. [ ] End-to-end test with real agents on two computers (a group chat where the lead hands
    work to a bot on the other computer, and a cross-computer `ask_bot`), README and AGENTS.md.

## Not planned yet

Slack/Telegram/email channels, phone apps, live screen view, templates/sharing, vault for
passwords, group chats shared between several user accounts.
