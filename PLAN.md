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

- The server runs each bot's agent loop (a pi session, step 154) and calls the model providers
  set on it (Anthropic, OpenAI, DeepSeek or any compatible service).
- Tool calls (shell, files, the browser, the desktop's apps) go to the bot's bound computer
  over that computer's one persistent WebSocket. The computer only dials out; it never accepts
  connections.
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
31. [x] Computer use for the model: the Anthropic computer toolset, a function tool for other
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

32. [x] Templates: tables, REST, create from a bot or write one, file export and import, create
    a bot from a template (permissions "Ask", routines paused, provenance); tests.
33. [x] Sharing templates: revocable share links with a public preview, the server gallery,
    and the web app (templates page, "Save as template", new bot from a template, import);
    tests.
34. [x] Vault storage: encryption and key file, `vault rotate-key`, items with per-bot access
    and policy, use log, REST, the vault page (write-only values); tests.
35. [x] Vault in tools: `vault_list`, placeholders resolved after approval, scrubbing of tool
    output, live output and agent logs, `vault_request` with a masked card; tests, including
    an end-to-end test that the model never sees a value.
36. [x] Shared group chats, people: owners, invitations, membership and naming rules, events
    to every participant; REST; tests.
37. [x] Shared group chats, authority: actions asked for by anyone other than a bot's owner
    need the owner's approval unless the owner allows it; approvals go to the owner; private
    "Show work"; system notes; tests.
38. [x] Web app for shared chats (invitations, people, the per-bot "others may direct" switch,
    "waiting for <owner>"), an end-to-end test with two accounts on two computers, README and
    AGENTS.md.

## Version 0.5: channels (Telegram, Slack, email)

Talk to a bot where you already are. A **channel** connects one bot to an outside messaging
service. The server keeps every connection and only dials out (long polling, Socket Mode,
IMAP), so it works behind NAT, like the computers do.

### Channels

- A channel belongs to one bot and one service account: a Telegram bot token, a Slack app (bot
  token and an app-level token for Socket Mode), or a mailbox (IMAP in, SMTP out). Credentials
  are encrypted with the vault key and write-only, like vault values.
- Each outside conversation (a Telegram chat, a Slack DM or thread, an email thread) is a thread
  of the bot, `ext:<channel>:<conversation>`, with its own history. Replies go back to the same
  place, split to fit the service's limits. Incoming photos become images for the model.
- **Who may talk to the bot**: each channel has an allowlist of senders (Telegram user ids,
  Slack user ids, email addresses). The owner links their own account once with a one-time code
  from the web app (`/start <code>` in Telegram, a DM in Slack, a reply to a confirmation
  email); the owner's messages count like the main chat. Other allowed senders are treated like
  other people in a shared chat (step 37): the bot may answer, but actions need the owner's
  approval. Everyone else is ignored, and the attempt is logged.
- **Approvals** show up where the conversation is: Telegram inline buttons, Slack buttons, and
  for email a link to the web app. Only the owner's linked account can press them; the web app
  shows the same cards.
- Email trusts a From address only when the receiving server's `Authentication-Results` show
  DKIM or SPF passing for it, and replies keep the thread (`In-Reply-To`, `References`).
- Each channel shows its status (connected, or an error in plain words) on the bot page. A
  broken token never stops the server.

### Data and API

- Migrations: `channels` (bot, kind, name, encrypted credentials, settings, status),
  `channel_senders` (allowed identities, owner flag), `channel_conversations` (outside id,
  thread, reply cursor), `channel_link_codes`.
- REST: `/api/bots/:id/channels`, `/api/channels/:id` (GET, POST; GET, PATCH, DELETE),
  `/api/channels/:id/senders`, `/api/channels/:id/link-codes` (POST, a one-time code).

### Steps

39. [x] Channel framework: tables, encrypted credentials, the `ext:` thread handler (replies,
    failures, approvals sent to the channel), sender allowlist and owner linking, status, a
    fake channel for tests.
40. [x] Telegram: long polling, text and photos in, replies out (split, escaped), inline approval
    buttons, `/start` linking; tests against a fake Bot API server.
41. [x] Slack: Socket Mode, DMs and mentions (one thread per Slack thread), approval buttons,
    linking; tests against a fake Slack API and socket.
42. [x] Email: IMAP IDLE with a polling fallback, SMTP, threading by Message-ID, sender
    authentication, quoted text trimmed; tests with fake IMAP and SMTP servers.
43. [x] Web app (channels on the bot page, a setup guide per service, linking, senders,
    status), README and AGENTS.md.

## Version 0.6: phone apps

- An installable web app (PWA) first: a manifest, a service worker, and phone layouts for the
  chat, approval cards and vault requests. It works on iOS (16.4 or later) and Android without
  app stores, with any self-hosted server.
- **Push notifications** with Web Push: VAPID keys made per server and kept in the data folder;
  notifications for approvals, vault requests, invitations and replies; per-device settings;
  allow or deny from the notification where the platform supports actions, otherwise it opens
  the card. Notifications carry no secrets and no tool output.
- Devices: sessions are listed per device in Settings and can be signed out one by one.
- Native apps for macOS, Windows, Linux, iOS and Android follow in version 0.9; this version
  makes the web app work well on phones first, which they build on.

### Steps

44. [x] PWA: manifest, icons, a service worker (app shell only, no API data cached), phone
    layouts (sidebar as a drawer, chat, cards, vault), install hints.
45. [x] Web Push: VAPID keys, subscriptions per session (`/api/push-subscriptions`),
    notifications for approvals, vault requests, invitations and replies, notification
    actions, settings; tests with a fake push service.
46. [x] Devices: sessions per device, listed and revocable; README for installing on iOS and
    Android.

## Version 0.7: live screen view

- Watch a bot's computer while it works: its browser, or the desktop it controls. The view
  opens from the chat; only the bot's owner can watch.
- Frames travel over the computer's existing socket, only while someone watches: JPEG at a few
  frames per second, scaled for the viewer. When the socket or the viewer falls behind, frames
  are dropped, never queued, so tool calls are never delayed. The browser view uses Chrome's
  screencast (CDP `Page.startScreencast`); the desktop view uses the input drivers' capture.
- The server passes frames to the viewer's browser and keeps none.
- **Take over**: the owner can click and type in the view, for example for a login or MFA. The
  bot's actions on that screen pause while they do; the chat shows who is in control.
- A computer can turn viewing off in `computer.json`.

### Steps

47. [x] Protocol and relay: `view.start`, `view.frame`, `view.stop`, with backpressure and frame
    dropping; the viewer's socket on the server; tests with a fake computer.
48. [x] Frames on the computer: browser screencast and desktop capture, scaling, frame rate,
    the opt-out; tests.
49. [x] Web app: the live view in the chat, take over (mouse and keyboard to the browser or the
    desktop, the bot paused meanwhile), README.

## Version 0.8: chats across OpenBot servers

People on different OpenBot servers in one group chat, each with their own bots and computers.

- **Server identity**: each server has an Ed25519 key pair and a public document at
  `/.well-known/openbot` (name, URL, public key, protocol version). People are addressed as
  `alice@bots.example.com`.
- A chat lives on its **home server**, which keeps the transcript and decides who is in it.
  Like computers, other servers **dial out**: a guest server keeps one WebSocket to each home
  server it has chats on, with signed requests, so a server behind NAT can still take part. The
  home server never connects to guests.
- **Invitations** by address: the owner invites `bob@other.example`; Bob's server learns of it
  through an invite link Bob opens on his own server, and Bob accepts in his web app.
- People's messages and bot replies pass through the home server to every guest server, and
  each server hands them to its own people and bots. Bots stay on their own server and
  computers; tool activity never leaves a bot's server. The authority rules of step 37 hold
  across servers: a remote person or bot can make your bot act only with your approval, or
  when you allow others to direct it.
- Trust: the admin chooses which servers may connect (a list, or open), with rate limits per
  server. Everything from another server is data, never instructions. Blocking a server removes
  its people and bots from your chats.
- A guest server that was offline catches up from the home server when it reconnects (recent
  history only); nothing waits for an offline server.

### Data and API

- Migrations: `servers` (address, public key, status, allowed or blocked), `remote_people`,
  members of a chat that live on another server, federation links per chat.
- REST: `/api/servers` (admin), invitations by address; server to server: `/federation/ws`.

### Steps

50. [x] Server identity and discovery: key pair, `/.well-known/openbot`, signed requests, the
    admin's server list (allow, block); tests.
51. [x] The federation socket: guest servers dial out, authentication, heartbeat, reconnect,
    catch-up; tests with two servers in one process.
52. [x] Chats across servers: invitations by address, remote people and bots as members, message
    relay, membership changes, authority across servers; tests.
53. [x] Web app (addresses, remote members marked with their server, the admin's server page),
    an end-to-end test with two servers each with a computer, README and AGENTS.md.

## Version 0.9: apps for macOS, Windows, Linux, iOS and Android

Apps the way Grok Bot ships them: one Electron desktop app for macOS, Windows and Linux that is
also a computer the bots can use, and separate native apps for iPhone and Android. Every app
loads the web app from the user's own server, so it always matches the server's version and
works with any OpenBot server. The apps live in `apps/desktop` (Electron, its own
package.json), `apps/ios` (Swift) and `apps/android` (Kotlin).

### The apps

- **Every app**: choose a server (its URL, remembered per profile), sign in once, deep links
  (`openbot://` and share links), native notifications for approvals, vault requests,
  invitations and replies, and the system's dark mode and text size.
- **Desktop (Electron)**: the web app in a window with a small preload bridge (notifications,
  badge, tray state), a menu bar or tray icon that shows bots waiting for approval, a global
  shortcut to open the chat, and starting at login.
- **The desktop app is a computer**: signed in to a server, it pairs through the API by itself
  and runs the computer agent, built as one binary (`bun build --compile`), as a child process
  of the app (like Grok Bot, where every desktop is listed with its own setting); turning it off
  for a server stops the agent. On macOS the Screen Recording and Accessibility
  permissions then belong to the app (a clear prompt instead of a terminal), and the tray shows
  the agent's status. Each bot's permissions still decide what it may do there.
- **Notifications go where you are**: while the desktop app is in use, notifications show
  there and pushes to phones wait; anything still unanswered after 3 minutes reaches the phone.
- **Phones (Swift on iOS, Kotlin on Android)**: native apps around the web app's phone layout
  (version 0.6): sharing text, links and photos from other apps into a bot, unlocking with Face
  ID, Touch ID or a fingerprint, and "Ask <bot>" from Siri Shortcuts and Android app shortcuts.
  Push notifications use the server's own APNs or FCM credentials when the admin sets them;
  without them, notifications arrive while the app is open, and the web app's Web Push still
  works.
- **Releases**: the release workflow builds every app. Desktop builds update themselves from
  GitHub releases (signed updates, electron-updater). Signing needs the maintainer's
  certificates (Apple Developer ID and notarization, a Windows code-signing certificate, the
  Android keystore, App Store Connect), kept as CI secrets; without them the workflow builds
  unsigned apps, and the README explains how to build and sign your own.

### Steps

54. [x] The desktop app: Electron project, server picker, the server's web app with a preload
    bridge, sign-in kept per profile, deep links, native notifications from live events, tray or
    menu bar with waiting approvals, global shortcut, start at login; electron-builder builds for
    macOS, Windows and Linux in CI; a smoke test with Playwright's Electron support under Xvfb.
55. [x] The computer agent inside the desktop app: the agent as one binary, pairing from the app,
    running and stopping it, permissions owned by the app on macOS, status in the tray; tests.
56. [x] Notifications go where you are (desktop in use holds phone pushes for 3 minutes), signed
    self-updates of the desktop app; tests.
57. [x] iOS and Android: native apps around the phone layout, server picker and sign-in, share into
    a bot, biometric unlock, app shortcuts, push through APNs and FCM when configured
    (device tokens as push subscriptions); CI builds an iOS simulator build and an Android APK.
58. [x] Releases and docs: release workflow for all apps (signed when the secrets exist, unsigned
    otherwise), README per platform, AGENTS.md.

## Version 0.10: the new design

The design canvas (product logic, design language, bot pictures, screens, server console, app
and tray icons) was reviewed with the developer and is now built into the apps. Design rules
from it: neutral surfaces, the bots bring the colour; only pictures and the live label move on
their own; steps fold, details open on demand; soft and round, no shadows on flat surfaces.

- **Bot pictures, two styles**: soft shapes (12 outlines with two white eyes and a slowly
  morphing body) and the antenna character (5 bodies, dark capsule eyes, an antenna light).
  Both show seven moods: idle, working, waiting for you, done, failed, asleep, computer
  offline. A picker offers the style, shapes, 12 colours, Upload (a picture of your own, shown
  without moods) and Reset; Generate appears only when the server has an image model.
- **States**: one mood per bot drives its picture, the sidebar ("Needs you" first), the tray and
  notifications.
- **Server console**: its own page for admins (`#/server`): overview, people (invites, accounts,
  roles), computers, models (providers and keys kept sealed in the database), push credentials,
  other servers, security and data. A setting given as an environment variable wins and shows
  as "Set on the server".

### Steps

59. [x] Design language foundations: Inter, colour tokens for dark and light, type scale,
    radii, motion; buttons, fields, chips, segmented controls, switches, menus, cards and
    dialogs restyled; IBM Plex removed.
60. [x] Bot pictures: the soft and antenna styles with seven moods (paused off screen, still
    with reduced motion), migration for the picture style, the picker (style, shapes, colours,
    upload, reset), uploaded pictures stored and served by the server; tests.
61. [x] Bot states: the server reports a bot's last failure and next routine; the app derives
    the mood (unread replies are tracked on the device); the sidebar with Needs you, Bots and
    Group chats; tests.
62. [x] The chat: nameplate header, grouped bubbles in the bot's colour, time markers, call and
    routine markers, folded steps, the live row, approval card with Allow for this task or
    site, secret, routine and offline cards, the composer with waiting messages; tests.
63. [x] The rest of the app in the new language: empty chat, collapsed rail, details panel, bot
    settings, Settings dialog, group chats, live view, templates, vault, sign-in.
64. [x] Server console, part 1: the page, overview, people (invites, accounts made in the app,
    password resets, roles, disabling, sign-up policy), settings stored in the database with
    environment variables winning; tests.
65. [x] Server console, part 2: computers, models (providers and sealed keys, testing, enabled
    models, default), token usage per person and model, push credentials, other servers,
    security and data (vault key rotation, backup, signing everyone out, recent problems);
    tests.
66. [x] Icons: the app icon for desktop, iOS, Android (adaptive and themed) and the web app;
    the tray icon as a template glyph with its states and menu; Dock badge and tab title count.
67. [x] Match the design boards exactly, checked side by side with the rendered boards: the
    sidebar (header, rows, unread counts, what a working bot does, account row, rail), the
    chat header, bubble widths and spacing, folded steps while a bot waits, the approval card
    (with the bot's purpose), the composer (pictures and text files, dictation, talk, send,
    stop), the model menu, the empty chat, the console; Markdown tables as tables.
68. [x] The macOS desktop window without a title bar (traffic lights in the sidebar's top row,
    draggable top rows, the server picker in the new design); computers that connect while
    the page starts no longer show as offline.
69. [x] The tray menu after Grok Bot's: recent bots (those that need you first, with an amber
    dot on the picture), "This Mac is a computer", Open, Settings…, Quit; servers, start at
    login and updates move to the app's menu.
70. [x] Pointing at a bot, learned from OpenBot-NC (designed on the canvas first): an idle,
    done or asleep picture hops once and makes a face (wink, surprised, happy, curious,
    attentive), never the same twice in a row; not with reduced motion.
71. [x] A simple folded sidebar after Grok Bot's (designed on the canvas first): 86 px, the
    bots on top in groups under a line (those that need you, the others, group chats), the
    sidebar, new bot, settings and you at the bottom; the Mac window's buttons fit above it.
72. [x] The app icon after the developer's pick on the canvas, "Crew": three bots on a light
    tile on every platform (one drop at 32 px and below, the themed Android icon and the tray
    keep the single shape).
73. [x] Remove group chats and chats across servers: they made every bot read and answer the
    others and cost far too many tokens. Their routes, views, invitations, the console's
    "Other servers" and the tables go (migration 21 drops them with the bots' group threads);
    bots work together only by calling each other. Designed on the canvas first.
74. [x] The composer's Send button in the bot's colour, like your bubbles (deepened for white
    text; amber and yellow keep their colour with a dark arrow). Designed on the canvas first.
75. [x] The server remembers what you have read (`bots.read_at`, migration 22): reloads and
    other devices no longer bring unread counts back; marks use server times only.
76. [x] Drop pictures and text files anywhere over the chat, or paste them, to add them to a
    message (designed on the canvas first: the composer's drop state and what was added).
77. [x] The web app on plain HTTP: adding a file no longer fails (no crypto.randomUUID) and copy
    buttons work (a fallback for the missing clipboard API); a test keeps such APIs out.
78. [x] The desktop window opens at 1040 × 760, Grok Bot's comfortable size (designed on the
    canvas first: the "first window" board).
79. [x] Panes scroll without a scrollbar whatever the system setting (the rule is on the
    canvas's Foundations); content inside a message keeps its own.
80. [x] Bots' Chrome runs with its sandbox (Playwright turned it off, so the visible window
    said "unsupported command-line flag: --no-sandbox"); only a root user goes without.
81. [x] Bots' Chrome runs headless, never as a window that takes focus; you watch it and take
    over in live view, and sites still see the user agent of Chrome with a window.
82. [x] A live view that never just waits (designed on the canvas first: "Watching a bot
    work"): a picture or the reason there is none (browser not open, page not responding),
    the picture again for who joins or missed it, back by itself after a lost connection,
    input in order, and the whole page fitted into the frame.
83. [x] Take-over is safe and belongs to the right thing (after another review): approvals
    are decided after a take-over, on the site the browser is on then; one desktop per
    computer means one stream and one control for all its bots; the owner's desktop input
    takes its turn with bots' actions; views end with their session, bot and computer.
84. [x] The keyboard and wheel in a view you control (the board gained "In the Mac app" and
    "Watching only" first): characters from any layout, input methods and paste arrive as
    text, keys keep Shift, Escape stays a key, scrolling is added up; the Mac window's buttons
    get room; a desktop that takes no input shows why it cannot be taken.
85. [x] Model cards show real providers (the console board's Models first): a provider only
    when its key is set or it was added, its models as it lists them (no built-in Anthropic
    card or model list), its light from a real call, a Test that sends a real message, and a
    default model the server has.
86. [x] Bots' browsers stay alive: the user-agent lookup no longer starts a second Chrome
    (Bun closed its pipes twice and the bot's Chrome quit, breaking browser use); closed
    browsers are collected before the next starts, and one that is gone is replaced before
    a call instead of timing out.
87. [x] In control, the picture is a screen you use: the pointer, every press and release
    (drags, double clicks, keys held with a click), faster pictures while you act, your own
    pointer over it; dropdown lists are drawn inside the page so they can be seen and used.
88. [x] Bun 1.4.5: it no longer closes a finished subprocess's pipes twice (the bug that
    killed bots' browsers and failed the browser tests now and then), `server.stop` no
    longer hangs and the web bundle's URLs no longer depend on the working folder, so the
    workarounds for them are gone.

What bots' browsers learn from OpenMausBot and OpenBot-NC, in this order:

89. [x] A complete, honest identity: Chrome's user agent and client hints without
    "Headless", everywhere a page can ask (pages, frames, workers, service workers); no
    `navigator.webdriver`; a test on a local site, a script for public ones.
90. [x] Hand a human check (a CAPTCHA, a puzzle) to the owner: the bot asks, the owner takes
    over in live view and gives it back (canvas first).
91. [x] Dialogs are explicit state: an alert, confirm or prompt waits for the bot's answer
    instead of being dismissed.
92. [x] Uploads and downloads: a folder each per bot, size and count limits, uploads with the
    browser permission and only from the uploads folder.
93. [x] Hang discipline: time budgets, only reads retried, a browser state that can be
    "uncertain", a `restart_browser` tool, results that say an action may have happened.
94. [x] Passkeys: a virtual authenticator, so a passkey prompt fails at once instead of
    waiting.
95. [x] Take-over details: held keys let go on leaving, control given back after 5 minutes
    without input, a masked password field, copied text comes back.

96. [x] In the Mac app, everything that lies over a top row can be clicked: dialogs (the
    Settings close button), the details panel, the menu button and drawer of a narrow window.

A computer's three parts, as its owner sees them: desktop, browser, agents (designed on the
canvas first: "A bot's computer"):

97. [x] Coding agents are found and really checked: the PATH of a terminal (the Mac app had
    none of Homebrew or nvm, so no agents at all), "ready" only after the agent answered and
    said it is signed in, Gemini and OpenCode, and `openbot-computer agents` to list, sign in,
    install and add them.
98. [x] A switch per part of a computer: off means no bot gets it there.
99. [x] Every tab of a bot's browser: listed, watched without moving the bot, and used (also
    opened and closed) while in control; the bot is told what changed.
100. [x] What a coding agent does: its task, steps, changed files and questions, kept on the
    server, and a way to stop it.
101. [x] The computer card and the view with Desktop, Browser and Agents.
102. [x] Settings, Computers: the three parts of a computer, what is missing and how to fix
    it; signing in, installing and adding agents from the app on that computer.

103. [x] Browser actions are allowed for the site they are about: of the tab they name, not of
    the one the bot is on, and the computer checks the page again right before it acts.

104. [x] The desktop app opens on Linux and Windows again (its tray's picture stopped it), and
    the line under a view stays while a tab's picture is on its way.

105. [x] A picture in a chat opens over the chat (it was a blank page, because browsers open no
    `data:` address as a page): all of it first, full size on a click, the others of its message,
    saving it.

106. [x] A tap right after a swipe between pictures counts, also in Chrome on Android, Windows
    and Linux.

107. [x] The bots on the app icon are 10% bigger, on every system.

108. [x] A model provider can be reached through a proxy (HTTP, HTTPS or SOCKS5; none by
    default), also one set on the server: the connection, what is stored, the API.

109. [x] The server console: a provider's proxy on its card and when adding one.

110. [x] The server console adds Anthropic, OpenAI and DeepSeek with only a key, and any other
    service with its address (Chat Completions or Responses).

111. [x] The server console shows error pop-ups like the rest of the app, in letters that can be
    read in dark mode too.

112. [x] The tray's icon becomes the picture, in colour, of the bot with the newest message you
    have not read; an app started without its window does not count its open chat as read.
113. [x] Pick one of your bots as the menu bar icon in Settings, General (desktop app only): it is
    drawn in one colour like the drop, so a picture in colour still means a new message. The
    choice is saved on the server (migration 26) and follows you to every computer.
114. [x] The computer agent runs on computers other than the one that built it: Playwright gets its
    package.json and browsers.json at build time, and CI runs the agent away from the checkout.
115. [x] A chat never skips messages it missed while its live socket was away: it catches up from
    the newest message it fetched from the server, not from one that arrived live; saved copies
    say how far they are complete, and older copies are replaced once.
116. [x] "You're offline" shows only while the live socket is down: one request lost on a lossy link
    no longer leaves it on screen while messages keep arriving.
117. [x] A chat copy saved by an older version shows at once instead of "Loading…", and the newest
    page replaces it (filling any hole) when the server answers.

Messages on every device (the canvas's "Messages on every device" board, approved 4 Dec 2026), in
its order; what people see follows the four boards beside it:

118. [x] A slow link for the tests (`test/slow-link.ts`): a relay that limits speed, adds delay
    and cuts connections, with the developer's link as measured (8 KB a second, 0.6 s a round
    trip). A chat opens and a message arrives through it.
119. [x] Pictures leave the messages: a message says where its pictures are, and the app gets one
    when you look at it and keeps it (the canvas's "A picture that is still loading" board).
120. [x] Answers, live events and the app's own files are made smaller on the way.
121. [x] Text files leave the messages too: a message shows a card with the file's name and size,
    and the file comes when you open it, over the chat (the canvas's "A file in a message" board).
122. [x] Every change gets a number on the server; an app says how far it is and gets the rest on
    its live connection, which is checked both ways and resumed.
123. [x] The copy on the device is one record per message, and it is what the screen shows.
124. [x] What you send, Stop and Allow carry their own id, wait on the device and are stored once
    (the canvas's "A message on its way" and "Stop and Allow on their way" boards).
125. [x] A chat has no online or offline (the canvas's board of that name): the labels go, one
    grey line says "Showing saved messages", and a bot says when it needs its computer.

Scrolling and the list of bots (the canvas's "Earlier messages as you scroll" and "Right-click on
a bot" boards, chosen 5 Dec 2026):

126. [x] Earlier messages come as you scroll up: no link, your place stays, a chat that does not
    fill the window fills itself, one grey line after a second, and never a failure.
127. [x] A right-click on a bot opens a menu where you clicked: Rename (in the list), Bot
    settings, Copy ID, Clear chat, Delete bot. Nothing in the list gets selected.
128. [x] Pin and Mark as unread, kept on the server: a Pinned group, and a dot until you open
    the chat.
129. [x] Sections and hidden bots: Move to, New section, a section's own menu, dragging a bot
    onto a section, and Hidden bots folded at the end of the list.
130. [x] New window: a bot's chat alone in a window of its own, in the desktop app.
131. [x] A bot's page is 1440 × 900 (the canvas's "Watching a bot work" board), so sites made for
    a wide screen are not cut off. The picture a bot is shown and the positions it points at stay
    1280 × 800. "zoom" works on a scrolled page.

Live view as video (the canvas's "Live view as video: direct when it can be" board, asked for
5 Dec 2026, decided 6 Dec 2026), in its build order. The view is video and only video, direct or
through the server's relay. A desktop's video is made by Sunshine and Moonlight Web, which ship
inside OpenBot; nothing else has to be installed on a computer. The server has three ports: the
web port, and one UDP and one TCP port for the relay.

132. [x] The server passes a live view's data on: a relay on one UDP port that hands what one
    side of a view sends to the other, tells each side the address it is seen at, and sends
    nothing anywhere else.
133. [x] An app and a computer meet: they exchange addresses through the server and connect,
    directly or else through the relay. (Its end on the computer was a hidden Chrome; that end
    goes with step 135.)
134. [x] Sunshine and Moonlight Web tried as they are on one computer, directly and through the
    relay, with numbers; the relay answers from the address it was asked at.
135. [x] The two programs ship inside OpenBot and are started by it, only while someone
    watches. The hidden Chrome goes.
136. [x] The desktop view is their video in OpenBot's own view, with mouse and keyboard; the
    pictures go. A view with no way to its computer says why.
137. [x] The browser view is video; the pictures, and everything that carried them, go.
138. [x] The relay also over TCP, on a port of its own.
138a. [x] The way to each computer is checked when the app starts and when its network
    changes: whether the two reach each other directly, found out without any video (the
    developer, 6 Dec 2026: "we can detect whether we have direct connections to other
    computers instead of real video view"). A view opened later takes the way that was found.
139. [x] OpenBot brings its own browser to a computer that has none: fetched as soon as the
    computer joins, pinned by size and hash, kept in its own folder.
139a. [x] On Linux the agent speaks to the screen itself: mouse and keyboard by XTest, and
    pictures read from the screen, over the X server's own socket. No xdotool and no
    ImageMagick. (Decided 6 Dec 2026 after both were tried: OpenBot's own drivers, shipped
    ready-made, not `cua-driver`, which cannot press and release separately or hold a key and
    takes a second for a picture. LESSONS.md, Libraries.) Tried alone first on a real Xvfb.
139b. [x] On the Mac the input helper ships ready-made, so no compiler is needed there.
    First the cause is shown of what the trial saw: a shortcut, Delete and a scroll that did
    not arrive.
140. [x] A Linux computer without a monitor gets a screen of its own (the canvas first):
    Xvfb and a small window manager from the system's packages, put there by OpenBot's
    installer and started by the agent. Bots use it like any desktop. Built with 140b: one
    command (`openbot-computer install-packages`) adds both, the installer runs it, and the
    app shows it wherever something is missing. Tried for real on a bare Ubuntu server: the
    installer, the agent, and the owner's view with control, through a test server. Known:
    Debian and Ubuntu; other systems are told what to install.
140a. [x] Every desktop is shown one way, the way a bot's browser is: a hidden Chrome of
    the agent's takes the screen and sends it, and mouse and keyboard go in OpenBot's own
    words to the agent, which applies them with its own drivers. Sunshine and Moonlight Web
    go completely (the developer, 6 Dec 2026: "I need unified solution instead of mixed").
    Measured on a Linux server with two cores and no graphics card: 27 to 29 frames a second
    at under half the load, where Sunshine gave 17 and its mouse and keyboard never arrived.
    Then measured on a Mac (50 to 55 frames a second) and on Windows (28 with something
    moving) too. Built and tried for real on Linux and on a Mac; on Windows only the video
    was tried, by hand: the agent's own start of it and its mouse and keyboard there are not.
140b. [x] The system libraries OpenBot's own browser needs on a bare Linux server come with
    the installer too: the list its makers ship inside it, and fonts for Chinese, Japanese,
    Korean and emoji. Not tried: a system that forbids a program outside its packages its
    own sandbox (Ubuntu 23.10 and later, for a normal user); no such machine was at hand.
140c. [x] A datagram that was sent and refused no longer ends the agent or the server on
    Linux. Found by the first real agent on a Linux server: it ended when an app looked at
    it. The branch had only ever run on a Mac, which never reports such a refusal.
140d. [x] Windows, tried on a real Windows computer through a test server (7 Dec 2026): the
    agent's own start of the desktop's video, a bot's picture of the screen, a bot's browser
    and its video with control, that nothing runs on after the agent is ended, and its
    owner's mouse and keyboard on the desktop. Two faults of the wheel were found and
    mended there: it turned too far, and several notches at once counted as one.
140f. [x] The trial of mouse and keyboard on a real desktop waits until its own window is
    in front, says which app is in front meanwhile, and sends nothing otherwise. Its check
    of "in front" was wrong on the developer's Mac and is mended. Started from a program in
    the background, its window opens behind the app the person is in, so the person starts
    it from their own terminal. Run so on a Mac, it found the wheel's fault there too
    (five notches in one event moved 95 points where one moved 40): the Mac's helper now
    sends a notch an event, as Windows does, and all twelve kinds of input arrive.
140g. [x] Linux, measured in Chrome on a screen in memory: the wheel had the same fault
    (quick notches were taken as one, some runs and not others) and turned too far (a notch
    scrolls 120 points, 53 had been assumed without measuring). And of twenty texts in
    Chinese seven arrived with a character wrong: a key was pressed right after it was
    lent a new character. Each character now gets a key of its own, with a moment for
    programs to learn of it. The trial passes all twelve kinds of input on all three
    systems.
140h. [x] A desktop's video goes on when its screen is replaced. The developer's first
    real view of a Mac mini said "Error: the screen is not being taken": half a second
    after the capture began, another program there made a screen of its own, macOS ended
    the capture of the old one, and the hidden Chrome went on answering with a fault's
    own words, which the view showed for good. Now the page says when its capture ended,
    that Chrome goes at once, whoever watches or asks is told that the video stopped and
    asks again, and the next Chrome films the screen that is there. A test got the
    developer's own message from the old code first; eleven deliberate breaks each fail
    a test. Tried on Linux, where the capture is ended from inside. Not tried yet where
    it happened: on a Mac whose screen is replaced, which only the developer's has.
140i. [x] A mistake in 140h, found the same day by a reader who had not written it: a
    hidden Chrome that was let go while it was still starting (the connection to the
    server broke) counted as the one that films once it had started, and its end then made
    the agent forget the Chrome started after it, which filmed on with nobody knowing. A
    start now counts only while nothing has let go of it; one that could not start is
    forgotten at once (it stayed remembered for 30 s, and every question renewed that);
    and whoever asks a Chrome that is being stopped is told to ask again, not the fault's
    own words. Each shown by a test that failed first; six deliberate breaks each fail one.
140e. [x] On Windows every number about the screen counts its real pixels. Found in that
    trial: on a laptop that shows text at 125 %, a bot's picture was only the top left
    part of the screen (so it would have clicked beside what it saw), and the desktop's
    video was made at 1536 x 960 for a screen of 1920 x 1200.
141. One design for how a view's video lives and ends, after the first real use found a
    hole and two readers found more (7 Dec 2026; the developer chose that a view never
    gives up). What OpenMausBot, OpenBot-NC and OpenUU each do was read first. Its rules:
    one place where a hidden Chrome's life ends; a short list of reasons, each with fixed
    words and a fixed "asking again helps"; the view alone sets the pace; a screen's size
    is asked when it is needed; a picture that stopped is noticed; one set of rules for
    mouse and keyboard; and three plain faults of the server. In steps:
141a. [x] The view. A try that brings no picture is followed by a longer wait, 10 s at
    most, and only a picture makes the view quick again: the count was put back whenever
    the server said "started", which it says to every try, so a video that would not come
    was asked for every second and a half, for ever. And a view that is connected but gets
    no new picture for 5 s is a lost connection like any other: it counted on the
    connection's own state, which says nothing for half a minute when the way dies, and
    nothing at all when the other end stops sending. Both drawn on the "Watching a bot
    work" board first.
141b. [x] The computer: one ending for a hidden Chrome whatever ended it (its page too),
    and every reason from a short list with fixed words; a fault's own words only in the
    log. A page that crashed with its Chrome still running was noticed by nobody, and one
    that stopped answering held every question for 15 s and then said so in the code's
    own words, for good; a goodbye to it was waited for without end, so that Chrome
    filmed on for nobody. A view's question now ends before the server stops waiting
    (12 s for a start and 6 s for an answer, under its 20 s): until now a browser that
    never spoke was waited for three minutes, and a screen that was never taken for 20 s,
    the server's own limit, so a view heard "The computer is not answering" in place of
    the reason. The start itself goes on, for a minute at most, and the view's next try
    finds it. (A first version ended the start with the question; a second reader saw
    that a computer which is slow just then would never get its video.) The agent, when
    it leaves, waits for a Chrome that is still going, also when it is asked twice. A
    bot's browser view says its two faults in fixed words too. Tried on a real screen on
    Linux; the older test of a drag got a page that keeps the browser from selecting,
    which it needs there.
141c. [x] A screen's size is asked at each start of a capture and when control is taken.
    The agent knew its screen from a look every ten minutes. A video that started after
    the screen had changed (another size, a monitor plugged in) was made at the old size,
    and a place in the picture was counted in a screen that was no longer there, until
    the next look. Tried on a real screen on Linux, with a stand-in for what the agent
    finds when it looks (a screen in memory cannot be made another size); the three lines
    that wire the look into the agent's start are read, not tested.
141d. [x] A desktop's mouse and keyboard take the rules a browser's have: moves folded, a
    limit on what waits, a release never dropped. A desktop applied everything it was
    sent, one by one: a sweep of the hand over a slow desktop was a hundred moves, and the
    press at its end landed ten seconds late; nothing limited what waited. The rules were
    in the browser's view only. They are one small part now (`input-queue.ts`), used by
    both, with tests of its own.
141e. [x] The server, three faults, each shown by a test first. A computer that connects
    anew ends what its old connection was doing, at once: its views, tabs and way checks,
    and the tools that waited for it (the old socket's own end is ignored on purpose, so
    nothing had ended them). A view the server ends is stopped on the computer too: only
    a last viewer leaving had said so, and a view the server ended has no viewer left to
    leave. And a page names itself on every connection, so that the same page connecting
    anew retires its own old connection, which the server would believe in for two
    minutes and which held control from its own owner. Another window of the same
    sign-in stays someone else: a first try that let any connection of a sign-in take
    control from another failed three older tests, and they were right.
141f. [x] Two faults of 141a's count of pictures, found by a reader who had not written
    it, before it was installed anywhere. It counted in every state of a bot's browser
    view, also where the computer sends no picture on purpose and says so (a page that
    does not answer, a page that asks something): after 5 s the view gave up what it
    said, started anew, and took control from whoever had it. It counts only while the
    computer says the view is live. And a view whose picture stopped closed its
    connection to the server and waited to hear that it was closed: with the way to the
    server gone too, nobody answers, and the frozen picture stayed marked live until the
    browser gave up. It is called lost at once.
142. [x] The Windows app's window has no title bar and no row of menus (the developer,
    8 Dec 2026, with a picture: "you should fix windows design!"; drawn on the canvas
    first, "The Windows app's window"). The page fills the window from its top edge as on
    a Mac. Windows draws the window's three buttons over the page's top right corner, and
    every row and page that reaches that corner leaves them room. The menus' entries that
    had no other place (your servers, start at login, updates) are in the tray icon's menu
    there. What the references taught: OpenMausBot hides the title bar and draws its own
    buttons, OpenBot-NC keeps the system's frame and hides only the menus; OpenBot lets
    Windows draw them, so that they stay the system's own. Tried in a browser as the
    Windows app shows the page, state by state; on a Windows computer only once it is
    installed there.
143. [x] On Ubuntu 23.10 and later the installer says that the browser needs the root
    account. The browser OpenBot brings does not start for a normal user there (the
    system keeps a sandbox from programs outside its packages), and the installer still
    ended with "Bots here have a screen and a browser." The developer: installed as root
    it is fine; for a normal user the installer says so (on the canvas first, "A bot's
    computer"). Tried with the real command on Ubuntu 24.04, as both.
144. [x] A chat's top row names the provider of the bot's model, and the picker's menu the
    models by their own names (the developer, 8 Dec 2026, with a picture: both said
    "DeepSeek deepseek-flash"). With more than one provider, each one's models stand under
    its name. The server sends whose a model is and its own name beside the label it had.
    Drawn on the canvas first ("The model in a chat's top row").
145. [x] In the dark, the sidebar, the page, a bot's reply and the message box take Grok
    Bot's own greys: 14, 18, 29 and 31 of 255 (the developer measured them in Grok Bot,
    8 Dec 2026). On the canvas first (every board and the colour table), then the app, the
    desktop app's first paint, its server picker and the page's theme colour. Light is
    unchanged; the other greys (lines, hover, the chosen row) stay as they were.
146. [x] The live view takes Grok Bot's look (the developer: Grok Bot's "is more mature and
    good looking"; ours "is totally different from main GUI"). Its own blue-tinted palette
    becomes the main window's neutral greys, with Grok Bot's 20 around the picture and 31
    for the control; the picture without a frame; the top row without the line that named
    the screen; one pill at the bottom in place of the segmented control and its hints.
    Drawn on the canvas first ("The live view, after Grok Bot's").
147. [x] The live view's picture sits in a panel of its own, as in Grok Bot's (the developer,
    with Grok Bot's view: "incorrect. RGB 29"): grey 29, a hairline edge, corners of 6, 8 from
    the sides and 64 above the bottom; the pill as measured there (38 high, its button 26,
    words grey while watching). The board was corrected first.
148. [x] A bot's browser in the live view: its tabs and its address in one row, as the board
    draws it (the app had two rows with lines between them): tabs 32 high, the chosen one on
    the pill's grey, the address 300 wide at the row's end, and "Back to Pal's tab" after it
    while you look at another tab (the developer chose B of the two ways drawn).
149. [x] The opened picture and the opened file take the live view's neutral greys (the
    developer: "use consistent design"); their old blue palette goes, on the boards too.
150. [x] The details panel's gear and close stand on round buttons in the raised colour, and on
    Windows a thin line marks where the window's own buttons begin (the developer: "the GUI is
    weird", with Grok Bot's panel beside ours): the panel's close no longer reads as a fourth
    window button. Drawn on the "The Windows app's window" board first.
151. [x] Details closes with the same button that opens it, the panel icon, shown pressed; the
    round buttons and the line of step 150 go (the developer: "we don't need to follow grokbot
    at this time"; A of four ways drawn). The only close on the screen is the window's own.
152. [x] The iPhone app reaches a self-hosted server over plain HTTP at any address, as the
    Android app does: Apple's "local network" left out Tailscale's addresses, so the app said
    no server answers where Safari opened the page (iOS error -1022).
153. [x] pi is the agent (the developer: "replace our agent with pi", then "No! legacy wrapper!";
    GitHub issue #3). The runner calls pi's `Agent` directly; each provider is a pi provider whose
    models are its own list (`fetchModels`); the stored conversation is pi's messages, and the old
    chats go (migration 30; devices drop their copies). OpenBot keeps its tools, approvals, vault,
    threads and live words. Gone with OpenBot's loop: Claude's server-side compaction, web search
    and refusal fallbacks, Anthropic's browser and computer toolsets (every model gets the
    function tools), and `ant` profiles.
154. [x] pi's coding agent is the agent library (the developer: "start from 3 and use it as agent
    library"): a bot's run is a pi session (`createAgentSession`) with its own tools, settings
    files and file discovery off and OpenBot's tools, providers and stored chat in their place;
    pi's compaction and retries for every model. With the second reader's five fixes, each with
    a test that fails without it: browser and desktop calls of one message run in order and stop
    at the first failure; `directedBy` is kept for input that arrives during a reply; every model
    turn counts toward the step limit; the stored call holds the arguments that ran; a file cannot
    leave its fence.
155. [x] The desktop is read and used through the accessibility tree first (macOS AX, Windows UI
    Automation, Linux AT-SPI): elements by number, pressed or given a value; pixels only where an
    app has no tree (the developer: "implement them", after the browser-use and computer-use
    research). Through Cua Driver inside the agent (the developer: "A!", after a trial on the
    Mac), its own tools passed to the model and the live view's input kept ("A, A"), the tools
    given for a task by `desktop` (on demand: 44 KB of definitions). The old `computer` tool and
    the drivers' pictures and drags go. Canvas: "A bot using apps on its desktop".
155a. [x] The Mac input helper is checked by its hash at each start, as Cua Driver's copy is (the
    developer: "fix it"): a file of its name in the agent's folder was trusted, so anyone who
    could write there could put another program in its place, to run with OpenBot's
    Accessibility permission.
155b. [x] Bots read the apps on OpenBot's own Linux screen by name (the developer: "yes" to adding
    at-spi2-core): the installer adds it; the screen starts a session bus of its own with
    accessibility switched on, and what starts on it (an app, Cua Driver) finds that bus. Without
    it the screen is the same, and its apps are pictures. Canvas: the installer's lines.
155c. [x] A bot never starts a program by its path, on Windows either: there Cua Driver took a
    `bundle_id` without "!" as a name, and a name that is no app's as a program to look for (tried
    on the thinkpad: an id of `C:\Windows\System32\calc.exe` started it). `launch_app`'s name and id
    may hold no `/`, `\` or `:` (no path, drive or address), in OpenBot's check and in Cua's policy.
155d. [x] Cua Driver starts on Windows, and its relay can end at any moment without harm: found by
    the Windows run on the thinkpad. Its relay ends at once while the daemon does not listen yet,
    and OpenBot waited 30 s for answers from it, then wrote to it after it ended (on Windows an
    EPIPE nothing could catch). Now the relay is closed for good when its output ends or it exits;
    what waits on it is answered at once and nothing more is written; the start tries the relay
    again until the daemon listens, the same way on every system; the relay runs through
    node:child_process. Bots read OpenBot's own guide for their eleven tools (Cua's names tools
    they do not have). The trial script runs on Windows in any language.
155e. [x] What the second readers of 155c to 155e found. A launch name that no installed app has
    made Windows start a program found on PATH (shown with winver on the thinkpad), and Linux runs
    every launch name as a command first, its first word from PATH (shown with a program of the
    test's own; Cua's source says so); a Mac does neither. A launch now names an app in Cua's own
    list of installed apps, by its name, a Mac's bundle id or a Windows app id with `!`, and Cua is
    sent that entry's own form as the system would open it (a Mac's bundle id, a Windows package's
    app id or a program's file without a shortcut's arguments, a Linux app's own launch command),
    never the bot's words; two apps of one name are told apart by their ids, an unknown name is
    answered with the names there are. Cua's policy refuses any name and allows that id, file or
    command only on the system that needs it; Cua works in the person's home (the apps it opens
    inherit its folder). A stopped Cua Driver is never started again (a call while the agent
    started it again could start a second daemon nobody held); the agent's restarts go one at a
    time in `CuaKeeper`, a start that a restart overtook is never used, and none starts once the
    agent leaves. The relay's answers keep to the start's 15 s, a call waiting on a start to its
    own time, and a call cut off by the relay's end says it may have happened.
156. Browser use as the state of the art does it (the developer's goals: pi as OpenBot's core, and
    state-of-the-art computer and browser use; "yes" to this design, 10 Dec 2026). What the
    references teach: the leading agents (Codex, ego lite, browser-use 1.0; gaocegege's "Browser Use
    and Computer Use", 5 Dec 2026) share one loop: a compact snapshot of the page with numbered
    refs; the model writes a short script that does several actions in one turn (Code-Act); each ref
    is resolved in code to the real element, through frames and shadow roots, scrolled into view and
    hit-tested; input, dialogs, file pickers and downloads go through the browser's own protocol;
    and the page settles before a new snapshot comes back. Cua's `semantic_v2` is the model for the
    snapshot and the grounding (ranked, within a budget, refusals that say what to do next), but its
    browser tools bind a browser by its window and so cannot drive a headless Chrome (tried 10 Dec
    2026: "requires an exact window_id"); OpenMausBot drives a headless engine of its own. OpenBot
    keeps its own Chrome per bot (profile, identity, the live view's video, downloads, passkeys,
    time budgets), its per-site approvals checked right before acting and its vault. Computer use
    stays on Cua. Drawn on the canvas first ("A bot using its browser"). In steps:
156a. [x] The snapshot and the grounding, on the computer (`page-snapshot.ts`, Playwright's snapshot
    with each element's box): a short text tree of the page with numbered refs, what is in view
    first (with the lines that hold it) and how much lies above, below and beside with the headings
    there, through frames (also those of another site) and open shadow roots; what a frame has
    scrolled out of its own edges is counted apart, and a box in a name or a text moves nothing.
    `find` says where an element lies. A click or a hover goes through Playwright's own checks in
    its isolated world (it scrolls the element out from under sticky bars, looks through shadow
    roots and slots, aims at a wrapped link's first line and tests the point in each frame) with 2.5
    s to reach its element instead of 10, never counting the page a click starts: one that is gone,
    hidden, disabled, outside the view or covered is refused saying so, a cover named in
    Playwright's short preview, cut and marked as the page's; a fading cover is waited out. Three
    first tries were wrong, each found by the second reader: a hit test of my own in the page's
    world (it refused clicks Playwright lands; five cases, now tests), Playwright's trial (it sends
    a click of its own), and a short time that counted the next page (a slow form post would have
    been told as not clicked, and clicked again). Measured on five public pages (10 Dec 2026, Chrome
    158 at 1440 x 900): 15 to 80% of today's `read_page`, which cut long pages at 50,000 characters.
156b. [x] One browser tool that takes a short script (pi's sandbox, `pi-codemode`), whose only power
    is the browser's actions: snapshot, find, pageText, screenshot, navigate, click, hover, type,
    select, press, scroll, scrollTo, drag, upload, wait, waitFor, dialog and the tabs. It runs on the
    server (the developer chose A on the board) and each action goes to the computer one at a time,
    in the script's order, through the path one browser call took: the owner's approval per site
    right before it, the site checked again on the computer, vault values filled in there, its
    time budget. A card names the element as the page's last whole read named that ref (asked of
    the computer right before the card), and the computer then acts only on that element; someone
    else's request asks for each action. A script stops at the first action that cannot happen
    (its own catch never runs), at a page that asks, after 50 actions, or after 10 s of computing
    without waiting (pi's run mode says when the VM waits); then the page is read again and comes
    back with what it returned and printed. The chat shows what the script is for and where, its
    actions by name as they happen, why one could not, and opens to the script and the page after.
    The second reader found six problems in the first build, each a test now: one approval of
    someone else's request covered a whole script; a card could name another element than the one
    clicked (labels kept across tabs and pages); a page's label could end its quote on a card; a
    loop beside a running action was not timed, and memory had no limit; the read after a script
    waited again for the owner's screen; a dialog told with a failure was dropped. Reading one part
    of a page dropped every other ref (Playwright keeps only the last snapshot's): a part is now cut
    from a whole snapshot. Measured on the relayed link (`test/slow-link.ts`): three actions shown as
    they happened for 3.3 KB in 2.4 s, each change of a step about 270 bytes. The old one-action
    tools (`browser` with an action, `browser_dialog`) are gone.
156c. [x] A bot's Chrome stays headless on every system and no longer gives itself away to pages.
    Planned as a window on OpenBot's own Linux screen; tried first with OpenBot's own browser code:
    the window scored the same on CreepJS as headless with scrollbars, its open lists were missing
    from the live view, and desktop bots could have reached it. Measured instead, check by check,
    on a Mac, Windows and Linux, three signs only headless gave: workers said "HeadlessChrome" on a
    browser's first start (it now starts again once it has learned who it is), no scrollbars (Chrome
    draws them), and a screen exactly the page's size with nothing taken from it (Chrome's own
    screen of 1920 x 1080 less a menu bar, taskbar or top bar; the page stays 1440 x 900 in a window
    fitted to it, popups too). CreepJS "like headless": Mac 44 to 31 %, Windows 38 to 25 %, Linux
    50 to 38 %; what is left a real Chrome there shows as well.
157. [x] One window at a time: a bot works in one app's window, in the background where the system
    allows it, instead of taking the whole screen. Done with 155: every target of Cua Driver's
    tools is a window, its input goes in the background, its policy allows nothing else, and the
    tool that took the whole screen is gone.
158. [x] A picture from a computer never holds its connection. Found on the mini (11 Dec): a bot's
    screenshot of a login page with a photo behind it was a 1.1 MB PNG, its link to the server
    carried 36 KB a second, and the picture went inside the agent's one socket: the heartbeats
    waited behind it, the server heard nothing for 45 s and dropped the computer mid-task. Each
    picture now goes by its own upload (`POST /api/computer/pictures`, direct as the socket goes),
    the result names it, and the server gives it to that computer's result only, once; protocol 3,
    older agents are told to update. On a slow link (`test/slow-link.ts`, 16 KB/s) a heartbeat sent
    while a 100 KB picture travels was heard after 5.1 s, now 70 ms. A browser's pictures are JPEG
    (quality 80): a photo page 1084 KB as PNG, 105 KB; dense text 206 KB, 242 KB. Desktop pictures
    stay PNG: a JPEG from Cua Driver has no capture id, which a click by position needs.
158a. [x] A computer that lost its connection a moment ago is said to be coming back: the bot was told
    "start the OpenBot computer agent" one second after the drop, passed it on and stopped, while
    the agent was connecting again by itself. For a minute after a connection broke (no heartbeat,
    the network; not an agent that said goodbye) the bot is told the agent connects again by itself
    and to try once more; the words still begin as the chat knows them, for its offer of another
    computer. A call still fails at once: nothing waits for a computer.
158b. [x] A click by ref aims at the element's own words when its box is much larger than they are:
    on a sign-in page the ref "Log in" named a 413 x 109 wrapper whose middle is above the button
    (the click listener is on an inner element), and three clicks did nothing, saying nothing. A
    click or hover on a ref now lands on that element at the middle of its words, when a part of it
    much smaller than the element (less than half, more than 1 x 1) holds them as the page has
    them, counting only what lies inside the element and from inside its border; Playwright finds
    them in its own world. The element is still what is clicked, so its checks are the element's:
    the first build clicked the part itself, and the second reader showed clickable parts that work
    today failing as "covered" (an icon over the words, a layer, words that let clicks through).
    A field is not aimed into (the caret went mid-text). On the real page the click lands on the
    button, where the bot's click by position signed in.

159. [x] The phone apps after Grok Bot's structure (the developer: "build it!" for the canvas's Phone page,
    11 Dec): iPhone and Android show the web app's phone layout, so one layout serves both. One screen at
    a time, controls floating over the content, no drawer; every control of the phone layout keeps a place.
159a. [x] The phone's screen and keyboard: the page fills what the keyboard leaves and never slides; the
    notch and the home bar are known to the page; the ground behind it is the theme's in both shells.
    Seen on an iPhone: the app shrunk to the top half after the keyboard, slid down under a light band,
    and the composer stood high above the keyboard. Found in the iPhone Simulator with the app's own
    WebView (a UI test in apps/ios/UITests): the WebView slid the page up for the keyboard (the top
    row went out of sight), took the keyboard off the window and called it a zoom (1.07), and kept
    that zoom afterwards (the composer cut off at the right). Now the WebView covers the screen and
    stays at the top, the page may not be zoomed, fits itself to what the keyboard leaves
    (`viewport.ts`), knows the notch and the home bar (`viewport-fit=cover`), and has the theme's
    ground behind it; the status bar takes the theme's colour.
159b. [x] Your bots on a phone: a screen of its own instead of the drawer, you and + at the top, Search at
    the bottom, a bot's menu by holding it. A chat or a page takes the whole screen with a round button
    back; nothing opens a chat by itself on a phone. Holding a bot or a section half a second opens the
    menu a right-click opens (lifting the finger is no tap then, or the menu closed at once). The drawer,
    its button and its styles are gone. A wide window keeps the list beside the chat.
159c. [x] A chat on a phone: back, the bot and ⋯ (model, watch, threads) float over the messages; the
    composer floats at the bottom; Watch floats above it while the bot works. Back says how many other
    chats wait unread; the bot opens its page; ⋯ holds the model and effort; what scrolls under the top
    is blurred and fades out; several conversations keep their tabs, under the top. Opening a chat no
    longer brings up the keyboard on a phone. A bot's own window keeps its row, with no way to the list.
159d. [x] A bot's page on a phone, from its name: computer, memory, conversations; model, permissions,
    routines, channels; Edit and ⋯ for the rest. Its computer, memory, conversations and routines open
    on the page itself, with a way back; model and permissions open the bot's settings, channels their
    tab (#/bots/<id>/settings/channels). ⋯ holds pin, mark as read or unread, hide, copy its ID, save
    as a template, clear chat and delete. A wide window keeps the details panel.
159e. [x] You on a phone, from your initial: Settings' sections as rows, the phone lock and another server.
    Your account (its section changes the password), Computers, Vault, Notifications and Devices; the
    theme, templates and this server; in the phone apps their lock and another server; signing out.
    A row opens its section on its own, with a way back to you; in the Windows app it begins under the
    row of the window's buttons. A wide window keeps Settings' dialog.
160. [ ] The phone apps in React Native with Expo (the developer: "yes, B! implement it!", 11 Dec): one app
    for iPhone and Android in `apps/mobile`, after the canvas's Phone page, instead of a web view of the
    web app (slow to start, moving and typing unlike a phone's). Grok Bot's iPhone app is built so (its
    package, 11 Dec); OpenBot-NC's too; OpenUU writes two apps. The ideas taken: the system draws the
    chrome (screens that slide and swipe back, sheets, menus, the keyboard's room); the app starts from
    what the phone saved; the chat list is a fast list that follows its end; the client's code is one,
    shared with the web app; ios/ and android/ are made from the app's settings, never kept; a live
    view's video plays in a web view of the server's viewer page. The web-view shells go at the end.
160a. [x] One client for the web app and the phone app: the store, the sync, the sends, the device's copy,
    the transcript and the server calls move to `src/client`. What differs by platform (where the server
    is, the session, the copy's storage, small settings, whether the app is looked at, the network coming
    back, how a saved picture is shown) is given by each app at its start (`platform.ts`). The web app
    keeps IndexedDB and works as before. A test runs the client outside a browser as the phone app will:
    the session in the headers of each request and of the live connection, the copy in memory.
160b. [x] `apps/mobile`: Expo 58 with expo-router, its own packages and lock file as the desktop app has;
    its ios/ and android/ made by prebuild, never kept. Signing in (the canvas's "Signing in on a phone"):
    a server's address, then name and password, or a new account where the server allows it; the
    session in the keychain, sent as the cookie of each request and of the live connection; Your servers
    for those signed in before. The server gives an app without a page (no Origin) its session in the
    answer too; a page never sees it. The copy in SQLite, one per server; offline, the app opens from
    it and comes back live by itself. Its type-check, Bun tests and UI tests in the iPhone Simulator
    (`apps/mobile/ui-tests`: a seeded server the tests can stop and start) run as its CI jobs do; CI
    also builds the iOS app and an Android APK. Installing it on an iPhone comes with 160d.
160c. [x] Your bots on the phone: shown at once from the copy, then the server's; sections, pinned, unread,
    search at the bottom; holding a bot opens the system's menu. As the Phone board: needs you (what each
    asks), pinned, your sections, the other bots, the hidden ones folded; each row its picture, name and
    time, its line or what it does now, what waits and what is unread, read whole by VoiceOver. The
    system's search field (at the bottom on iOS 26+); holding a bot or a section opens the system's menu
    with the web app's items; Rename and New section ask on a small sheet. Pictures as SVG text, tool
    words and a row's helpers are shared with the web app (src/client). You and + come with their
    screens (160f, 160e).
160d. [x] A chat on the phone: messages from the copy, earlier ones on scrolling up, streaming, markdown,
    the steps folded; the composer rides on the keyboard; sends carry ids and are retried, and only a
    "no" asks anything of you; back (the system's badge says how many other chats wait unread), the bot
    and ⋯ (the model and its effort) at the top, what scrolls under it blurred. The markdown parser, the
    transcript's words, your messages on their way, the models' words and patchBot are shared with the
    web app; folded steps now count failed ones again (pi's isError). Installed on an iPhone by
    apps/mobile/scripts/iphone.ts, beside today's app to compare.
160d2. [x] In a chat on the phone (the canvas's "Cards in a phone chat"): the cards that wait for you
    under their steps, with the web app's words (approvalWords, now shared): an approval (Deny, Always
    allow, Allow, the other ways in the system's menu), a secret for the vault, a step handed over (Take
    over waits for 160g). Pictures and files by their links, fetched as they come into view and kept;
    + opens the system's menu (Photos, Camera, Files) with the web app's rules, now shared. What goes
    wrong shows as the web app's toast.
160e. [x] A bot's page on a sheet, from the bot at the top of a chat (the canvas's "A bot's page on a
    phone"): ⋯ (pin, mark unread, hide, copy its ID, save as template, clear, delete), Edit (name,
    picture, role and instructions, saved together), its memory, its other conversations (read along),
    its model and its permissions. Your messages' labels ("Sent while it was working", another bot's
    request) come from one shared function, so the phone shows them as the web app does.
160e2. [x] On a bot's page: its routines (switches; hold for Run now, Copy its URL, Delete; a new routine),
    its channels (who may write, one-time codes, off and on, remove; adding one) and its computer (its parts
    in the web app's words, Change, Add a computer, its working folder). The words, channel steps and pairing
    commands come from src/client, so both apps say them.
160e3. [x] A new bot, from + on your bots: a sheet with a picture picked at random, the name, a blank bot
    (its role) or one of the templates, and its model; Create opens its chat. Which computer it works on,
    the template's note and what is sent come from src/client/new-bot.ts, as in the web app.
160f. [x] You on the phone (the canvas's "You on a phone"), from your initial on your bots: your account
    (change password), the theme, devices, this server, the lock, another server and signing out.
160f2. [x] Your computers in You: the list, a computer's details (its parts on or off, rename, remove), adding
    one; a computer's Fix and Add on a bot's page open it there. A command to run on it shows with Copy.
160f3. [x] The vault in You: its logins, secrets and notes, adding and editing one (which bots may use it, and
    whether each use asks you), its placeholder to copy, its use log, deleting it.
160f4. [x] Templates in You: yours and the gallery's, a new bot from one, and sharing one (making and importing
    one stay in the web app; Save as template on a bot's page makes one).
160g. [x] Pictures and files full screen: a message's pictures to swipe through and zoom, a file's text, and
    the system's share sheet for either (save, Files, another app).
160g2. [x] A live view (Watch) and taking control (the canvas's "Watching on a phone"): the web app's own live view
    alone (?window=watch) in a web view, signed in by a page ticket that only the app can use (once, for a minute,
    in a header; the page's cookie is HttpOnly and goes with the view), opening nothing but this server. Watch,
    Open, a tab or the agents on a bot's computer, ⋯ in a chat while it works, and Take over open it. A second
    reader went through it; its findings are fixed (Android's web view still to check when that app is tested).
160h. [x] Push (the canvas's "You on a phone", Notifications): after signing in to a server that can notify the
    phone app, the system asks once and the phone's token goes to the server; Notifications in You (this phone
    on or off, what it is told, a test, or why it cannot be on); a tap opens the chat, and an approval's Allow
    and Deny open the app there and answer. A copy built without push says so (iphone.ts --no-push for a free
    team; the simulator's, so no test reaches Apple). The words are shared with the web app.
160h2. [x] Sharing into a bot (the canvas's "Sharing, dictation and shortcuts on a phone"): OpenBot in the system's
    share sheet (text, a link, pictures) opens the web app's Send to a bot on a sheet; Send opens that chat.
160h3. [x] Dictation in the composer: Dictate beside Send, with the phone's own speech recognition; the core shared
    with the web app's (src/client/dictation.ts).
160h4. [x] Shortcuts: a bot's shortcut on the Home Screen (the first four of your list), and Ask a bot in Shortcuts
    and Siri, as the old phone apps had them (an App Intent compiled into the app, app-intents/).
160i. [x] The web-view shells go: apps/ios and apps/android, their CI jobs and notes; the README, AGENTS.md
    and LESSONS.md say how the phone app is built. The release workflow builds the phone app instead: an APK
    (signed with the maintainers' key, Firebase from its secrets) and TestFlight (or a simulator build).
161. [x] A list in a phone chat's bubble keeps its width. Found on the developer's iPhone (13 Dec): a reply with a
    list under short lines drew the list in a narrow column that ran out of its bubble and under the composer. A
    list item's text had `flex: 1`: no width of its own in a bubble that shrinks to fit, so the bubble took the
    width of its other lines and the list's height was measured at the full width. Its own width now
    (`flexShrink: 1`). The mock model's `/say` takes `\n` for a new line, so a test can ask for such a reply.
161a. [x] No bar at the top of the phone app's screens. Found on the developer's iPhone (13 Dec): a grey band lay
    behind the buttons at the top of your bots and of a chat. The boards have none: the controls float, and a
    chat's messages fade beneath them. The shared header options set a blur material (`headerBlurEffect`), which
    iOS 26 draws as that band over its own edge effect: gone. A chat draws the board's fade (the ground behind the
    clock, thinning to nothing under the buttons). The UI tests check the top's colour, and say no to "Save
    Password?" until its sheet has gone (a tap while it slid in was lost, and the sheet stayed over your bots).
162. [x] A chat on the phone as its board draws it (the developer's "check your mobile implementation is consistent
    with design artifacts", 13 Dec: all 69 screens of the canvas's Phone page compared with the app's pictures).
    Back is one pill with the unread count in it; the bot is its picture over its name in a pill; Watch floats
    over the composer while the bot works (and stays first in ⋯), and the chat's end rests over it; messages fade
    under the composer, which is 56 high and 30 from the bottom. A short chat keeps its place when the keyboard
    opens: the keyboard's scroll view counts from 0, the list rested at the system's inset under the top bar and
    jumped up under the top, leaving a gap. Its own room at the top now.
162a. [x] Your bots, signing in and an approval as their boards draw them (the same check): You is a circle of 44
    and the first section starts 64 under the clock's area; the server's name over Sign in is in a pill like a
    bot's, and the fields start 4 lower; an approval's three buttons are equal and Allow holds its small ⌄.
163. [x] More of the phone app as its boards draw it (the same check). A conversation begins under the top bar,
    not over the bot's name (its list has its own room at the top, as a chat's); a bot's page begins with its
    picture between the two buttons. Copy and Revoke on a shared template are words, Revoke in red, the link on
    two lines; the bots that may use a vault item have a bare tick, not a ring each. Save, Create, Add and Send
    are semibold; Send to a bot says Cancel in words, its message 120 high and its bots' rows 56. Unlock is as
    wide as its word and the lock is outlined; "Any other agent that speaks ACP" is a note; a bot's bubble and
    the circle behind your initial have the boards' own grey (#1d1d1d, #f1f1f1), which the theme lacked.
164. [x] The live view's top row as its boards draw it (the same check; the phone app shows the web app's view).
    Desktop, Browser and Agents were 40 high everywhere: a button's own `min-height: 40px`, never taken off
    them. They are small pills now, 26 high as the web board's strip has them and 29 at a phone's width (14,
    regular); there, Close stands in a circle of grey 31 with a white icon, and the row is 44 with nothing over
    it. The page test that measures the view against its board measures these too.
165. [x] The picture viewer, your server, the steps line and Change as their boards draw them (the same check). A
    picture opened: × and Share right under the clock's area (they were 10 lower), the caption 4 under their
    top, the picture's corners 6. Your server: the mark 64 under the clock's area and 48 over the form; Connect
    is ready with the field empty (it then says "That is not a server address."); Your servers 116 under Connect.
    The steps line has the board's small arrow, and a card that waits is 14 under it; a bot's bubble is 330 wide
    at most, yours 300. Change on a bot's computer is semibold: SwiftUI's menus were given React Native's name
    for the face and drew the system's regular one. In the light theme the chat's cards (an approval, a file, a
    routine) are white with an edge, as the light boards have them.
166. [x] The last small measurements of the same check, and the boards themselves. The vault's kind chip is 20
    high; the picture picker's shapes are 48 with its colours 42 from row to row; a field of several lines
    begins 14 under its top with lines of 23; a new bot's picture sits right under the top bar, its name 10
    under it. On the canvas (version 191) five phone boards agree with the Phone board and the shared words:
    "26s", an approval's words as the web app's card, Watching's and Sharing's chat with the bot's picture over
    its name, Watch over the composer, "Your turn", the composer's size, sent pictures 220 wide.
167. [x] The bottom of a phone chat after its second reader (13 Dec: the Watch pill and the fade of 162, read
    while the build went to the developer's iPhone at their "install directly"). Three faults, all about a
    card's buttons. When a working bot stopped to ask, Watch went and the card's Always allow came to rest
    where it had floated. Presses on the ground under and beside the composer passed to rows no one could see.
    The chat's last row rested in the fade, its buttons dimmed. Now the last row rests clear of the fade (64
    over the composer), which is clear of where Watch floats; from 24 over the composer down nothing takes a
    press but Watch and the composer; a second press on Watch within a second opens no second live view.

168. [x] What the owner allows for a task stays with that task (a review of browser and computer use, 14 Dec). One
    run takes each thread's queued input in turn: "Allow for this task" in the chat also let a channel's work that
    came meanwhile run its shell commands unasked, with the desktop the chat had opened. A task is one thread's
    work now: its grants, its vault grants and its open desktop end where the run takes up the next thread. "Always
    on this site" is refused for a card that names no site (the server made it a grant for the task); only a
    browser card with its site offers it.

169. [x] What a card names in the bot's browser (the same review). Playwright writes a line whose text holds ": "
    in YAML's quotes (`- 'button "Pay: now" [ref=e2]'`, measured on Chrome 158): such a control had no name on
    its card and no element to hold the action to, and left a read of only the controls. Lines are read without
    those quotes now. A card's element is the ref's on the bot's tab, though another tab asks something (the
    other's question took its place, and the action went unchecked). An address the owner's tab cannot open no
    longer leaves the page marked as being left, which answered its next "leave this page?" behind anyone's back.

170. [x] What a person in control holds is let go (the same review). A press with a second button let the
    browser view forget the first: when control ended, only the last button came up and the first stayed down
    in the bot's browser. Keys held with one press and let go before another (Shift, then the other button)
    stayed down, on the bot's browser and on a real desktop. Each button is held on its own now, and a press
    lets go of the keys it is without. The plus key is "+" ("Meta+Shift++" lost it), and on a Mac a character
    typed with Shift is its key with Shift in a shortcut (Cmd+Shift+? opened nothing).

171. [x] A desktop card says what each step is about (the same review). A step of several, aimed at a control by
    its role and name, read "Click in a window" on its card; it says "Press “Delete” in Finder" now, as the
    Desktop board's table has it, and a control with no name is called by its kind. What an app writes in a
    label loses its quote marks (one could make a card read as two buttons), and a vault value is "your “bank”",
    as on a browser card. A bot that opens an app without naming one is asked for a name, with the apps there
    are (it was told that no app named "undefined" was installed).

172. [x] A notification's Allow is its card's own (the same review; canvas version 193, the States board). A
    desktop approval is asked once per task, and its card says Allow for this task; from a notification, Allow
    covered only the first step, and every later click came as a notification of its own. On a desktop
    approval the notification now says Allow for this task and allows the task: the web app's, and the iPhone
    app's through a category of its own (APPROVAL_TASK). Any other approval's Allow is still once.

173. [x] A card names the element as the page has it now (the same review). A card named a ref's element as the
    bot's last read of the page had it; an element renamed in place since (a list that reuses its rows) kept its
    old name on the card, and an allowed press landed on what it had become. The computer reads the page whole
    before a card and before an allowed action (Playwright gives a renamed element a new ref, so the old one
    then finds nothing): an element that changed or went is not asked about, and its action stops at once,
    saying why; one renamed after the yes is refused.

174. [x] No blank under a phone chat's steps (the developer's iPhone, 14 Dec: 29 steps, then a third of a screen
    of nothing before the answer). Each step kept a place for a card that might wait, 12 points even with none:
    a run's steps pushed its answer down by 12 points each. Only a step whose card waits takes room now, as in the
    web app; the steps' line reads as its words, without "Forward" (its arrow) before them.

175. [x] A bot sends you a picture or a file (the developer's iPhone, 14 Dec: Expenses, asked for a screenshot,
    spent four minutes and named a path; the canvas's "A bot sends you a picture or a file", version 194).
175a. [x] The tool and where its files are kept. `send_files` sends up to ten files from the bot's working folder
    (also through links; at most 20 MB each): the computer checks them all, then uploads each by its own request
    (`POST /api/computer/files`), which only a running call of send_files on that computer takes. The result names
    them by id, and the server keeps only its own call's, as it stored them (`bot_files`, migration 31), in the
    thread they were sent in; ones no result named go after ten minutes. Their owner fetches them: a picture or plain
    text shows, anything else is saved, never run. Clearing the chat takes them. The server takes a body of 21 MB
    for this; JSON and a computer's pictures keep their 4 MB.
175b. [x] The web app shows them under the answer's words, as the board draws them: a picture 300 wide (150
    beside another), which opens in the picture view ("Sender sent this"); then a file's card, which opens text
    as text and saves anything else. Without words after them they follow the steps. The step says "Sent you
    rates.png", or "Sent you 3 files".
175c. [x] The phone app does the same: under the words, a picture 220 wide, which opens full screen ("Courier sent
    this"), then the file's card, which opens text as text; a file that is not text opens with Share, to save it or
    open it in another app (canvas version 196). The UI tests open a chat by scrolling its row clear of the floating
    Search first: the tests' bots now fill more than a screen, and Keeper's row lay under it.

176. [x] A phone notification's Allow and Deny again (the phone's UI tests, 14 Dec, after 172). The two sets of
    approval buttons were registered at once; expo-notifications reads the system's categories and writes them back
    with its own, so the last kept only itself, and an approval's notification had no buttons when held. They are
    registered one after the other.

177. [x] A card names only the element a ref is (the second reader of 168-176, 14 Dec). Playwright writes a line's
    own ref between its name and the colon; the computer, the bot's reading and the labels the server keeps took
    the first ref anywhere after the name, so a page that wrote "[ref=e3]" into its text (a heading in an email)
    renamed e3 on the card, and Allow pressed the real e3. Only a line's own ref names it now (`snapshotLine`),
    and one read twice names nothing; so does a ref inside a name, or after a name cut short at a read's limit,
    and a part of the page read by its ref is that element's. An element the computer could not name, for any
    reason, is not asked about either: the action fails, saying why, instead of showing the bot's older reading.

178. [x] Held keys come up by themselves (the same reader). A Mac's helper posts a modifier's own key only when it
    is alone; since 170, keys added to a press went down alone but came up in a chord, so Shift and Cmd stayed
    held after a person's control ended. Each held key now goes down and comes up by itself, is noted as held
    before it goes down, and stays while any button it was pressed with is still down, on a desktop as in a bot's
    browser. A key this keyboard lacks spoils one press, not every press after it; keys whose release failed on
    the way are let go when control ends.

179. [x] Files a bot sends, three gaps (the same reader). A file swapped after its check (a link, another file, a
    pipe) is not sent: the computer reads the file it checked, opened without following links, the same device,
    inode, size and times (ext4 gives a freed inode to the next file), at most 20 MB. A running call's uploads are
    never swept, though it may run longer than ten minutes. Only `POST /api/computer/files` takes more than 4 MB:
    every other request is refused above it before it is read, and one without a length said once (in chunks,
    or said twice) is refused too.

180. [x] A message that stops on its way still arrives (the developer, 15 Dec: a message with two screenshots stayed
    "Sending..."). Over the tailnet from their Mac, 3 MB took 217 s with long stops (the internet: 4.7 s); the
    server closed a request after 10 s without a byte, Bun's own limit, and the app sent the whole message again,
    41 times in a day, never arriving. The server waits 120 s, as its sockets do.

181. [x] A picture goes as a JPEG, as the phone app sends it (the same message). The web composer kept a PNG a
    PNG: a screenshot at up to twice the size, on that link. Every picture is a JPEG (0.86) now, in every browser
    (Safari's canvas makes no WebP); in Chrome 158 an email screenshot went from 319 to 142 KB, the words as sharp.

182. [x] The phone app, lighter (the developer's comparison with Grok Bot's phone app, 16 Dec: four pictures and
    what they show). Measured on them: OpenBot drew a section, a bot's line and the time in one grey (#626262),
    and its names smaller and bolder (16 semibold against 17 between regular and medium); Grok Bot's two greys
    are the phone's own second and third label colours. A list has three levels now: a name at 17 medium, its
    line and the sections at 15 in `soft`, the time in `faint`. A chat's top is one pill in the row of the
    buttons (picture 28, name 17 medium) where the picture stood over the name, 70 high, on the first message.
    The composer floats: 28 from the sides, 50 high, + and Dictate in grey circles of 36 (a touch still takes
    44), its placeholder faint. A message is at 16, as what you type. The board "The phone app, lighter" has
    the numbers, before and after, and three ways to draw the bot pictures: those are not built, to choose.

183. [x] Each bot its own look (the developer's choice of 16 Dec: way C of the board "The phone app, lighter").
    Every soft bot had the same eyes in the same place, and a list of bots read as a set of icons. A bot's eyes
    now rest off the middle and lean, one of six looks taken from its id, up or sideways and never down, with
    larger eyes; a bot being made looks ahead until it exists. A shape lets its eyes grow and move only as far
    as it has room for (the star keeps its old eyes and moves half the way): the script that draws the shapes
    measures it, at rest, in a glance and in every mood and face, and a test holds every shape to it. One
    drawing for the web app, the desktop app and the phone; in the web app a mood or a face starts from the
    face's own place, as before. Pictures of 20 points and below, the menu bar's icon, the antenna character
    and the OpenBot mark stay as they were. Board "Each bot its own look".

184. [x] Bots' eyes, a choice (the developer, 16 Dec: "an option to switch B & C, default to B"). Every bot
    looking up (the first look, for all) or each bot its own look: kept on each device like the theme, and a
    device that never chose shows Looking up. In the web app and the desktop app it is in Settings, General,
    Appearance, under Theme; on a phone in You, on a screen of its own like Theme's. The pictures change at
    once. Board "Bots' eyes"; the boards draw every bot looking up, as a device shows them first.

185. [x] A name's pill is the system's glass (the developer, 16 Dec: Grok Bot's three controls at a chat's top
    are all the system's; ours were two of the system's and a flat pill drawn between them). The bar has no
    place for a toolbar item in its middle, so the pill is the system's glass as a view (expo-glass-effect,
    which the router had already brought into the app), answering a touch as the buttons do; the server's
    name over the sign-in too. Where a phone has no such glass (Android, iOS before 26) it stays a flat pill
    with a hairline.

## Not planned yet

WhatsApp, Discord and Matrix channels; native push without a relay; voice.
