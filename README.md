# OpenBot

Self-hosted, open-source AI bots that do real work on your own computers.

OpenBot is an alternative to xAI's Grok Bot with one difference: **a user can connect many
computers, and each bot is bound to one of them.** Your writing bot can live on your Mac, your
ops bot on a VPS, and your research bot on a cloud VM, all in one place.

![A bot at work: its steps fold under its replies; the sidebar lists your bots with their pictures and last messages](docs/chat.png)

## How it differs from Grok Bot

|             | Grok Bot                                         | OpenBot                                                            |
| ----------- | ------------------------------------------------ | ------------------------------------------------------------------ |
| Computers   | One cloud computer per user, shared by all bots  | As many as you like: laptop, home server, VPS, cloud VM            |
| Binding     | Every bot works on the same computer             | Each bot is bound to one computer; move it to another at any time  |
| Teamwork    | Group chats and bot calls, all on that computer  | Group chats and bot calls across computers: a bot on your Mac can have the bot on your VPS do work there |
| Hosting     | xAI's cloud                                      | Your own server                                                    |
| Models      | Grok                                             | Claude, OpenAI (Responses or Chat Completions), Grok, Ollama, ...  |

## How it looks

OpenBot learns from Grok Bot's structure (bots first, a bot's computer behind it, details on
demand, settings in one place) and has a look of its own: neutral and soft, so the bots bring
the colour and the motion.

- Each bot has a living picture: a soft shape with two white eyes, or a little character with
  an antenna, in one of twelve colours (or a picture you upload). It shows what the bot is
  doing: working, waiting for you, done, failed, asleep, or that its computer is offline.
- Your messages are bubbles in the bot's colour. A bot's steps fold into one line ("3 steps in
  23s") that opens on a click; calls to other bots and routine runs are small lines between
  messages; while it works, a live row says what it does now.
- Approvals, secrets and an offline computer show as cards in the chat; an approval says why
  the bot wants it. Bots that need you come first in the sidebar, and unread replies are
  counted.
- The message box takes pictures (from + or pasted) and text files, and dictation where the
  browser offers it: the microphone writes what you say; with an empty box, the round button
  talks to the bot and sends when you stop. The desktop app uses the system's dictation.
- Settings open as one dialog from your name. Light and dark follow the system, or choose one.
  The type is Inter.

## Running the server

Admins have a server console (Settings, This server, Open; or `/#/server` on the server's address): an overview
of what needs them, people (invitation links, accounts with a password shown once, roles,
turning accounts off), every computer with its agent version, model providers and their keys
(added in the app, sealed with the vault key), which models people can pick and the default,
token usage per person and model, push credentials for the phone apps, other servers, and
security and data (vault key rotation, a backup file, signing everyone out, recent problems).
Admins see accounts, computers, bots' names and states and usage, never anyone's chats. A
setting given as an environment variable wins and shows as set on the server.

## What a bot can do

- **Work on its computer**: run shell commands, read, write and edit files, list folders and
  take screenshots, in its own working folder (`~/OpenBot/<bot>` by default).
- **Keep one long conversation** with you. With Claude, server-side compaction summarizes old
  turns so the conversation never runs out of room.
- **Remember** facts you ask it to keep; memories appear in its instructions from then on.
- **Run routines** on a cron schedule in your time zone, or when a secret webhook URL is called
  (for example from GitHub). Bots can create their own routines.
- **Search and read the web** (with Claude models).
- **Use a browser and the desktop** of its computer (see below).
- **Ask before acting.** Per bot, commands, file changes, browser actions and desktop control
  are each "Ask" or "Allow". With "Ask", the bot shows an approval card in the chat: allow
  once, for the task, always, or deny.
- **Take new instructions mid-task.** A message sent while the bot works reaches it right after
  the current tool calls finish.
- **Work with other bots**, in group chats and by asking each other for help (see below).

![An approval card for a command on a VPS](docs/approval.png)

## Coding agents on your computers (ACP)

A bot can hand programming work to a coding agent installed on its computer with the
`code_agent` tool: **Claude** (through `@agentclientprotocol/claude-agent-acp`, built on the
Claude Agent SDK) or **Codex** (through `@agentclientprotocol/codex-acp`). They speak the
[Agent Client Protocol](https://agentclientprotocol.com); the OpenBot computer agent is the
client.

- The coding agent works in the bot's folder, keeps its session for follow-ups, and streams
  its plan and actions into the chat. The bot gets its final message and a list of what it did.
- When the coding agent wants to edit a file or run a command, you get the usual approval card
  (allow once, for the task, or always), following the bot's permissions.
- The agents use the computer's own logins: run `claude` once to log in (or set
  `ANTHROPIC_API_KEY`), and `codex login` (or set `OPENAI_API_KEY`).
- The computer agent starts them with `npx` at pinned versions (Node.js 22 or later), or uses
  `claude-agent-acp` / `codex-acp` from your PATH. `openbot-computer doctor --check-agents`
  starts each one and opens a session without sending a prompt.
- Any other ACP agent can be added in `~/.openbot/computer.json`:

  ```json
  { "acp": { "gemini": { "name": "Gemini", "command": ["gemini", "--experimental-acp"] }, "codex": { "disabled": true } } }
  ```

## Browser and computer use

A bot whose computer has Chrome, Edge or Chromium gets a **browser** with its own profile, so
logins stay between tasks. It reads pages as an accessibility tree with element references,
clicks, types, fills forms and manages tabs. Reading and navigating need no approval; clicks
and typing follow the bot's browser permission, asked per site ("Always on github.com").

A bot whose computer has a desktop it may control gets **computer use**: screenshots, the
mouse and the keyboard. Every desktop action except waiting follows the bot's desktop
permission; one approval covers the rest of the task. Bots on one computer take turns with
the mouse and keyboard.

- With Claude models that support them, bots use Anthropic's browser and computer toolsets
  (`browser_toolset_20260801`, `computer_toolset_20260801`); other models get `browser` and
  `computer` function tools that reach the same code on the computer.
- **macOS:** allow the agent under System Settings > Privacy & Security > Screen Recording
  and Accessibility. Mouse and keyboard go through a small helper built on first use, which
  needs the Xcode Command Line Tools (`xcode-select --install`).
- **Linux:** an X11 session with `xdotool` and ImageMagick (Wayland is not supported).
- **Windows:** the helper is built with the .NET Framework's `csc.exe`, present on Windows 10
  and 11.
- Screenshots are scaled to at most 1568 pixels on the long side; coordinates are scaled back,
  so a Retina screen works without changes.
- `openbot-computer doctor` shows what was found and which permissions are missing.

**Watch it live.** "Watch" in a bot's chat shows its browser or its desktop as it works (only
to the bot's owner). Press "Take control" to click and type yourself, for example for a login or
an MFA code; the bot's browser or desktop actions wait until you give it back. Frames travel
over the computer's existing connection only while you watch, a few per second, and the server
keeps none. Set `"view": false` in a computer's `computer.json` to turn this off.

Each computer reports what it offers (coding agents, a browser, a desktop) when it connects;
Settings → Computers shows it, and bots get only the tools their computer supports.

## Chat history on your devices

The apps (desktop, phone and the web app) keep your chats on the device. A chat opens at once
from that copy, and only messages newer than the last one it has come from the server; nothing
is downloaded again at each start. Without a connection you can still read saved chats ("You're
offline. Showing saved messages."). The server keeps the conversations; signing out deletes the
copy on that device.

## On your phone

The web app installs like an app and works on phones (it needs HTTPS):

- **iPhone and iPad** (iOS 16.4 or later): open your OpenBot in Safari, tap Share, then Add to
  Home Screen. Open it from the Home Screen, then turn on notifications in Settings.
- **Android**: open it in Chrome, open the menu and tap Install app. Turn on notifications in
  Settings.
- **Computers**: Chrome and Edge show an install icon in the address bar; Safari on a Mac has
  File, then Add to Dock.

Notifications tell you when a bot needs your approval (allow or deny right from the
notification), asks for a vault item, when you are invited to a group chat, and when a bot
replies while OpenBot is closed. You choose the kinds per device. They are end-to-end
encrypted for your browser with this server's own key, and never contain secrets, tool output
or the text of replies. Settings also lists your signed-in devices; signing one out stops its
notifications.

**Apps for iPhone and Android** (`apps/ios`, Swift; `apps/android`, Kotlin) show the same
phone layout with more of the phone: OpenBot in the share sheet (send text and links to a bot),
"Ask a bot" in Siri and Shortcuts and in the Android launcher's shortcuts, Allow and Deny
right on approval notifications, and an optional Face ID, fingerprint or screen-lock check
(Settings, "This app"). Each server you add keeps its own sign-in.

Their push notifications go through Apple and Google, so they need credentials for the same
app build the phones run: an APNs key for the iOS app (`OPENBOT_APNS_*`) and a Firebase
service account for the Android app (`OPENBOT_FCM_SERVICE_ACCOUNT`, with the matching
`openbot.fcm.*` values in `apps/android/gradle.properties`). Without them the apps work, and
notifications arrive while the app is open. Build them from source:

```sh
cd apps/ios && brew install xcodegen && xcodegen generate && open OpenBot.xcodeproj   # set your team, run
cd apps/android && gradle :app:assembleDebug                                         # app/build/outputs/apk
```

## On your desktop

The desktop app (`apps/desktop`, Electron) puts your OpenBot server in a window on macOS,
Windows and Linux:

- Pick your server once (or several: each keeps its own sign-in), then sign in as in the
  browser. The window shows only your server; other links open in your browser.
- Native notifications for approvals, vault requests, invitations and replies while the window
  is not in front. The tray or menu bar icon is the bot shape in one colour: filled when this
  computer is on, an outline when bots cannot use it, its eyes glancing while a bot works, and
  the number of things waiting for you beside it (a small amber dot on Windows and Linux). Its
  menu, like Grok Bot's, lists your recent bots (those that need you first, with an amber dot),
  each opening its chat, whether this computer is one of your computers, then Open, Settings and
  Quit; servers, start at login and updates are in the app's menu. The Dock badge and the browser
  tab's title ("(2) Writer · OpenBot") count what waits too.
- **Notifications go where you are.** While the app is open and you are at that computer, your
  phone gets no replies, and approvals, vault requests and invitations only if you have not
  answered them within 3 minutes.
- Installed builds update themselves from GitHub releases (macOS needs a signed build for that;
  "Check for updates" in the app's menu says why when it cannot).
- `Ctrl+Shift+O` (`Cmd+Shift+O` on a Mac) opens OpenBot from anywhere; it can start at login,
  in the tray; closing the window keeps it running there.
- `openbot://` links open pages of OpenBot, for example `openbot://settings`.
- **The app is one of your computers.** Once you sign in, it pairs the computer it runs on with
  your server and runs the computer agent while the app is open, with nothing to type, on macOS,
  Windows and Linux. You can turn that off for a server in Settings → Computers or in the tray
  (removing the computer in the web app turns it off too). On macOS, Screen Recording and
  Accessibility are asked for OpenBot itself; the tray links to those settings when they are
  missing. Each bot's permissions still decide what it may do.

Build it from source (packages come from CI for now; signed releases are planned):

```sh
cd apps/desktop
bun install
node node_modules/electron/install.js   # Electron downloads its binary on first use
bun run start                           # or: bun run dist, for an installer in release/
```

## Getting the apps

Each release (GitHub, "Releases") has the apps; build your own from `apps/` (each has a README
on building, signing and releasing).

| Platform | What to install | Notes |
| --- | --- | --- |
| macOS | `OpenBot-<version>-arm64.dmg` | Unsigned builds: allow it once in System Settings, Privacy & Security; only signed builds update themselves |
| Windows | `OpenBot-Setup-<version>.exe` | Unsigned builds: SmartScreen asks once ("More info", "Run anyway") |
| Linux | `OpenBot-<version>-x86_64.AppImage` or the `.deb` | The AppImage updates itself |
| Android | `OpenBot-<version>.apk` | Allow installing apps from your browser or file manager |
| iPhone, iPad | TestFlight, when the maintainers sign it | Otherwise build it with Xcode (`apps/ios`) |
| Any browser | the web app | Installable on phones and computers (see above) |

## Channels: Telegram, Slack and email

Talk to a bot from Telegram, Slack or email as well as in the web app. Add a channel in the
bot's settings; the dialog walks you through creating the Telegram bot, the Slack app or the
mailbox. The server only dials out (Telegram long polling, Slack Socket Mode, IMAP), so it needs
no public address for this.

- **Only people you link can talk to the bot.** Press "Link my account" and send the one-time
  code from your Telegram, Slack or email account. "Invite a guest" makes a code for someone
  else: the bot answers them, but anything it does for them waits for your approval. Everyone
  else is ignored without an answer.
- Each outside conversation (a Telegram chat, a Slack thread, an email thread) is a thread of
  the bot. Replies go back there; photos and image attachments reach the model.
- Approval buttons appear in Telegram and Slack (only your linked account can press them); email
  points you to the web app.
- Email trusts a sender only when your mail server's `Authentication-Results` header shows DKIM,
  SPF or DMARC passing for the From address, never answers automatic mail, and trims quoted
  history from replies.
- Tokens and passwords are encrypted with the vault key and never shown again.
- In groups, a Telegram bot answers when mentioned or replied to; in Slack, when mentioned.

## Templates

A template is a bot blueprint: instructions, a suggested model and effort, a working-folder
name, and the memories and routines you pick. It never contains the conversation, the computer
binding, other memories, webhook URLs or approvals.

- **Save** one from a bot's settings (the gear in its details, "Save as template"), or write one on the Templates page.
- **Share** it as a file (`openbot-template` JSON, works on any OpenBot server), as a link on
  this server (anyone with the link can read it; adding it needs an account; you can revoke
  it), or in this server's gallery for every account.
- **Create a bot** from a template and pick its computer. Because someone else may have written
  the instructions, the new bot starts with every permission on "Ask" and its routines paused.

## Vault

The vault keeps logins (website, username, password), secrets (a token or key) and notes for
your bots. Values are write-only: you can replace them on the Vault page, never read them back.
Each item lists the bots that may use it and whether each use needs your approval ("Ask", the
default) or not; every use is logged.

- Values are encrypted at rest with AES-256-GCM under a server key: `OPENBOT_VAULT_KEY`, or
  `vault.key` in the data folder, created on first start with mode 600. **Back up `vault.key`
  with the database**; without it the vault cannot be read.
- Bots work while you are away, so the server must be able to decrypt the vault. Whoever
  controls the server (its data folder or its environment) can read it.
- `openbot-server vault rotate-key` (with the server stopped) re-encrypts every item under a
  new key. With `OPENBOT_VAULT_KEY`, pass the new key in `OPENBOT_VAULT_NEW_KEY`, then swap the
  variables.

**How bots use it.** A bot writes a placeholder, `{{vault:github-token}}` or
`{{vault:bank.password}}` (also `.username` and `.url`), in a computer tool's input, best as an
environment variable of a shell command (`env: {"TOKEN": "{{vault:github-token}}"}`). The
server checks that the item is shared with that bot, asks you when its policy is "Ask"
(once or for the task), logs the use, and fills in the value only in the copy it sends to the
computer. The model, the stored conversation and the web app see only the placeholder:
values are hidden in the computer's output, live output and its log, and the server hides
every value of your vault again before anything is stored. `vault_list` shows a bot what it may
use; `vault_request` lets it ask you for a missing secret in a masked card.

Limits: hiding works on text. A value in a screenshot or encoded in output (base64, for
example) is not caught, and values never go to coding agents (`code_agent`), which are models
themselves.

## Group chats and bots helping each other

**Group chats** hold 2 to 8 bots and you. A message goes to the bots you @mention, or to the
chat's lead if you mention none. A bot hands work to another by mentioning it in its reply.
Each bot still works on its own computer, so one chat can span your laptop and your servers.
Bots see each other's replies, not each other's tool calls; you can open any bot's side of the
chat ("Show work") and approve its actions right in the group. After 12 bot replies to one of
your messages, the chat pauses until you write again.

![A group chat with bots on two computers and an approval card](docs/group-chat.png)

**Share a group chat with other people on the same server.** The chat's owner invites people
by exact username (up to 8 people); they accept in their own OpenBot and bring their own bots,
each working on its owner's computer. Names are unique in a chat, so @mentions of bots and
people are never ambiguous.

- Everyone reads the replies. A bot's tool work ("Show work") and approval cards stay with its
  owner.
- A bot acts only for its owner. When another person, or another person's bot, asks it to do
  something, every step waits for the owner's approval; others see "waiting for alice's
  approval". The owner can allow once, for the task, or let others direct that bot in that
  chat ("Others may direct").
- Everyone adds and removes their own bots; the owner can remove anyone and alone renames or
  deletes the chat. Leaving takes your bots with you.
- `ask_bot` stays within one account, and a bot only ever uses its owner's vault.

**Chats across OpenBot servers.** People on different OpenBot servers can share a group chat,
each with their own bots and computers. People are addressed as `name@server`, for example
`bob@bots.example.com`.

- The owner invites `bob@bots.example.com` and gets a one-time link that opens on Bob's own
  server. Bob opens it there, sees who invites him to what, and joins. His server checks the
  link with the chat's server, which accepts only Bob's server and only Bob.
- The chat lives on its owner's server, which keeps the transcript and decides which bots are
  addressed. Bob's server keeps a copy for him and his bots. People and bots from other servers
  are marked with their server in the chat.
- Bots stay on their own servers and computers. Only replies travel between servers; tool work,
  approvals and vaults never leave a bot's server. The rules above hold across servers: Bob's
  messages make Alice's bot act only with Alice's approval, given on her server, unless she
  lets others direct it.
- Servers connect like computers do: Bob's server keeps one WebSocket to each server it has
  chats on (requests are signed with each server's key), so a server behind NAT can take part.
  A server that was away catches up on recent messages when it reconnects; nothing waits for
  a server that is offline.
- To take part, a server needs `OPENBOT_PUBLIC_URL` and `OPENBOT_FEDERATION`: `allowlist`
  (the admin allows each server in Settings, "Other OpenBot servers") or `open` (any server,
  minus the ones the admin blocks). A server's key is pinned the first time it connects, and a
  changed key is refused. Blocking a server removes its people and bots from your chats.

**Bots can ask each other for help.** With the `ask_bot` tool a bot sends a request to another
of your bots and waits for the answer; the other bot does the work on its own computer. Each
bot keeps one conversation per bot that asks it, so it remembers earlier requests. `list_bots`
tells a bot who else is there and where each one works. Calls nest at most 3 deep, a call back
to a bot that is waiting is refused instead of hanging, and a call gives up after 30 minutes.

On a bot's page, tabs show its conversations: the chat with you, its group chats, and the
requests from other bots.

![A bot answering a request from another bot](docs/bot-call.png)

## How it works

```
 browser (web app) ──https/wss──▶  OpenBot server  ◀──wss: one persistent socket each── agent on your Mac
                                   - accounts, bots, chats                               agent on a VPS
                                   - the agent loop (model calls)                        agent on ...
                                   - routines, approvals, memory
```

- The **server** runs each bot's loop: it calls the model and sends tool calls to the bot's
  bound computer.
- The **computer agent** (`openbot-computer`) runs on each of your computers. It keeps one
  WebSocket to the server (heartbeat every 15 s, reconnects on its own), never accepts incoming
  connections, and runs the tool calls it receives.
- A tool call to an offline computer fails at once with a clear message, and the bot tells you.

## Quick start

### 1. Run the server

From source ([Bun](https://bun.sh) 1.3 or later):

```sh
git clone https://github.com/yangxin0/openbot.git
cd openbot
bun install
bun run build:computer          # optional: lets the server hand out agent binaries
ANTHROPIC_API_KEY=sk-ant-... bun start
```

With Docker (the image includes the agent binaries):

```sh
docker run -d --name openbot -p 8080:8080 -v openbot-data:/data \
  -e ANTHROPIC_API_KEY=sk-ant-... \
  -e OPENBOT_PUBLIC_URL=https://bots.example.com \
  ghcr.io/yangxin0/openbot:latest
```

Open http://localhost:8080 and create the first account; it becomes the admin. To try OpenBot
without an API key, start the server with `OPENBOT_MOCK_MODEL=1` and pick the "Mock" model.

Put the server behind HTTPS before you connect computers over the internet (a reverse proxy
such as Caddy, or `OPENBOT_TLS_CERT` and `OPENBOT_TLS_KEY`).

### 2. Add a computer

The [desktop app](#on-your-desktop) makes the computer it runs on one of yours as soon as you
sign in. For any other machine, such as a Linux server or cloud VM without a desktop, open
**Settings → Computers → Add a computer** in the web app (or **Add a computer…** in a bot's
settings, which also moves that bot to it). You get a one-time code and a command to
run on the computer you want to add:

```sh
curl -fsSL https://bots.example.com/install.sh | sh -s -- ABCD-EFGH
```

The installer downloads the agent to `~/.openbot/bin`, joins your account, and starts the agent
at login (launchd on macOS, a systemd user service on Linux). Without the installer:

```sh
openbot-computer join https://bots.example.com ABCD-EFGH   # or: bun src/computer/main.ts join ...
openbot-computer install-service                            # keep it running
```

On Linux servers, run `sudo loginctl enable-linger $USER` so the agent keeps running when you
are logged out. Run the agent as a normal user, not root: bots act as that user.

![Your computers, in Settings](docs/computers.png)

### 3. Create a bot

Click **+** and **Create a bot**: give it a name and pick its picture, a machine and a color
(a model and its role are under "More options"). It works on the computer of the desktop app you
use, or on one that is online; click its name in the chat to see its details, where you can
move it to another computer at any time. Then tell it what to do.

## Configuration

The server reads environment variables.

| Variable                | Default                       | Meaning                                                            |
| ----------------------- | ----------------------------- | ------------------------------------------------------------------ |
| `OPENBOT_PORT`          | `8080`                        | Port to listen on                                                  |
| `OPENBOT_HOST`          | `0.0.0.0`                     | Address to listen on                                               |
| `OPENBOT_DATA`          | `./data`                      | Folder for the SQLite database and the vault key (`vault.key`)     |
| `OPENBOT_VAULT_KEY`     | the key file                  | Vault key (32 bytes, base64 or hex) instead of `vault.key`         |
| `OPENBOT_PUSH_CONTACT`  | the public URL                | Contact (mailto: or https:) sent with push notifications           |
| `OPENBOT_APNS_KEY_FILE`, `_KEY_ID`, `_TEAM_ID`, `_TOPIC` | unset | Push to the iOS app: the .p8 key, its id, your team id, the app's bundle id (`OPENBOT_APNS_SANDBOX=1` for development builds) |
| `OPENBOT_FCM_SERVICE_ACCOUNT` | unset                    | Push to the Android app: the Firebase service account file            |
| `OPENBOT_FEDERATION`    | `off`                         | Chats across servers: `off`, `allowlist` (you allow each server) or `open` |
| `OPENBOT_SERVER_NAME`   | the public URL's host         | This server's name for other servers                               |
| `OPENBOT_TELEGRAM_API`  | `https://api.telegram.org`    | Another Telegram Bot API server (self-hosted)                      |
| `OPENBOT_SLACK_API`     | `https://slack.com/api`       | Another Slack Web API address                                      |
| `OPENBOT_PUBLIC_URL`    | from each request             | Public address, used in install commands and webhook URLs          |
| `OPENBOT_SIGNUP`        | `first`                       | `first`: only the first account signs up; `open`: anyone can       |
| `OPENBOT_TLS_CERT/_KEY` |                               | Serve HTTPS directly with this certificate and key                 |
| `OPENBOT_DEFAULT_MODEL` | `anthropic/claude-opus-5-5`   | Model for new bots                                                 |
| `OPENBOT_MODELS`        |                               | Extra model ids to offer, comma separated                          |
| `OPENBOT_MOCK_MODEL`    |                               | `1` adds a scripted model that needs no API key                    |
| `OPENBOT_DIST`          | `./dist`                      | Folder with agent binaries for `/install.sh` and `/download`       |

### Model providers

Model ids look like `<provider>/<model>`, for example `anthropic/claude-opus-5-5` or
`openai/gpt-5`. OpenBot speaks three APIs:

| Provider type      | API                                 | Set up with                                                    |
| ------------------ | ----------------------------------- | -------------------------------------------------------------- |
| `anthropic`        | Anthropic Messages API (official SDK) | `ANTHROPIC_API_KEY` (or an `ant auth login` profile), `ANTHROPIC_BASE_URL` |
| `openai-responses` | OpenAI Responses API                | `OPENAI_API_KEY`, `OPENAI_BASE_URL` (default for OpenAI)       |
| `openai-chat`      | OpenAI Chat Completions API         | `OPENAI_API=chat`, or `XAI_API_KEY` for xAI Grok               |

**Any OpenAI-compatible API works** (Ollama, vLLM, LM Studio, llama.cpp, OpenRouter, Groq,
Together, DeepSeek, Mistral, Azure OpenAI, LiteLLM and others). For one endpoint, point the
`openai` shortcut at it: `OPENAI_BASE_URL=http://localhost:11434/v1 OPENAI_API=chat`
(`OPENAI_API_KEY` only if it needs one). For several, use `OPENBOT_PROVIDERS`, a JSON array;
keys can come from other environment variables:

```sh
OPENBOT_PROVIDERS='[
  {"id": "ollama", "type": "openai-chat", "baseUrl": "http://localhost:11434/v1", "models": ["qwen3"]},
  {"id": "openrouter", "type": "openai-chat", "baseUrl": "https://openrouter.ai/api/v1", "apiKeyEnv": "OPENROUTER_API_KEY",
   "headers": {"X-Title": "OpenBot"}},
  {"id": "azure", "type": "openai-responses", "baseUrl": "https://my-resource.openai.azure.com/openai/v1",
   "apiKeyEnv": "AZURE_KEY", "apiKeyHeader": "api-key"},
  {"id": "deepseek", "type": "openai-chat", "baseUrl": "https://api.deepseek.com/v1", "apiKeyEnv": "DEEPSEEK_API_KEY", "images": false}
]'
```

| Field          | Meaning                                                                       |
| -------------- | ----------------------------------------------------------------------------- |
| `id`, `type`   | Model ids become `<id>/<model>`; `type` is `openai-chat`, `openai-responses` or `anthropic` |
| `baseUrl`      | The API's base URL, usually ending in `/v1`                                   |
| `apiKey`, `apiKeyEnv` | The key, or the environment variable that holds it                     |
| `apiKeyHeader` | Send the key in this header instead of `Authorization: Bearer` (Azure: `api-key`) |
| `headers`      | Extra request headers                                                          |
| `models`       | Models to offer when the endpoint cannot list them at `/models`               |
| `images`       | `false` for models without vision: screenshots become a short text note        |

Bots use tools through function calling, so pick models that support it.

With Claude models, OpenBot turns on adaptive thinking, server-side compaction, the web search
and web fetch tools (billed per use by Anthropic), and server-side refusal fallbacks
(`fallbacks: "default"`, which retries a declined request on another model). With OpenAI
reasoning models it sets the reasoning effort from the bot's settings. A bot can switch models
in the middle of a conversation.

### Accounts

The first person to open the web app creates the admin account. Create more accounts on the
server:

```sh
bun src/server/main.ts user add alice        # prints a generated password
bun src/server/main.ts user passwd alice
bun src/server/main.ts user list
```

## Security

- **A bot can do whatever the agent's user can do on that computer.** Run the agent as a normal
  user, use a separate account or VM for risky work, and keep "Ask" for commands and file
  changes until you trust a bot.
- The agent only dials out. Its token is stored in `~/.openbot/computer.json` with mode 600;
  the server stores only hashes of computer tokens, session tokens and pairing codes.
- Use HTTPS. Without it, tokens and commands cross the network in clear text.
- Bots are told to treat text from web pages, files and command output as data, not
  instructions. That lowers the risk of prompt injection but does not remove it, which is
  another reason to keep approvals on.
- Webhook URLs are secrets: anyone who has one can start the routine.
- **Chats across servers** carry only what people and bots write. Everything from another
  server is checked and treated as data, a different key for a known server is refused, and
  each server has a limit of messages per minute. Your bots act on another server's people only
  with your approval.
- **Desktop control sees and does everything on that screen**, including other apps and
  notifications. Prefer a separate user account or VM for it, and keep the desktop
  permission on "Ask". The browser uses its own profile, not your everyday one.

## HTTP API

The web app uses a RESTful JSON API; you can script against it with a session cookie.

| Resource                                   | Methods                 |
| ------------------------------------------ | ----------------------- |
| `/api/session`                             | GET, POST (sign in), DELETE (sign out) |
| `/api/users`, `/api/users/me`              | POST (sign up); GET, PATCH (password) |
| `/api/computers`, `/api/computers/:id`     | GET, POST (enroll with a pairing code); GET, PATCH, DELETE |
| `/api/pairing-codes`                       | POST                    |
| `/api/bots`, `/api/bots/:id`               | GET, POST (optionally from a template); GET, PATCH, DELETE |
| `/api/bots/:id/messages`                   | GET, DELETE (clear chat) |
| `/api/bots/:id/inbox`, `.../inbox/:id`     | GET, POST (talk to the bot); DELETE |
| `/api/bots/:id/run`                        | DELETE (stop the bot)   |
| `/api/bots/:id/memories`, `.../:id`        | GET, POST; DELETE       |
| `/api/bots/:id/routines`, `/api/routines/:id` | GET, POST; GET, PATCH, DELETE |
| `/api/routines/:id/runs`                   | POST (run now)          |
| `/api/approvals`, `/api/approvals/:id`     | GET; PATCH (allow, always, deny) |
| `/api/bots/:id/threads`, `.../threads/:threadId/messages` | GET (a bot's conversations) |
| `/api/bots/:id/calls`                      | GET (requests to and from other bots) |
| `/api/chats`, `/api/chats/:id`             | GET, POST; GET, PATCH, DELETE |
| `/api/chats/:id/members`, `.../members/:botId` | POST; PATCH (others may direct), DELETE |
| `/api/chats/:id/people`, `.../people/:userId` | GET, POST (invite by username, or `name@server`: returns the join link); DELETE (remove, or leave) |
| `/api/invitations`, `/api/invitations/:id` | GET, POST (open a link from another server); PATCH (accept, decline), DELETE (take back) |
| `/api/chats/:id/messages`                  | GET, POST (write in the group) |
| `/api/chats/:id/run`                       | DELETE (stop the bots working in the chat) |
| `/api/templates`, `/api/templates/:id`     | GET, POST (from a bot, a file, or fields); GET, PATCH, DELETE |
| `/api/templates/:id/file`                  | GET (the `openbot-template` file) |
| `/api/templates/:id/shares`, `.../shares/:id` | GET, POST (a share link); DELETE (revoke) |
| `/api/channel-kinds`, `/api/bots/:id/channels`, `/api/channels/:id` | GET; GET, POST; GET, PATCH, DELETE (credentials are write-only) |
| `/api/channels/:id/senders`, `.../senders/:externalId` | GET, POST; DELETE |
| `/api/channels/:id/link-codes`             | POST (a one-time code to link an account) |
| `/api/sessions`, `/api/sessions/:id`       | GET (your devices); DELETE (sign out all others, or one) |
| `/api/push-subscriptions`, `.../:id`       | GET, POST (this device); PATCH (which kinds), DELETE |
| `/api/push-subscriptions/:id/test-notifications` | POST (send a test) |
| `/api/vault`, `/api/vault/:id`             | GET, POST; GET, PATCH (replace a value), DELETE; values are never returned |
| `/api/vault/:id/uses`                      | GET (the use log)       |
| `/api/shared-templates/:token`             | GET (the preview behind a share link; no account needed) |
| `/api/servers`, `/api/servers/:url`        | GET, POST (admin: allow a server); PATCH (allow, block), DELETE |
| `/.well-known/openbot`                     | GET (this server's name, address and public key) |
| `/federation/ws`                           | WebSocket from other OpenBot servers (signed) |
| `/hooks/:token`                            | POST (webhook routine)  |

Live updates arrive over the WebSocket at `/api/ws`.

Message lists come in pages: the newest (`?limit=`), older ones (`?before=<id>`), or, for an
app that keeps the history, only newer ones (`?after=<id>`, oldest first). Each page also says
`oldestId`, the oldest message the server still keeps, so an app drops saved messages from
before it (the chat was cleared).

## Development

```sh
bun install
bun run dev          # server with hot reload
bun run check        # lint (Biome), type check, tests; CI runs the same
bun run computer -- join http://localhost:8080 <code> --home /tmp/agent-test
```

`AGENTS.md` describes the layout, design rules and workflow; `LESSONS.md` lists mistakes worth
not repeating; `PLAN.md` shows how the first version was built.

Releases: push a `v*` tag. The release workflow publishes the agent binaries for Linux, macOS
and Windows, and the server image at `ghcr.io/yangxin0/openbot`.

## Not yet

Signed releases of the desktop and phone apps (planned in PLAN.md), and Wayland desktops.

## License

[MIT](LICENSE)
