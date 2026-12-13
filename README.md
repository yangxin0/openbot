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
| Teamwork    | Group chats and bot calls, all on that computer  | Bot calls across computers: a bot on your Mac can have the bot on your VPS do work there |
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
token usage per person and model, push credentials for the phone apps, and
security and data (vault key rotation, a backup file, signing everyone out, recent problems).
Admins see accounts, computers, bots' names and states and usage, never anyone's chats. A
setting given as an environment variable wins and shows as set on the server.

## What a bot can do

- **Work on its computer**: run shell commands, read, write and edit files, list folders and
  take screenshots, in its own working folder (`~/OpenBot/<bot>` by default).
- **Keep one long conversation** with you. When it nears the model's limit, the earlier part is
  summarized (the chat shows where), with every model.
- **Remember** facts you ask it to keep; memories appear in its instructions from then on.
- **Run routines** on a cron schedule in your time zone, or when a secret webhook URL is called
  (for example from GitHub). Bots can create their own routines.
- **Use a browser and the desktop** of its computer (see below).
- **Ask before acting.** Per bot, commands, file changes, browser actions and apps on the desktop
  are each "Ask" or "Allow". With "Ask", the bot shows an approval card in the chat: allow
  once, for the task, always, or deny.
- **Take new instructions mid-task.** A message sent while the bot works reaches it right after
  the current tool calls finish.
- **Work with other bots** by asking each other for help (see below).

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
- The agents use the computer's own logins. `openbot-computer agents` lists them and really
  checks each one (it is started and asked whether it is signed in; no prompt is sent);
  `openbot-computer agents sign-in claude` signs in.
- The computer agent starts Claude and Codex with `npx` at pinned versions (Node.js 22 or
  later), or uses `claude-agent-acp` / `codex-acp` from your PATH.
- `openbot-computer agents install gemini` (or `opencode`) adds more, and any other agent that
  speaks ACP can be added: `openbot-computer agents add Goose "goose acp"`. They are kept in
  `computer.json`, where `"acp": { "codex": { "disabled": true } }` turns one off.

## Browser and computer use

A bot gets a **browser** with its own profile (the computer's Chrome, Edge or Chromium, or one
OpenBot fetches by itself when the computer has none: Chrome for Testing, pinned in
`browser-runtime.lock.json`), so
logins stay between tasks. It reads pages as an accessibility tree with element references,
clicks, types, fills forms and manages tabs. Reading and navigating need no approval; clicks
and typing follow the bot's browser permission, asked per site ("Always on github.com").
The browser runs headless, so no window ever takes your focus; watch it live (below). Set
`"browser": { "headless": false }` in a computer's `computer.json` for a window per bot.

A bot whose computer has a desktop uses its **apps** through
[Cua Driver](https://github.com/trycua/cua) (MIT), which ships inside the computer agent at the
version `src/computer/cua-driver.lock.json` pins. The bot reads an app's window as text through
the system's accessibility (macOS AX, Windows UI Automation, Linux AT-SPI) and presses its
controls by name, in the background: your pointer, keyboard and front app stay yours. Where a
window tells nothing about its controls, it clicks a point in that window. Each step in the chat
says what was pressed and in which app ("Pressed “Save” in TextEdit").

- A bot gets the desktop's tools only when it starts on the desktop in a task (the `desktop`
  tool, with what it will do): their definitions are long, and other tasks carry none of them.
  That first step follows the bot's desktop permission; one approval covers the rest of the task.
- The bot gets eleven of Cua Driver's tools, as Cua names and describes them (`list_windows`,
  `launch_app`, `get_window_state`, `click`, `type_text`, `set_value`, `press_key`, `hotkey`,
  `scroll`, `invoke_menu`, `run_steps`), each with only the arguments on OpenBot's list (in a step
  of `run_steps` too): never ones that write files, start a program by its path or with arguments,
  open an address, take your front app or act on the whole desktop. Cua's own policy file holds the
  same line inside Cua. A launch must name an app installed here: the agent finds it in Cua's own
  list and has Cua open that entry as the system would (a Mac app by its bundle id, a Windows package
  by its app id and a program by its own file without a shortcut's arguments, a Linux app by its own
  launch command), never the bot's words, which Windows and Linux would look for on PATH. Cua's
  policy refuses any name and allows that id, file or command only on the system that needs it. Each bot has a Cua session of
  its own, and reads a short guide of OpenBot's on using these tools.
- An approval card shows everything the bot will do: each step on its own line, the whole text it
  will type. When you take control of the desktop in a live view, what bots are doing there stops.
- Cua Driver runs embedded: on a Mac it has the permissions of the app that started the agent
  (OpenBot's) and never asks for its own. Its telemetry and update checks are always off, and Cua's
  settings in the agent's environment never reach it. It ends with the agent.
- **macOS:** allow OpenBot under System Settings > Privacy & Security > Accessibility (and Screen
  Recording for pictures of a window and the live view).
- **Linux:** an X11 session (Wayland is not supported). A server without a monitor gets a screen
  of OpenBot's own, which exists only in memory (1280 × 800): bots open programs on it like on
  any desktop, and you watch and take over in live view. It has a session bus of its own with
  accessibility switched on, so bots read its apps by name (the installer adds `at-spi2-core`;
  without it they see the apps as pictures). See [Add a computer](#2-add-a-computer) for what
  the installer adds for it.
- **Windows:** Cua Driver's two programs ship inside the agent; nothing to allow.
- Cua Driver adds about 26 MB to the agent on a Mac, 34–38 MB on Linux and 57 MB on Windows.
  The build fetches it once and checks every file against the lock (`scripts/fetch-cua.ts`).
- `openbot-computer doctor` shows what was found and which permissions are missing.

**The computer behind a bot.** A bot's details list the same three things of its computer: the
**desktop**, the **browser** with every tab it has open, and the **coding agents** with how each
really stands. Click one to watch it. Settings → Computers has a switch for each (off: no bot gets
it there), says what is missing and, in the app on that computer, fixes it.

**Watch it live.** The view shows the desktop, the browser or the agents as the bot works (only
to the bot's owner). Looking at another tab does not move the bot. Press "Take control" to click
and type yourself, for example for a login or an MFA code; you can also open and close tabs and
type an address. The bot's browser or desktop actions wait until you give it back, and it is told
what you changed. A coding agent is watched like a screen: its task, its steps, the files it
changed and what it asks; you answer there or stop it. Frames travel over the computer's existing
connection only while you watch, a few per second, and the server keeps none. The view always
shows a live picture or says why there is none (the bot's browser is not open yet, the page
stopped responding, the connection was lost) and comes back by itself. Set `"view": false` in a
computer's `computer.json` to turn this off.

Each computer reports what it offers when it connects and when that changes; bots get only the
tools their computer supports.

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
notification), asks for a vault item, and when a bot replies while OpenBot is closed. You choose the kinds per device. They are end-to-end
encrypted for your browser with this server's own key, and never contain secrets, tool output
or the text of replies. Settings also lists your signed-in devices; signing one out stops its
notifications.

**The phone app** (`apps/mobile`, React Native with Expo: one app for iPhone and Android) has your bots,
their chats and pages, and You (your account, computers, vault, templates, devices) in the phone's own
screens, with more of the phone: the live view to watch a bot and take control (the web app's own, signed
in to its page by a one-time ticket), OpenBot in the share sheet (text, links and pictures to a bot),
Dictate in the composer, a bot's shortcut on the Home Screen and "Ask a bot" in Shortcuts and Siri, Allow
and Deny right on approval notifications, and an optional Face ID or fingerprint lock. Each server you add
keeps its own sign-in.

Its push notifications go through Apple and Google, so they need credentials for the same app build the
phones run: an APNs key for the iPhone app (`OPENBOT_APNS_*`, or Push in the server console; Apple's sandbox
for a build signed for development) and a Firebase service account for the Android app
(`OPENBOT_FCM_SERVICE_ACCOUNT`, its Firebase app registered for `dev.openbot.app`). Without them the app works,
and its Notifications screen says why it gets none. Build it from source:

```sh
cd apps/mobile && bun install
bun scripts/iphone.ts --team <TEAM_ID>     # on your iPhone, Xcode signed in to the team (a free team: add --no-push)
bun ui-tests/run.ts                         # its tests in the iPhone Simulator
bun expo prebuild --platform android && (cd android && ./gradlew :app:assembleRelease)   # an APK
```

## On your desktop

The desktop app (`apps/desktop`, Electron) puts your OpenBot server in a window on macOS,
Windows and Linux:

- Pick your server once (or several: each keeps its own sign-in), then sign in as in the
  browser. The window shows only your server; other links open in your browser.
- Native notifications for approvals, vault requests and replies while the window
  is not in front. The tray or menu bar icon is the bot shape in one colour, or one of your
  own bots if you pick it in Settings → General (bots with an uploaded photo can't be picked):
  filled when this computer is on, an outline when bots cannot use it, its eyes glancing while a bot works, and
  the number of things waiting for you beside it (a small amber dot on Windows and Linux). When
  a bot writes to you, its own picture, in colour, takes the icon's place until you have read it
  on any device. Its menu, like Grok Bot's, lists your recent bots (those that need you first,
  with an amber dot, then new messages), each opening its chat, whether this computer is one of your computers, then Open, Settings and
  Quit; servers, start at login and updates are in the app's menu. The Dock badge and the browser
  tab's title ("(2) Writer · OpenBot") count what waits too.
- **Notifications go where you are.** While the app is open and you are at that computer, your
  phone gets no replies, and approvals and vault requests only if you have not answered them
  within 3 minutes.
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
| iPhone, iPad | TestFlight, when the maintainers sign it | Otherwise build it (`apps/mobile`, `scripts/iphone.ts`) |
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

## Bots helping each other

OpenBot has no group chats: a chat where every bot reads and answers the others costs many
tokens for little work. Bots work together by asking each other.

**Bots can ask each other for help.** With the `ask_bot` tool a bot sends a request to another
of your bots and waits for the answer; the other bot does the work on its own computer. Each
bot keeps one conversation per bot that asks it, so it remembers earlier requests. `list_bots`
tells a bot who else is there and where each one works. Calls nest at most 3 deep, a call back
to a bot that is waiting is refused instead of hanging, and a call gives up after 30 minutes.

On a bot's page, tabs show its conversations: the chat with you, the requests from other
bots, and its channel conversations.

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

**A Linux server without a monitor.** Two things belong to the system and cannot ship inside
OpenBot, so the installer adds them from the system's own packages (it names every package
first, only ones that are missing, removes nothing, and asks for your password):

- for a desktop: Xvfb (a screen in memory) and Openbox (a small window manager). The agent
  starts both when it starts and ends them when it ends; nobody else on the server gets on
  that screen.
- for the browser OpenBot brings: the libraries Chrome's makers list for it, and fonts, so
  that pages in Chinese, Japanese or Korean and emoji are not rows of empty boxes.

Known today: Debian and Ubuntu (`apt`). On another system `openbot-computer doctor` names what
is missing, you install it, and it is found by itself. If the installer could not add them (no
password given), the computer still joins and its bots still run commands and edit files;
Settings → Computers shows what is missing, and one command adds it later:

```sh
openbot-computer install-packages
```

![Your computers, in Settings](docs/computers.png)

### 3. Create a bot

Click **+** and **Create a bot**: give it a name and pick its picture, a machine and a color
(a model and its role are under "More options"). It works on the computer of the desktop app you
use, or on one that is online; click its name in the chat to see its details, where you can
move it to another computer at any time. Then tell it what to do.

## Watching a bot's browser and a computer's desktop

The live view is video, sent straight from the computer to your device, or through the server's
relay when the two find no direct way; your mouse and keyboard go back the same way while you
are in control. No picture of a screen passes the server.

It is made one way on every system. A hidden Chrome on the computer makes the video: a bot's
own browser of its page, and for a desktop a hidden Chrome of the agent's that takes the
screen. The browser has the video encoder and the connection, so nothing else runs for it, and
nothing else has to be installed on the computer.

## Configuration

The server reads environment variables.

| Variable                | Default                       | Meaning                                                            |
| ----------------------- | ----------------------------- | ------------------------------------------------------------------ |
| `OPENBOT_PORT`          | `8080`                        | Port to listen on                                                  |
| `OPENBOT_HOST`          | `0.0.0.0`                     | Address to listen on                                               |
| `OPENBOT_RELAY_PORT`    | the same number as the port   | UDP port that passes a live view's video on when your device and the computer find no direct way (open it in your firewall); `off` for none |
| `OPENBOT_RELAY_TCP_PORT` | the number after the port    | TCP port for the same, for a device on a network that lets no UDP through (open it in your firewall too); `off` for none |
| `OPENBOT_DATA`          | `./data`                      | Folder for the SQLite database and the vault key (`vault.key`)     |
| `OPENBOT_VAULT_KEY`     | the key file                  | Vault key (32 bytes, base64 or hex) instead of `vault.key`         |
| `OPENBOT_PUSH_CONTACT`  | the public URL                | Contact (mailto: or https:) sent with push notifications           |
| `OPENBOT_APNS_KEY_FILE`, `_KEY_ID`, `_TEAM_ID`, `_TOPIC` | unset | Push to the iOS app: the .p8 key, its id, your team id, the app's bundle id (`OPENBOT_APNS_SANDBOX=1` for development builds) |
| `OPENBOT_FCM_SERVICE_ACCOUNT` | unset                    | Push to the Android app: the Firebase service account file            |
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
| `anthropic`        | Anthropic Messages API              | `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`), `ANTHROPIC_BASE_URL`; an `ant auth login` profile (`ANTHROPIC_PROFILE`) cannot be used |
| `openai-responses` | OpenAI Responses API                | `OPENAI_API_KEY`, `OPENAI_BASE_URL` (default for OpenAI)       |
| `openai-chat`      | OpenAI Chat Completions API         | `OPENAI_API=chat`, or `XAI_API_KEY` for xAI Grok               |

A provider is on the server only when one of its variables is set, or an admin added it in
the server console: nothing is listed in case it works. Its models are the ones it lists itself
(Anthropic's Models API, `/models` elsewhere) unless you write the list (`"models"`). The
console shows each provider's last real answer, and its Test sends one of its models a short
message, as a bot would.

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

A provider that your server cannot reach directly can have a proxy (HTTP, HTTPS or SOCKS5), also one set
here: the server console, Models. Without one it is reached directly.

Bots use tools through function calling, so pick models that support it.

A bot's work is a session of [pi](https://github.com/earendil-works/pi)'s agent
(`@earendil-works/pi-coding-agent`, used as a library, on `pi-ai` and `pi-agent-core`), which speaks
each provider's API, summarizes a long chat and retries a request that failed. pi's own tools,
settings files and discovery are off: a bot has only OpenBot's tools. A model that thinks thinks as
hard as the bot's effort setting says. A bot can switch models in the middle of a conversation.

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
- **A bot on the desktop can read and use every app on that screen**, including your mail and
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
| `/api/computers/:id/way-checks`            | POST (is there a direct way between this device and the computer? the device's offer in, the computer's answer out) |
| `/api/relay`                               | GET (the relay's two ports) |
| `/api/bots`, `/api/bots/:id`               | GET, POST (optionally from a template); GET, PATCH (also `readAt`: what you have read; `pinned`; `unread`: marked as unread, or read; `sectionId`; `hidden`), DELETE |
| `/api/sections`, `/api/sections/:id`       | GET, POST (a section of your list of bots); PATCH (`name`, `position` among your sections), DELETE (its bots stay) |
| `/api/bots/:id/messages`                   | GET, DELETE (clear chat) |
| `/api/bots/:id/messages/:id/pictures/:n`   | GET (a picture of a message; messages only say where their pictures are) |
| `/api/bots/:id/messages/:id/files/:n`      | GET (a text file of a message, as plain text; messages only say that it is there) |
| `/api/bots/:id/inbox`, `.../inbox/:id`     | GET, POST (talk to the bot; with the message's own `id` it is stored once, however often it is sent); DELETE |
| `/api/bots/:id/run`                        | DELETE (stop the bot; with `?run=<id>` only that run, and no error when it is over) |
| `/api/bots/:id/memories`, `.../:id`        | GET, POST; DELETE       |
| `/api/bots/:id/routines`, `/api/routines/:id` | GET, POST; GET, PATCH, DELETE |
| `/api/routines/:id/runs`                   | POST (run now)          |
| `/api/approvals`, `/api/approvals/:id`     | GET; PATCH (allow, always, deny; the first answer stands, a later one gets it back) |
| `/api/bots/:id/threads`, `.../threads/:threadId/messages` | GET (a bot's conversations) |
| `/api/bots/:id/calls`                      | GET (requests to and from other bots) |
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
| `/hooks/:token`                            | POST (webhook routine)  |

Live updates arrive over the WebSocket at `/api/ws`. An app says first how far it is,
`{ "type": "hello", "have": { "list": "<id>", "seq": 41 } }` (or `"have": null`), and gets what
it missed, or everything fresh (`"type": "fresh"`: your account, bots, computers, open cards,
what waits for each bot, each chat's newest message), then `"type": "live"` (which bots work
and what they are saying right now), then every change with the next number (`seq`). The server sends `{ "type": "alive" }` every 15 seconds and the
app answers with the same; after 40 seconds of silence either side closes the connection.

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

`AGENTS.md` holds the rules agents work by; `LESSONS.md` what the project has taught about its
code, tools and systems; `PLAN.md` shows how the first version was built.

Releases: push a `v*` tag. The release workflow publishes the agent binaries for Linux, macOS
and Windows, and the server image at `ghcr.io/yangxin0/openbot`.

## Not yet

Signed releases of the desktop and phone apps (planned in PLAN.md), and Wayland desktops.

## License

[MIT](LICENSE)
