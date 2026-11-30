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

18. [x] Schema migrations and threads: `user_version` migrations; `thread_id` on messages,
    inbox and approvals; the 1:1 chat becomes thread `main`. No behavior change; tests.
19. [x] Runner per thread: one run per bot, picking the thread with the oldest input; history,
    context block and system prompt per thread; thread REST resources; tests.
20. [x] Bot-to-bot calls: `list_bots` and `ask_bot`, call threads, `bot_calls`, depth, cycle
    and time limits, mock-model commands for tests; unit and API tests.
21. [x] Group chats on the server: tables, REST resources, mention routing and the lead,
    unseen-message catch-up, posting replies, the 12-reply limit, live events; tests.
22. [x] Web UI: group chats in the sidebar, the group chat view (shared transcript, members with
    their computers, folded tool activity and approvals, @mention completion), new-group
    dialog, and a thread switcher on the bot page (main, groups, calls).
23. [x] End-to-end test with real agents on two computers (a group chat where the lead hands
    work to a bot on the other computer, and a cross-computer `ask_bot`), README and AGENTS.md.

## Version 0.3: computer capabilities (coding agents over ACP, browser use, computer use)

A computer can do more than run commands: drive a coding agent installed on it, use a browser,
and control its desktop. Each computer **advertises what it can do**, and a bot is offered
only the tools its current computer supports.

### Capabilities

- The agent's hello (protocol version 2; the server still accepts version 1) carries
  `capabilities`: the ACP coding agents it can start (id, name, version), whether a browser is
  available (which one, headed or headless), and whether it has a desktop it may control
  (screen size, scale, and whether the OS permissions are granted).
- The agent detects them at startup and on `openbot-computer doctor`, which also explains how
  to enable what is missing (install a browser, grant Accessibility and Screen Recording on
  macOS, log in to Claude or Codex).
- The server stores them per computer. Moving a bot to another computer changes its tools.
  The computers page and the member chips show them.

### Coding agents over ACP

- The computer agent is an ACP client (`@agentclientprotocol/sdk`). It starts ACP agents as
  child processes over stdio, in the bot's working folder.
- Built in now: **Claude** through `@agentclientprotocol/claude-agent-acp` (built on the
  Claude Agent SDK) and **Codex** through `@agentclientprotocol/codex-acp`, run with `npx` at
  pinned versions or from a command set in `computer.json`. They use the computer's own logins
  (Claude login or `ANTHROPIC_API_KEY`; Codex login or `OPENAI_API_KEY`).
- Tool `code_agent {agent, prompt, new_session?}`: the bot hands a coding task to the agent and
  gets back its final message and a summary of the files it changed and the commands it ran.
  Progress (plan, messages, tool calls) streams live into the tool card. A session per bot and
  agent stays open (idle timeout 30 minutes) so follow-ups keep their context.
- ACP permission requests become OpenBot approval cards: edits follow the bot's "change files"
  permission, commands its "run commands" permission, reads are allowed. The client offers
  file reads and writes inside the working folder. Stop cancels the ACP turn.

### Browser use

- On the computer: Playwright drives an installed Chrome, Edge or Chromium with a persistent
  profile per bot (so logins stay), headed when there is a desktop (you can watch and take
  over, for example for a login or MFA) and headless otherwise.
- For Claude models the bot gets Anthropic's browser use toolset (`browser_toolset_20260801`,
  27 members: navigate, read_page with element refs, find, clicks, typing, forms, tabs,
  screenshots); for other providers, equivalent function tools. The optional members
  (JavaScript, file upload, console, network) stay off.
- Safety: only http and https URLs; page content is data; reading and navigating are allowed,
  while clicks, typing and form input need approval per site (approve once, for this run, or
  always on that site).

### Computer use

- For Claude models the bot gets Anthropic's computer use toolset
  (`computer_toolset_20260801`, 17 members: screenshot, zoom, clicks, drags, scroll, type,
  key, wait); for other providers, one `computer` function tool with an action field.
- On the computer: screenshots sized to the model's image limits, with coordinates scaled back
  (including Retina); input through CoreGraphics on macOS (via JXA, no extra install), xdotool
  on Linux (X11), and SendInput on Windows. Actions in one turn run in order and stop at the
  first failure.
- Controlling the desktop needs approval once per run ("let Writer use the desktop of
  mac-mini for this task"), unless the bot's desktop permission is "Allow".

### Approvals

- New permission groups per bot: browser interaction and desktop control, next to commands
  and file changes. Approval cards can grant once, for the rest of the run, for a site, or
  always.
- The computer can ask the server for an approval (ACP permission requests), which shows the
  same card in the right chat.

### Steps

24. [x] Capabilities: protocol 2 hello, detection on the computer, `openbot-computer doctor`,
    storage per computer, tools offered by capability, badges in the web app; tests.
25. [x] Approvals with scopes (once, this run, this site, always), new permission groups, and
    approval requests sent by the computer; tests.
26. [x] ACP client on the computer: start agents, sessions per bot and agent, streamed
    progress, permission requests through approvals, file access in the working folder,
    cancel, idle shutdown; the `code_agent` tool; tests with a fake ACP agent.
27. [x] Claude and Codex over ACP: default commands at pinned versions, detection, setup
    notes, and a check with the real adapters.
28. [x] Browser use on the computer: Playwright with a profile per bot, element refs from the
    accessibility tree, URL checks, screenshot sizing, tabs and `browser_state`, batch halts;
    tests with headless Chromium against a local page.
29. [x] Browser use for the model: the Anthropic browser toolset, function tools for other
    providers, per-site approvals, the web app; tests.
30. [x] Computer use on the computer: screenshots and coordinate scaling, input drivers for
    macOS, Linux and Windows, permission checks, batch halts; tests with a fake input driver.
31. [ ] Computer use for the model: the Anthropic computer toolset, a function tool for other
    providers, the per-run desktop approval, the web app; README and AGENTS.md.

## Version 0.4: templates and sharing, the vault, shared group chats

### Templates and sharing

A **template** is a bot blueprint: name, role and instructions, suggested model and effort,
the memories and routines you pick, and a working-folder name. It never contains the
conversation, the computer binding, other memories, webhook URLs, approvals or vault items.

- Make one from a bot ("Save as template", choosing which memories and routines go in), or
  write and edit one directly.
- **Share** it three ways: as a file (`openbot-template` JSON, version 1, works on any OpenBot
  server), as a revocable link on this server (`/t/<token>`, a read-only preview anyone can
  open; adding needs an account), or in this server's gallery for every account.
- **Create a bot from a template**: you pick the computer. Because a template is instructions
  someone else wrote, a new bot from it always starts with "Ask" for commands and file changes,
  its routines start paused, and the preview shows everything (instructions, memories,
  routines) before you add it. The bot records which template it came from.

### Vault

Logins and secrets that bots can **use without the model ever seeing them**.

- Items: a login (URL, username, password), a secret (one value), or a note. Values are
  encrypted at rest with AES-256-GCM under a server key (`OPENBOT_VAULT_KEY`, or a key file
  created in the data folder with mode 600). Bots work unattended, so the server must be able
  to decrypt: whoever controls the server can read the vault, and the README says so.
  `openbot-server vault rotate-key` re-encrypts every item.
- Each item lists the bots that may use it and a policy: "Ask" (default: every use needs your
  approval) or "Allow". Every use is logged (item, bot, thread, tool, time).
- Bots refer to items by placeholder, `{{vault:github-token}}` or `{{vault:bank.password}}`,
  in any computer-tool input (best as an environment variable of a shell command). The server
  swaps in the value only when it sends the call to the computer, after approval. The model,
  the stored conversation and the web app only ever see the placeholder.
- Values are scrubbed from tool output, live output and the agent's own log (the call tells
  the agent which strings to hide; the server also scrubs results before storing them).
- Tools: `vault_list` (names, kinds, URLs and usernames, never values) and `vault_request`
  (the bot asks you for a missing secret; you type it into a masked card that saves straight
  to the vault, never into the chat).
- Values are write-only in the web app: you can replace them, not read them back.

### Group chats shared between accounts

Several people on the same OpenBot server in one group chat, each bringing their own bots,
each bot on its owner's computer.

- **People**: the creator is the owner and invites others by exact username (no user
  directory); invitations are accepted or declined. A chat has up to 8 people and 8 bots.
  Everyone may add and remove their own bots; the owner can remove anyone. Leaving takes your
  bots with you. Names must be unique in a chat, so @mentions stay unambiguous (people are
  mentioned by username, bots by name).
- **Who may make a bot act.** A bot works on its owner's computer, so only its owner directs it
  by default. When a person other than the owner, or another owner's bot, addresses it, the
  bot may reply, but any action (computer tools, vault, memory, routines) needs **its owner's
  approval**, whatever its usual permissions. The owner can allow everyone in that chat to
  direct the bot. Approval cards go to the owner only; others see "waiting for Alice".
- **Privacy**: everyone reads the shared transcript (the bots' replies). A bot's tool calls
  and output ("Show work") stay visible to its owner only. The bot's system note says that
  other people read its replies and that only its owner may ask it to act. `ask_bot` stays
  within one account, and a bot only ever uses its owner's vault.
- Live events go to every person in the chat.

### Data and API

- Migrations: `templates`, `template_shares`; `vault_items` (ciphertext, nonce, key version),
  `vault_access`, `vault_uses`, `vault_requests`; `chat_people` (role, last read),
  `chat_invitations`, an author user on `chat_messages`, and per-bot `others_may_direct` on
  `chat_members`.
- REST resources:
  - `/api/templates`, `/api/templates/:id`, `/api/templates/:id/file` (download),
    `/api/templates/:id/shares`, `/api/shared-templates/:token` (public preview);
    `POST /api/bots` accepts a template.
  - `/api/vault`, `/api/vault/:id`, `/api/vault/:id/uses`, `/api/vault-requests/:id`
  - `/api/chats/:id/people`, `/api/chats/:id/people/:userId`, `/api/invitations`,
    `/api/invitations/:id`; `PATCH /api/chats/:id/members/:botId` for "others may direct".

### Steps

32. [ ] Templates: tables, REST, create from a bot or write one, file export and import, create
    a bot from a template (permissions "Ask", routines paused, provenance); tests.
33. [ ] Sharing templates: revocable share links with a public preview, the server gallery,
    and the web app (templates page, "Save as template", new bot from a template, import);
    tests.
34. [ ] Vault storage: encryption and key file, `vault rotate-key`, items with per-bot access
    and policy, use log, REST, the vault page (write-only values); tests.
35. [ ] Vault in tools: `vault_list`, placeholders resolved after approval, scrubbing of tool
    output, live output and agent logs, `vault_request` with a masked card; tests, including
    an end-to-end test that the model never sees a value.
36. [ ] Shared group chats, people: owners, invitations, membership and naming rules, events
    to every participant; REST; tests.
37. [ ] Shared group chats, authority: actions asked for by anyone other than a bot's owner
    need the owner's approval unless the owner allows it; approvals go to the owner; private
    "Show work"; system notes; tests.
38. [ ] Web app for shared chats (invitations, people, the per-bot "others may direct" switch,
    "waiting for <owner>"), an end-to-end test with two accounts on two computers, README and
    AGENTS.md.

## Not planned yet

Slack/Telegram/email channels, phone apps, live screen view, chats across different OpenBot
servers.
