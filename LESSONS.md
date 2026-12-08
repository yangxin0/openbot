# LESSONS.md

Things that cost time or caused bugs. Read before working here; add to it when you learn
something new. Newest first.

## How to work

- **My fix for one hole made another, and a reader who had not written it found it in an
  hour.** To end a Chrome whose capture is over, I kept which Chrome "is the one that
  films" in a field of its own, set when a start finishes. A start that had been let go
  meanwhile set it too; when that Chrome then ended, the agent forgot the one started
  after it, and a Chrome that films a screen ran on with nobody knowing. The code I
  replaced had asked the right question (is this still the start I am waiting for?) and I
  had not noticed that it did. I had run eleven deliberate breaks and three clean runs and
  called it proven; none of my tests let go of a Chrome while it was starting. When a fix
  replaces a check, write down what the old check guarded before it goes; and a change to
  what can see a person's screen gets a second reader before it is installed, not after.
- **I installed a view nobody had seen work, and reported flags.** After the deploy I read
  from the server that each Mac "has video" and wrote a table of green states, with a line
  asking the developer to try the view, because I cannot open their windows. Their first
  click on the Mac mini was an error ("You gives me a exetremely untable app!"). A flag
  says what a computer offers, not that a view shows a picture. When the thing a deploy is
  for cannot be looked at by me, that is the headline of the report, the old app stays
  until the developer has seen the new one work, and I ask for that one look before
  calling anything installed.
- **"Why don't find this such simple issue?" Because I only asked what my code does, never
  what ends under it.** The desktop's capture was taken once and assumed to stay. Three
  lessons in this file already said the same of other parts (a stream that sends only
  changes, a wait that needs its own end, a program that must end with the agent). For
  each thing a part takes from outside (a capture, a browser, a socket, a screen's size),
  write down who else can end or change it, and test that, before the part is called
  built. The developer then asked for the whole feature to be reviewed again; two
  readers who had not written it were given the code and that question.
- **A number in the code that nobody measured was wrong by more than two times.** The Linux
  driver said one notch of the wheel scrolls 53 points, with a confident comment ("three
  lines"). I had written it from what I remembered of a browser's source. Measured in the
  browser itself it is 120, so a viewer's wheel turned more than twice too far, since the
  day it was written. A number that says how something outside behaves comes from asking
  that thing, and its comment says when and where it was asked.
- **One wrong text in three runs was a fault, not bad luck.** The trial on Linux printed
  "中中" for "中文" once. Run twenty times with a longer text, seven arrived wrong. I had
  called the same typing "seventeen of seventeen" hours before, with a text of five such
  characters. Something that is right most of the time is counted until the rate is
  known, with a text long enough to meet the fault, before it is called right.
- **A fault mended in one driver was in the next one too, and I had not looked.** On
  Windows the wheel sent several notches as one message, and a program scrolls a page at
  most for one. I mended the Windows helper and wrote the cause down. The Mac's helper did
  the same thing in one line, and it took the developer's own run of the trial, a day's
  work later, to show it (five notches moved 95 points where one moved 40). The three
  drivers do one job. A fault found in one is looked for in the other two in the same
  hour, by reading their code for the same shape, before the first is called mended.
- **I asked for a yes with a reason that was not true.** "Push the branch so that GitHub's CI
  runs it on Linux": the developer said yes, the branch went up, and nothing ran. CI here
  runs for the main branch and for pull requests, which I had written down myself the same
  day. A yes is given for what the question says will happen: read the workflow's own
  first lines before putting its effect into a question.
- **The guard was wrong in the other direction, and nothing showed it.** After the clicks
  that went astray, the trial script stopped whenever its window was not in front. It then
  stopped every time, also with the person ready to click: its check asked the system for
  one field of the app in front, got an empty answer, and read a digit out of the rest.
  Four runs and a minute's wait each went by before I looked at what the system really
  answers. A check that says "no" is tried where the answer is "yes" too; and what waits
  for a person says what it sees while it waits (the script now names the app in front).
- **A window a background program opens on a Mac is behind the app the person is in.** The
  system says "yes" to a request to bring it forward and leaves it where it is. So a
  person asked to "click the small window" may never see it. What needs a person's window
  in front is started by the person, from the terminal they are in.
- **I clicked into the window of a person who was working.** To check a trial script I had
  changed, I ran it on the developer's own Mac while they were using it, with one line of
  warning in the same breath. Its test window was not in front, and its clicks, a drag and
  the wheel went into whatever was. Only its typing was guarded. They had allowed "all
  testing", which I took for this too; my own note said to ask each time before moving a
  pointer on a desktop of theirs, and I set it aside. A trial that uses the mouse or
  keyboard of the machine a person is working on waits for their word at that moment, and
  sends nothing, not even a click, unless its own window is in front. The script now stops.
- **Fourteen commits had never run on Linux, and two faults there ended the program.** The
  branch for the live view as video was written, tested and tried on a Mac; CI runs only for
  the main branch and pull requests, and nothing had been pushed. The first real agent on a
  Linux server ended the moment an app looked at it, and the server's relay could be ended
  by anyone with one message (the cause is under Bun). Both had tests, all green, on a
  system that never shows the fault. The agent and the server run on Linux: what a step
  changes there is run there before the step is called done, the whole test set and the
  real program, not only the files the step is about.
- **"All arrived" was read in another kind of program.** A trial had typed "ü" and "中" on a
  screen in memory with a stand-in tool and written "all arrived"; it had read them back with
  a plain X program. In Chrome, on the same screen, none of them arrived (the cause is under
  Libraries). My own driver was then tested the same way, against a window of the test's
  own. What a person will use it with is where it is tried: a real toolkit program, on the
  real kind of screen, with characters no English keyboard has.
- **Seven tries at a wait proved the wait was not the cause; one question to the program
  did.** Lost characters looked like a matter of time (a key is lent a character for a
  moment), so I measured seven ways of waiting. All failed alike, to the letter, which is
  what no cause in time does. Lending the Q key the character showed it: Chrome typed "q".
  When every variant of a guess fails the same way, the guess is wrong; ask the thing that
  misbehaves a question only one cause can answer.
- **Look at what a thing brings before writing a table about it.** I was about to write a
  list of the libraries Chrome needs, by package and by system. The archive itself has its
  makers' own lists (`deb.deps`, `rpm.deps`), found by listing its folder for another
  reason. A list of mine would have been wrong with the next build.
- **A mix of two ways is a cost the developer sees and I did not count.** With our own video
  measured better than Sunshine on a Linux server, I proposed ours there and Sunshine on the
  Mac, where it had measured well. My short summary then said "Sunshine is only needed for
  the Mac desktop", right after "ours instead of Sunshine". The developer: "what ?????? you
  just told you would use 'ours' instead of sunshine!!" and "No! I need unified solution
  instead of mixed!" Two ways mean two things to ship, to test, to explain and to break, and
  a product that works differently from one computer to the next. When one way works
  everywhere, propose it everywhere, and measure it where it is not yet measured; a second
  way for one system needs a reason the developer would name themselves. And say for each
  thing who does it, in a small table: my word "ours" and "pictures a second" for frames
  were both misread.
- **A driver nobody tried on a real screen was broken from its first day.** The Mac's input
  helper had unit tests for its key table and nothing else, because a test cannot have the
  system's permission to use mouse and keyboard. So shortcuts, Delete, the wheel and a held
  key had never worked, and it only came out when another tool was tried beside it on the
  same page. What a test cannot reach gets a trial script that a person runs
  (`scripts/try-desktop-input.ts`), and it is run before the thing is called done.
- **"Both references ship it" says nothing about using it the way OpenBot would.** Asked what
  was best for mouse and keyboard, I recommended `cua-driver` because OpenBot-NC and
  OpenMausBot both pack it. Tried alone, in the role it would have here, it was a poorer fit
  than I had said: the references hand models the driver's own tools (one window at a time,
  in the background), while OpenBot gives Anthropic's whole-screen toolset, and under that the
  driver cannot press a button and release it later, cannot hold a key, and takes a second
  for a picture of the screen (numbers under Libraries). A part learned from a reference is
  tried in the role it will have here before it is recommended, not after the yes.
- **A program fetched for a trial calls home on its first run unless told not to.** I started
  the driver with `--version` and `list-tools` to read about it. That alone made a folder in
  the developer's home, an installation id, a registration with its makers and a look at
  GitHub for a newer version. OpenBot-NC's code had the two variables that turn this off, and
  I read it after. Read how a reference starts a foreign program before starting it at all.
- **On someone's server, name only what is missing, and write down what you add.** For the
  Linux trial I gave `apt-get install` a list that named libraries already there: with fresh
  package lists that would have upgraded seven of them on a server that runs the product. A
  simulated run (`-s`) showed it before anything was installed. The list of what the trial
  added was kept, and exactly those 99 packages were removed afterwards, after a simulated
  removal showed that nothing else would go. And `pkill -f` with words that are also in my
  own command line ended my own shell: match the program's name (`pkill -x`).
- **Two choices of mine were not the question; ask what a sentence is for before offering
  ways to build it.** The board said "the way is found when the app starts". With the makers
  of the video chosen, I read that as "a standing connection" and offered the developer two
  options: drop it, or build a part that forwards the video. Both missed what was meant: "we
  can detect whether we have direct connections to other computers instead of real video
  view". A check, not a connection. The sentence on the board was mine, and I had forgotten
  what it was for. When a designed sentence stops fitting, say what it was meant to give the
  person, and ask whether that still holds, before turning it into build options.
- **When no reference has the thing, say so, with what each does instead, and measure your own
  idea before building on it.** For a bot's hidden browser as video I read the three projects
  again: OpenBot-NC and OpenMausBot both show it to another device as single JPEG pictures
  (the way already ruled out here), and OpenUU makes real video only of real windows on a
  screen. None had what was asked for. Their ideas still decided the design: input that needs
  no focus and no window (NC, OpenMausBot), real video from the encoder the computer has, and
  every address offered (OpenUU). The one new part, the bot's own Chrome turning its page's
  pictures into video, was tried alone first, with numbers, and three of its four surprises
  (see Libraries) would have cost days inside the product.
- **A fault seen in my own test rig is the rig's until the product shows it.** In that trial
  the page came out 1440 × 813, its bottom strip missing. It looked like a fault bots and
  their owners had lived with. Before writing a word about it I ran the product's own browser
  manager on the same page, across two starts: whole, 1440 × 900, both times. My rig had
  used a new browser's first page before it was ever sent anywhere. A trial script is not
  the product: when it shows a fault, show the same fault with the product's own code first.
- **A rule outlives the file it is about.** Step 135 removed the hidden Chrome of the first
  design and its file, and the rule about it stayed in AGENTS.md for two steps, describing
  code that no longer existed. Nothing checks prose. When a file goes, search the rules and
  the README for its name in the same commit.
- **Two opposite mistakes with references: not reading them, and copying one.** For the live
  view as video I invented a pipeline (a hidden Chrome fed with screenshots) and built two
  plan steps on it, with three projects of the developer's at hand that solve the same thing:
  OpenBot-NC (~/build/openbot-nc), OpenUU (~/build/OpenUU) and
  OpenMausBot (~/build/OpenMausBot). "There are many refs you can learn from but
  you gave me the worst solution." Then I swung round and wrote "the plan I now propose:
  follow OpenBot-NC": "I am not asking you to COPY the code!! I am instructing you to learn
  from these projects." Read every reference for the feature first, write down what each
  teaches as an idea, and design OpenBot's own from the ideas.
- **An option is turned down by comparing it, not by a word.** I dismissed Sunshine and
  Moonlight Web with "that is copying, with two foreign programs to build", which is no
  reason and which the developer could not even read ("what's this?"). Compared honestly, it
  was the better way for the desktop, and it is what was chosen. A table of what each option
  gives and costs, with what is measured and what is not, before any verdict.
- **A design must not need what the person never agreed to install.** The desktop's view
  "needed Chrome" in my plan, because Chrome was my shortcut to a video encoder. "Why showing
  the desktop require chrome? chrome is a browser!" and then the rule: computer use and
  browser use must not require any other app on the computer. The code already broke it in
  three places (an installed browser, a compiler on the Mac, xdotool on Linux), which I only
  found when asked. For every part, ask: what must be on the computer besides OpenBot?
- **Replacing something means it goes; "keep the old way as a fallback" is a feature nobody
  asked for.** The developer asked for the live view as video, "transferred by direct
  connection or through openbot server". I drew "pictures first, then video" and "pictures
  when video is impossible" on the board, wrote both into the plan, and took the idea from
  OpenUU, whose relay carries the same video, not pictures. The developer: "what's picture
  first in your plan? we have confirmed that transfers pictures are not suitable for live
  view?" The rule was already written down ("no compatibility layer"). When the developer
  names what carries something, nothing else carries it; a case the new way cannot serve is
  said in words to the person, and to the developer before it is drawn.
- **Do not guess what runs on the developer's computer.** A network address in a test made me
  write "your MacBook seems to run a proxy tool, so the direct way may not work there". The
  developer: "You cannot figure out what apps used in user's computer. If direct connection
  failed then switch to openbot server." A design does not need to know why a way fails: it
  needs the next way. (OpenUU, which the developer pointed at, offers every address a computer
  has, so such a tool hides nothing.)
- **An explanation in my own shorthand is no explanation.** Asked what I thought of WebRTC for
  the live view, I answered with "a core rule changes", "the server only introduces the two
  sides" and "agent-only computers keep today's pictures at first". The developer: "I don't
  understand what are you saying?" Say who talks to whom, with a small picture, one thought a
  line, and no word that is only mine.
- **Read the developer's other projects before proposing how to build what they already do.**
  I proposed less for a computer without the Mac app, having read neither OpenBot-NC (a
  virtual screen on Linux, streamed as real video) nor OpenUU (start through the relay, move
  to a direct connection, fall back by itself). The developer had to name both. Their ideas
  became the design, and an hour of my first proposal was thrown away.
- **Never add a feature on your own.** "You cannot create a feature by yourself." The sidebar's
  "Connecting" and "Offline" label, the chat's "You're offline. Showing saved messages." and its
  "Loading…" went into the app on 30 Nov and were never on the canvas. The developer met
  "Connecting" for the first time on a slow link, lying over the sidebar's top row, and asked "why
  do you add 'connecting' for me?". The same day I changed when the offline note shows and what a
  chat shows while it loads, and called both bug fixes; the developer: "I am asking you to fix
  bugs instead of change my design and features!". A fix restores what was designed and nothing
  else. Whatever people can see or that changes how the product behaves (a label, a state, a
  message, a rule) is proposed on the canvas and built only when the developer says so.
- **Three bugs in one part mean the part was never designed: stop patching and review it.** The
  missing messages, the stuck offline note and the endless "Loading…" all came from how chats are
  kept in step between the server and the apps, which had grown one fix at a time. Each patch was
  tested and each made the next problem; the developer asked for a review of the whole message
  protocol instead. When a second bug shows up in the same part, look at the part's design, read
  how others solved it, and propose one design before another patch.
- **A fix can be right in its test and wrong for the person.** The fix for missing messages threw
  away chat copies saved before it, so every chat waited for the server's newest page: about 3 MB
  (screenshots are inside the messages), over a link that carried 8 KB a second. Each chat took
  about five minutes; the developer saw "The app is always loading." Before a change ships, ask
  what it costs on the slowest link the developer has, in bytes and seconds, and measure it.
- **Never restart the developer's app while they use it.** To look at what they saw, I quit their
  running app and started it with a debugging port, twice, in the middle of their work; it came
  back slowly and showing "Connecting". Ask first, or ask them to look.
- **Never change code before the root cause is found and shown.** A chat on the developer's
  MacBook missed five messages that the server had and that the same chat on their second Mac
  showed. I read the sync code, took the first explanation that fitted, and started writing a fix;
  the developer stopped it: "you can never edit the code unless find the root cause". A cause
  read from the code is a guess until something shows it: the failing state itself, a log, or a
  test that reproduces it and fails. Show it first, then change the code, and the same test must
  then pass.
- **"Deployed" is not "it works": look at what the person sees.** After the menu bar change I
  reported the server, both Macs and GitHub as done, having checked processes, sockets and health
  answers. The developer's window was blank, then showed a chat that had stopped updating, with a
  step spinning for ever and a Stop button that seemed dead. After a deploy or a restart, open the
  app and look at a real chat, on every device that changed.
- **When devices disagree, read the server's own records first.** The server's messages and
  approvals showed at once that Stop had worked and which messages one device lacked; guessing
  from screenshots had pointed at the network and at Stop.
- **Write the lessons in the commit that earned them, and all of them.** The developer had to ask
  for these. Before every commit, ask: what surprised me, what did I get wrong, what did the
  developer have to correct?

## Design

- **A known part in a new, narrower place has to be looked at there.** The chat's top row was
  never drawn for a window 520 wide with the traffic lights in it. In the bot's own window it
  broke into two rows, a lone button under the name. No test knew a row could break; the
  picture taken to compare with the board showed it at once, and the board itself had drawn the
  row without the model's picker. Photograph a new place at its own size before calling it
  built, and draw on the board what the app really has there.
- **"Kept inside the window" needs an answer for a window smaller than the thing.** A bot's menu
  moved up when it did not fit under the pointer. Two more entries made it taller than the low
  window of its own test, and its end hung out again; the full menu of the board is 478 px. The
  test from the step before said so. A thing that floats and is kept inside gets a most it may
  be, and scrolls past that.
- **What is in a screenshot of the developer's app is theirs, not the product's.** Their Grok Bot
  sidebar had sections they had named. I wrote two of those names onto a board as "Grok Bot's
  Work and Private", as if they came with the app, and took them out before publishing. Names,
  chats and files in a reference screenshot are private content: a board takes the idea (groups
  with names you give them) and makes up its own.
- **Something that appears has to be scrolled to, whatever made it appear.** The offer to move a
  bot shows when the bot has stopped and another computer is on. The chat scrolled down for new
  messages only, so the card came in half hidden behind the box. Seen in the picture taken for
  the comparison with the board, not in any test: the tests' chats were shorter than the window.
  Compare at a size where the chat is longer than the window, and let a test check that what
  appears is in view.
- **A look that leaves one place may belong to another board.** "A bot keeps its own picture
  whether or not its computer is on" is about chats. The server console also draws bots of a
  computer that is off as outlines, on its own board, and the type checker pointed at it when the
  mood was removed. Before deleting a look, find every place that uses it and which board each
  belongs to.
- **A number on a board is a claim: measure it before it is published.** The file board said "a
  200 KB file, the most you can add, is sent again with every page", from the composer's own
  message. The server had never taken more than 100,000 characters. And its first render had a
  sheet 24 px high, because the board's script already had a `.wait` class (the amber tag): short
  class names collide on boards as in the app. Both were corrected on the board before building.
- **A chat is about the bot, never about the network.** Asked to draw what the sync design changes
  on screen, I proposed a "No connection. Trying again…" line in the sidebar and "Waiting for a
  connection" under messages, in an app that already showed a light, the word "offline", an outline
  picture and a waiting card when a bot's computer was off. The developer: "the core of grokbot is
  that there is no concept of online/offline", "we can learn the immersive design", "you placed too
  much emphasis on online/offline of chat". Grok Bot keeps the same window as always and shows one
  note you can close, about the messages ("Showing saved messages"). Never design a label, light,
  mode or dimming for a connection or a computer into a chat: say what the person is looking at,
  when it matters, and let the bot say when it needed its computer.
- **When the reference cannot be opened, ask for it; do not design from another one.** I wrote "I
  couldn't check Grok Bot, because I can't open its app" and drew the boards from OpenBot-NC, which
  has a "Reconnecting" pop-up. One screenshot from the developer showed the opposite idea. Ask the
  developer to show the screen before drawing.
- **On a board, the parts that already exist are copied from the app, not drawn from memory.**
  The "picture that is still loading" board showed an opened step's title brighter than the others.
  The app has no such thing; I had drawn the step list as I remembered it. Put side by side, board
  and app differed in a place the board was not even about. The board was corrected, not the app:
  a board decides only what it was drawn to decide.
- **Screenshots never show the scrollbars people see.** Headless Chrome on macOS draws overlay
  scrollbars, so every comparison with the boards looked right, while the developer's Mac
  ("Show scroll bars: Always", or a mouse) drew a grey track beside the chat. Panes hide theirs
  with `scrollbar-width: none`; check such rules with computed styles, not screenshots.
- **"Design first, then implement" is a principle, not a phase.** After the hover faces, a quick
  fix for the Mac window's buttons went straight into the stylesheet again; the developer
  restated it as a principle. It now opens AGENTS.md. A fix that changes what people see is a
  design change: canvas first.
- **The canvas comes first, even for a small change learned from a reference.** Asked to learn
  OpenBot-NC's hover animation, I went straight to the code; the developer stopped it with
  "update design first then implement!". Draw it on the canvas (here a "Pointing at a bot"
  board), publish, then implement to match; the board is what the app is checked against.

- **Check an implementation against the rendered design, not your memory of it.** The first
  build of the new design missed the composer's + and microphone, put the logo and the
  buttons of the sidebar in another order, kept a two-letter grey avatar and an apps menu,
  and made every bubble 28 px narrower. The developer saw it at once. Render the boards
  (the canvas runtime is the artifact's `artifact-type/dc-runtime.js`, served as
  `support.js` next to the `.dc.html` files), put the app in the same state at the same size,
  and compare region by region, design next to app.
- **The design boards measure boxes without padding** (no `box-sizing: border-box`), the app
  measures with it. A `max-width: 520px` bubble with 14 px padding is 548 px wide in the
  design; copy widths as content plus padding.

Three UI redesigns in two days (2026-11-30 to 12-01): a computer-centric sidebar, then a copy of
Grok Bot's look, then an invented "machines at work" language that the developer called awful.
Each was built into the app, committed, deployed to pub and rebuilt into the Mac app before the
developer saw it.

- **Design first; implement only when asked.** Make mockups of the key screens (sidebar,
  chat, details, the new-bot dialog) in a few distinct directions with real content, share
  them, and iterate on the mockups. Do not touch app code, commit, deploy or rebuild the apps
  for a visual change until the developer picks a design and asks for it.
- **Learn from a reference product; do not copy its look.** Asked to learn from Grok Bot, the
  first redesign took its grey bubbles, floating name pill, blob pictures and pastel banner.
  Take its structure and flows (bots first, a bot's computer behind it, details on demand,
  settings in one place), not its pixels.
- **An own design language needs the developer's eye before it ships.** The second attempt
  derived everything from one metaphor (device-face pictures, a timeline "cable" through the
  chat, grey-blue and cobalt, IBM Plex). It was coherent on paper and looked technical and
  clip-art in the app. Show two or three directions side by side and let the developer choose.
- **Ask what the developer likes about the reference, and look at their own work first.**
  Details arrived late and one at a time: Grok Bot's bot pictures are animated, not static;
  OpenBot-NC (`~/build/openbot`) already has chats and avatars the developer likes. Ask for the
  reference points at the start, and study the developer's existing apps before designing from
  scratch.
- **Product design is not the GUI framework.** What to learn from another app is how its
  screens are laid out, what they show and how they behave and move. Whether it is built with
  SolidJS, React or native views does not matter to the design.
- **Keep unapproved design out of the data model.** The bot picture became a `shape` column
  (migration 17) and its values changed twice with the designs, so older values now need a
  fallback. Put only settled concepts in the schema; a design experiment can live in the UI.

## Phone apps

- **Installing on an iPhone needs Xcode signed in to an Apple account.** `xcodebuild
  -allowProvisioningUpdates` registers identifiers and makes profiles only with an account in
  Xcode > Settings > Accounts; without one it fails with "No Accounts", even when old profiles
  from another app (OpenBot-NC's) are still on the Mac. The developer's team makes 7-day profiles
  without push, a free personal team: build with `scripts/ios-device.ts --no-push` (the app is
  then signed with the share extension's entitlements). Never sign OpenBot with another app's
  bundle id to reuse its profile: installing would replace that app on the phone.
- **Xcode's signing reads the App Group from the project, not from command-line settings.**
  `group.dev.openbot` is taken (group names are unique across all of Apple). Passing
  `OPENBOT_APP_GROUP=<team group>` to xcodebuild built entitlements with it, but provisioning still
  tried the project's value and made profiles with an empty group list ("doesn't match the
  entitlements file's value"); deleting the profiles did not help. With the group written into the
  project's settings (a local XcodeGen spec that includes project.yml), it registered at once. The
  group is a build setting (`OPENBOT_APP_GROUP`, read by the Swift code from Info.plist), set per
  team by `scripts/ios-device.ts`.

- **The Android app is only built in CI here** (no Android SDK locally: installing it means
  accepting Google's license for the developer). AGP 9 compiles Kotlin itself; do not add the
  Kotlin Android plugin. `androidx.core` 1.19 needs `compileSdk` 37 (the first CI build failed
  on that); read the Gradle output of the Mobile workflow after changing dependencies.
- **macOS runners can queue for a long time.** A Desktop or Mobile job that never got a runner
  shows as cancelled with no steps; rerun it (`gh run rerun <id> --failed`) instead of
  looking for a bug.

## Live view

- **"Waits for every one that is still going" looked at who was going at that moment.**
  The agent, leaving, waited for the Chromes that were ending when it began to leave. A
  start that it had let go of could still fail a moment later and only then end its
  Chrome: the agent said it was done with that Chrome still closing. And it queued the
  letting go of a held button without waiting for it, so an agent that left in the
  middle of a press left the button down (that one is older than this work). A second
  reader, asked once more after the rework, found both in the code that had passed
  twenty-three deliberate breaks: a break only removes what is there. "Every" over
  something that can still grow is a loop, not a list taken once.
- **A new rule turned an old, harmless hang into everyone's problem.** What is asked of
  a connection that is closed under the question may never come back. That was always
  so: a viewer who left at the wrong millisecond left their question hanging in the
  hidden Chrome's page, and nobody was there to mind. Then came "a page that does not
  answer a question is ended". The same hang would now have ended the video of everyone
  who watches that desktop. One run in four of the real-screen tests met it, by timing
  alone; the test now makes that moment on purpose, and a viewer who leaves is answered
  at once. When a new rule punishes something ("no answer: end it"), go through what
  already causes it innocently, before the rule is on.
- **How long a view waits and how long the work may take are two limits, and I had made
  them one.** To get the computer's own word to a view before the server stops waiting, I
  ended the hidden Chrome's start at 12 s. A start that needs 13 s on a computer that is
  slow just then would have been ended and begun anew at every try, for ever, where the
  old code let the next try find the same start further on. I had weighed exactly this
  and taken the simpler way; a reader who had not written it named the cost in one line.
  The view's question now gives up at 12 s and the start goes on. When a wait gets a
  limit, ask what becomes of the work that was waited for, and of whoever asks next.
- **"Told when it is over" hid half a minute.** A start that failed closed its Chrome and
  only then said so. A Chrome that answers nobody is ended by Playwright after 30 s (read
  in its code, not timed here), so the view would have heard at 42 s what it should hear
  at 12. The test stops that Chrome in its tracks (SIGSTOP) to meet it. Telling and
  cleaning up are done side by side, and whoever leaves waits for the cleaning.
- **A rule I made for one kind of screen broke the other, and a second reader saw it, not
  my tests.** The count of a video's pictures (none for 5 s: a lost connection) rests on
  "a screen that sits still keeps sending about one a second". True of a desktop, and of a
  bot's page while it is live. A bot's page that does not answer, or asks something,
  sends none on purpose and says so: there the count would have ended the view every six
  seconds, put "Connection lost" where "The page is not responding." belongs, and taken
  control from whoever had it. I had tried it in the desktop's dialog only. Code that
  both kinds of screen share is tried on both, in every state each can be in; and what a
  rule rests on is written beside it as a claim, to be checked state by state. The reader
  was asked before the install this time, so no person met it.
- **What ends a wait must not wait itself.** The view that found its picture frozen
  closed its connection to the server, and did the rest when the browser said that the
  connection was closed. With the network under both gone, nobody answers that goodbye,
  and the browser says "closed" only when it gives up waiting (how long that is in Chrome
  was not measured; the test stands in for it with a goodbye that is never answered).
  Whoever decides that something is over acts on it at once, and makes a late word from
  what it gave up count for nothing.
- **Three older tests failed, and they were right.** A page whose network changes connects
  anew, and the server goes on believing in its old connection for two minutes: held by
  that, its own owner was told "someone else is in control". My first mend let any
  connection of a sign-in take control from another of the same sign-in. Three tests
  failed that open two viewers with one sign-in and expect one at a time, which is what two
  windows of one browser are, and the app's main window beside a bot's own. I had made a
  rule for every window out of the fault of one page. What comes back is the same page, so
  the page says who it is, and only its own old connection is retired. When a fix makes
  older tests fail, they are read as the design speaking before any of them is changed.
- **What is ignored on purpose still has to be done somewhere.** The end of a computer's
  replaced socket is ignored, so that it cannot end the newer connection. Everything that
  hangs on a connection was ended only there: the old connection's views and waiting tools
  were therefore never ended at all. The same shape one file further: a view was stopped on
  the computer only when its last viewer left, and a view the server itself ends has no
  viewer left to leave. Where a clean-up is skipped for a good reason, the code says where
  it happens instead.
- **A count of failures that is put back at the first sign of life never counted.** The
  view's wait between tries doubled each time, and went back to the shortest whenever the
  server said "started". The server says that to every try, before the computer has said a
  word. So whatever failed after it was asked for every second and a half, for ever, and
  each asking started a program on the computer; the board said "less and less often". No
  test saw it: every stand-in computer answered at once or refused at once. What puts a
  count of failures back is the thing the person came for, here a picture, and nothing
  that happens before it.
- **A connection that stands says nothing about its pictures.** The view watched the
  connection's own state. When the way dies, Chrome needs half a minute to say so; when
  the other end's program stops sending, it never says so: a frozen picture, marked live.
  Now the pictures are counted as they are decoded (OpenBot-NC's idea), and five seconds
  without one is a lost connection. Two things had to hold first: a still screen keeps
  sending about a picture a second (measured on each system before), and a browser that
  does not count its pictures is never ended for it. In a test, a canvas sends a picture
  only when it is drawn on, so a stand-in can stop its pictures and leave the connection
  standing; and a page can be told that nobody looks at it.
- **A screen can be replaced under its capture, and every screen I had filmed stays.** On
  the developer's Mac mini, half a second after the capture began, another program made a
  screen of its own for a session of its own. The old screen was gone, macOS ended our
  capture with it, and the hidden Chrome stayed, with a capture that was over: it answered
  every later question with "the screen is not being taken", and each question kept it
  alive. A MacBook's screen, a laptop's and one in memory never go away, so no trial met
  it. Now that Chrome goes the moment its capture ends, and the next one films the screen
  that is there.
- **A fault said in the code's own words was final for the person.** A failed question for
  a desktop's video went to the view with the exception's text and without "asking again
  helps", so the view showed "Error: ..." and stopped. A bot's browser says "ask again"
  for every failed question. Where two parts do one job, put side by side what each says
  when it fails; and a failure that asking again mends has a type of its own
  (`VideoStopped`), so that nothing has to read a message to know.
- **A question on its way when its Chrome ends needs one answer, not two and not none.**
  Whoever watches is told by the computer; whoever is still asking is told by the end of
  their own question. Told both ways, a view would get "ask again" and then a final fault
  for the same video. The tests meet the moment on purpose (a question sent with the stop, an end
  placed between an answer and its arrival): three of eleven deliberate breaks passed
  until they did.
- **A view could wait for ever for a way that does not exist.** With addresses that are never
  answered, a browser's connection stays "checking": it did not say "failed" in a minute. The
  view sat at "Waiting for the first picture…", which the rule "a view never just waits"
  forbids, and no test had a computer that cannot be reached at all. Found when a test of the
  new check needed exactly that. The view now gives a way 15 s and then says that none was
  found. Every wait gets its own end; do not count on a library to report a failure.
- **Both sides must send, or the check says "no" where the video would say "yes".** A check
  in which only the app tries and the computer answers finds a way on one network, and none
  through two home routers, where the real video gets through because both of its ends send.
  The agent's end sends too, to every address the app named. Seen the other way round in a
  test: with the agent's addresses replaced by ones that lead nowhere, Chrome still connected,
  by the address the agent's own message had come from.
- **A lone first picture never arrives.** Written into a video the moment its connection
  stands, one picture did not show at the viewer in ten seconds, four times of four; a second
  one a little later brings it. On a page that sat still, the view stayed empty for two
  seconds, until the picture was shown again for another reason. I found it only because a
  safeguard ("the first picture needs no change of the page") had no test: the test I then
  wrote failed on correct-looking code. Now the first picture is shown four times in the
  first 700 ms (0.85 s to the first picture instead of 2.0). Once pictures flow, a single
  change does arrive by itself (56 ms). Measure the still case, not only the moving one: most
  pages sit still when a view opens.
- **Two words about one change, sent two ways, arrive in either order.** When a viewer moves
  to another tab, the server tells their device ("you are on this view now") and the computer
  says on the video's own connection ("your video shows this view now"). I wrote the view to
  take the computer's word only for the view the server had already named, and dropped it
  otherwise. With a computer next door and a server far away the computer's word is first,
  and the view would have said "Waiting for the first picture…" for good, with the picture
  right there. A page test met it by chance (a tab closing), not my reading of the code. Now
  either word is kept and they are compared whenever one arrives, and a test holds the
  server's word back on purpose. Whatever is told by two ways must work in both orders, and
  gets a test for the order that does not happen on one machine.
- **What I start must end with me, whatever ends me, and a stand-in ends faster than the real
  thing.** After a run of the whole chain with the real programs, `pgrep` still showed
  Sunshine and Moonlight Web: the agent had told them to stop and left 0.3 s later, and
  Sunshine takes two seconds. Had the agent been killed outright, nothing would have stopped
  them at all, and a program that can capture the screen would have run on with nobody
  knowing. Every test passed: the stand-ins end the moment they are asked. The agent now
  waits until both are gone, a watcher ends them if the agent dies, a stand-in can be told to
  take its time, and one test kills the agent without a word. After every run with real
  programs, look at what is still running.
- **A release sent with the goodbye can be dropped.** The server let go of a held button when
  its viewer left, then stopped the view; on the computer the release waited behind earlier
  input, and by its turn the view was gone. Whoever holds the state (here the computer) lets go
  itself when it ends, whatever else was sent.
- **"Take control" has to mean a screen you can use, not a list of supported gestures.** It
  sent a click when you clicked and nothing else of the mouse, so the first thing the
  developer needed it for, a puzzle whose pieces are dragged, could not be done ("in-control
  does not work!"). Forward what the hand does (pointer, press, release) and let the other
  side make clicks and drags of it. And use it for a real task before calling it done: a
  dropdown list was not even drawn, because a headless browser has no windows for it.

- **An approval is about the page when the action runs, not when it was asked.** A click was
  approved by the site of the bot's last result, and only then waited for the owner to give
  the browser back: the owner could have gone to a bank meanwhile, and the click ran there
  unasked. Another reviewer found it; my own review of the view looked at pictures and
  connections, not at what a take-over does to decisions made before it. When a person can
  change the state a decision was made on, decide after they are done, and drop what was
  known before.
- **One per computer is not one per bot.** Browser views were keyed by bot, and desktop views
  were written the same way, so two bots on one computer had two captures and two people "in
  control" of one mouse, and only the bot whose view was taken waited. Ask of every key: how
  many of this thing are there really?
- **Input is not only US keys.** The first take-over sent `keydown` characters and dropped
  anything with Alt, so "@" could not be typed on a German Mac, and no input method worked.
  Characters come from a text field (`input`, composition), keys from `keydown`; test with a
  layout that needs a modifier for a common character.

- **A stream that sends only changes needs an answer for "nothing changed".** Chrome's
  screencast sends a frame when the page repaints: a page that sits still sends one, a page
  whose script hangs sends none. The first live view passed every frame on and had no other
  word, so a browser that had died (see Bun; I first took it for a page frozen by a bank's
  slider puzzle) showed "Waiting for the first picture…" for ever, a second device joining a still page got nothing, and one lost frame or
  acknowledgement stopped the view for good. Whatever forwards changes must also: send the
  current state to whoever joins, tell "still" from "stuck" by asking, and treat every wait as
  something that ends in a picture or a reason.
- **A rule for `:hover` can outrank the rule for "chosen".** `button:hover:not(:disabled)`
  beat `button[aria-pressed="true"]`, so the chosen half of "Browser | Desktop" lost its light
  pill while the pointer was still on it, right after choosing it. Exclude the chosen state
  from the hover rule; a screenshot taken after a click shows it, one taken at rest does not.
- **`max-height: 100%` needs a parent with a definite height.** The view's picture sat in a
  grid with an automatic row, so in a wide window it filled the width and lost its bottom; no
  test noticed. Drawing the dialog on the canvas and putting the app beside it did.
- **Freeze a real page to test "not responding".** `page.evaluate` of a loop that spins for
  seven seconds blocks everything on the page; a `Runtime.evaluate` over DevTools then gets no
  answer until it ends, which is what the view asks every two seconds.

## Desktop app

- **One green run of a new test is not a pass, and a failed test must let go of the app.** The
  smoke test for a bot's own window passed, then failed on the next run: closing the window and
  asking the app which bot windows it has raced, and the test's probe asked a window that was
  already destroyed for its size (for a moment a closed window is still in the app's list). The
  test had thrown before it closed its Electron app, so the next test waited ten minutes for an
  app that could not start twice. A new test with the real app is run several times, anything
  that lists windows leaves out destroyed ones, and a test closes what it opened in `finally`.
- **A window that was never shown says it is visible.** Measured on Electron 45:
  `document.visibilityState` is "visible" with `show: false`, so an app started at login without
  its window counted the open chat as looked at and its bot's messages as read.
  `paintWhenInitiallyHidden: false` makes it "hidden" (`ready-to-show` then never comes).
  Playwright makes every page visible (focus emulation), so the smoke test asks over the
  debugging port instead. Asked to end with SIGTERM, the app run from source stays (also before
  this change): tests end it with SIGKILL.
- **What an effect clears was there for a moment.** The open chat's read mark is set after React
  has drawn, so a listener that acts at once on every state change (the tray) saw its new message
  as unread first. The store now says which chat is in view (`chatInView`).
- **A change only run on the Mac broke the app on Linux and Windows.** The tray's picture is made
  another way there: read from a path, an "@2x" file says half its size and gives its whole
  bitmap, so `createFromBitmap` threw before the window was made, and the app never opened one.
  58 commits were pushed at once, so nothing said so for days. Code for another system needs a
  test that runs here too (the smoke test builds that picture on every system), and CI needs a
  push to look.
- **An app opened from Finder has none of your PATH.** It gets `/usr/bin:/bin:/usr/sbin:/sbin`,
  so the agent inside the Mac app found no npx and reported no coding agents, on the developer's
  own Mac, since the app exists. Every check had been made from a terminal, or with the app
  started from one. The agent now asks a login shell (`login-path.ts`); to try something as
  Finder starts it, run it with `env -i HOME=$HOME PATH=/usr/bin:/bin:/usr/sbin:/sbin`.
  `Bun.which` looks in the PATH the process was started with unless given one.
- **"It can be started" is not "it works".** A coding agent counted as available when npx was
  there, though nobody was signed in. Agents can be asked (`auth/status` in ACP, or a session
  that is refused) without a prompt, so it costs nothing: ask before saying "ready".
- **A row that moves the window takes clicks from whatever lies over it.** macOS does not know
  what is on top: the Settings close button, over the chat's top row, worked only in its
  lowest 10 pixels ("sometimes I cannot close the page"). Anything that floats needs
  `no-drag`, and it must come after the row in the page (open dialogs always do): the last
  area at a point wins. Playwright's clicks skip macOS, so no test noticed;
  `test/window-drag.test.ts` now works out the areas as Electron does. To ask macOS itself,
  load a small native addon in a scratch Electron app and call `hitTest:` on the window's
  frame view: no pointer moves and no permission is needed (events posted from another
  process never arrived).
- **A bot's visible browser window takes focus.** The first plan made bots' Chrome a window
  whenever the computer had a desktop, so you could watch and take over. On macOS a new Chrome
  window comes to the front, so each time a bot started its browser (after a restart, or after
  30 idle minutes) it jumped over whatever the developer was doing; they called it an extremely
  big issue. Live view had long done the watching. Bots' browsers are headless now, sending the
  user agent of Chrome with a window. Anything an agent starts on a person's desktop must stay
  out of their way.
- **An app started with `open` from a terminal gets that terminal's environment.** Relaunched
  from a shell, the Mac app, its agent and every command a bot ran had the shell's variables,
  session tokens of the tool being worked in among them. Start it without them
  (`env -u NAME ... open OpenBot.app`), as Finder would.
- **`bun run dist` packs the computer agent; it does not build it.** electron-builder copies
  `dist/openbot-computer-<os>-<arch>` from the repository root, which only
  `bun scripts/build-computer.ts` makes. Every Mac rebuild for two days shipped the agent of
  30 Nov, so the Chrome sandbox fix was missing from the first rebuild. Build the agent first
  (and on the server, rebuild its downloads), then check the app's copy contains the change.
- **The smoke test runs whatever is in `apps/desktop/dist`.** `bun run test` used to start the
  smoke test without building, so it tested the main process from before the change and
  failed with the old tray menu. The script builds first now; after changing `src/` there,
  never trust a smoke run that did not build.

- **The design has no title bar; the desktop window must not add one.** The Mac app shipped
  with the system's white title bar above a dark page. On macOS the window uses
  `titleBarStyle: "hidden"` with the traffic lights in the sidebar's top row; the page gets
  `titlebar-hidden` from the bridge (`titleBar`), leaves room for the lights and marks its top
  rows as drag regions (`-webkit-app-region`, with `no-drag` on everything you can click).
- **A computer that connects while the page starts can show as offline.** The desktop app
  starts its agent and its page together. The page loaded the computers (the agent's hello had
  not arrived), then opened its live socket; the "online" event fell in between and nothing
  loaded the list again, so the developer's MacBook showed offline after two restarts while
  it was connected. Locally the gap is a few milliseconds and every test passed; against the
  faraway server it is a few hundred. The page now reloads computers and bots when its
  live socket first opens, and the smoke test checks the page after a restart, not only the
  API. When the page and the server disagree, ask both: `--remote-debugging-port` on the app
  and Playwright's `connectOverCDP` from node (not Bun) let you read the page's own requests.
- **Load first, subscribe second loses events.** Anything that reads a list over HTTP and then
  opens a socket for changes must read again once the socket is open (or subscribe first).

- **Electron menu items show a second line only on macOS 14.4 and later** (`sublabel`), and
  `type: "header"` needs macOS 14. Elsewhere the sublabel is simply not drawn, so the tray
  joins name and detail into one label there (`SUBLABELS` in main.ts). Check the platform
  notes in `electron.d.ts` before relying on a menu feature.
- **Opaque icons must be written without an alpha channel.** The App Store refuses an iPhone
  icon with one, and canvas and screenshot PNGs are RGBA. `scripts/app-icons.ts` encodes PNGs
  itself and writes RGB when every pixel is opaque.

- **Being a computer is the point of the desktop app, not an option.** It first shipped with
  "Let bots use this computer" off until you switched it on, so a signed-in desktop was not one
  of your computers; the developer called that a big mistake. Grok Bot lists every desktop with
  its own setting. Check how Grok Bot behaves before making a core feature opt-in.
- **Playwright cannot attach to Electron under Bun (1.3.11).** `_electron.launch` connects to
  Electron's Node inspector over a WebSocket, and under Bun that handshake fails with "unexpected
  response 101 Switching Protocols" (Playwright's browser launch works because it uses pipes).
  The smoke test runs with `node --test` and starts the OpenBot server as a Bun process.
- **Bun's bundler writes `__dirname` as the source folder's absolute path.** The bundled main
  process looked for its preload in `src/`, so the page had no bridge (and a packaged app would
  have broken the same way). Use `app.getAppPath()` for files of the app.
- **Electron 45 downloads its binary on first use**, not at install; CI runs
  `node node_modules/electron/install.js`. A test window that is never closed keeps the
  single-instance lock, and the next launch quits at once with exit code 0.

## Agent loop

- **A number that looks arbitrary can be someone's unit.** The developer wanted a bigger page for
  bots, because a wide site was cut off. 1280 × 800 was also the picture every model can take
  whole, and the unit bots point in: the tool's description says "screenshot pixels
  (1280x800)". Changing "just the page size" would have had every bot click a little beside its
  target on every site, with every test green. Reading the model makers' guides, asked for by
  the developer, showed it before any code changed. Before changing a constant, find who else
  counts in it, also in words (prompts, tool descriptions), and keep the two apart: the page is
  now 1440 × 900, the picture and the positions stay 1280 × 800.
- **Decide about what the action touches, and check it where it happens.** Clicks were allowed by
  the site of the bot's current tab, but a click can name another tab: "always on github.com" let
  a bot click on any site open beside it, unasked. The server now takes the site of the named
  tab, and the computer compares the page's site with the allowed one right before acting, which
  also covers a page that moved on while the card was open.
- **A feature that wakes several bots per message multiplies tokens.** Group chats sent each
  message to the addressed bots; each replayed its own long thread, saw the others' replies
  and could answer them (up to 12 replies per message). The developer removed them for the
  cost. Bots work together by one asking another (`ask_bot`), which runs only the bot needed.
- **Removing a feature: the type checker finds only part of it.** After deleting group chats,
  `tsc` reported 31 errors, but store queries, DTOs, live events, CSS rules, push choices,
  hooks only one handler used, docs and tests still compiled. Search for the feature's words,
  routes, thread prefixes and class names too.
- **A throwing ThreadHandler hook ends the run quietly.** Group chats' `onState` began calling
  the federation code, which built an address with `new URL(publicUrl)`; tests have no public
  URL, so it threw, and the bot stopped right after asking for approval (the approval card
  stayed, the bot showed as idle). Hooks must not throw: skip federation work when a chat has
  no other servers, and never parse an empty URL.

## Vault

- **Hide every vault value, not only the ones in the current call.** The end-to-end test wrote
  a value to a file with a placeholder, then read the file back: the read call had no
  placeholder, so nothing was hidden and the value reached the conversation. The server now
  hides all of the owner's values in every computer result; the computer still gets only the
  values of its own call.

## Tests

- **A file at the top of the repository that the agent imports was missing from the two
  places that copy only some files.** The agent reads `browser-runtime.lock.json`. The
  server's deploy archives a list of paths, and I added it there by hand on the first
  deploy and wrote it down; the Dockerfile copies a list of paths too, and nobody looked.
  The Docker build failed on the first CI run of main, thirty commits later ("Could not
  resolve"). When a new file outside `src` is imported, grep for every list that copies
  files (Dockerfile, deploy notes, workflows) in the same commit.
- **My own test helper made the real command see a browser that is not there.** So that
  page tests find a browser on the Linux test machine, I had put a two-line script named
  `chromium` on the path there. The installer, run for real on that machine, then found
  "an installed browser", brought none of its own into the matter, and said that nothing
  was missing: the new sentence did not come, and for a moment the change looked wrong.
  What is set up for tests on a machine is taken off the path before the product is run
  there as a person would run it.
- **A card was measured while its message changed hands, and I had called it chance.** A
  message on its way is drawn by one part of the page and, once the server has it, by
  another: the same card, another element. A test took the card's place right after
  sending. When the server's answer fell between two of its lines, the element it had
  found was gone and its place was nothing. Twice in seven full checks, never alone;
  after the first time I wrote "passes alone" and left it. Asked directly, the page said
  it at once (a DIV that is on its way, then a BUTTON that is stored). My first mend
  waited for "not on its way" and failed the very next full check: between the two there
  is a third state (the server has it, the bot has not read it), drawn by the first part
  still. I had mended from two states I knew of, without reading who draws what, when.
  What is replaced when something arrives is looked at after it arrived, by a locator
  that cannot mean the one before; and a test that fails once in a while gets its
  question asked the first time.
- **Two tests had never run on Linux, and both failed there every time.** The page tests
  need a browser, the Linux runs so far had only the one for the real screen, and CI has
  not run this branch. One wants more than 15 pictures a second of a page that keeps
  moving and gets 12 to 15 on a server with two cores: the machine. The other drags a box
  twice, and the second drag never ended. Timing was my first guess and a longer wait
  changed nothing; what the page itself got showed it: `dragstart` in place of `mouseup`.
  The first drag had selected text (the test's page did not prevent that), and a press on
  what is selected starts a drag of it on Linux, where on a Mac it starts a new
  selection. Chrome did what Chrome does there; the page now prevents it, as a real
  slider does. When a test fails on one system only, write down what the page received
  before guessing at time.
- **Each safeguard was asked: which test fails without you?** Before any was broken on
  purpose, three had no answer: a goodbye to a page that does not answer (without its
  limit that Chrome films on for nobody), the wait for a Chrome that ended by itself,
  and the limit on taking the screen (the test I had was of a stand-in browser that
  never speaks, which is another fault with another limit). Each got a test, the last
  with the real Chrome asked which screen to share and nobody answering. A fourth line
  (a page that "closes") went: nothing closes that page but its Chrome ending. The
  breaks then found one more that my asking had missed: a question that fails inside the
  page while its Chrome is fine (a garbled offer) was told in fixed words by code no test
  reached. Asking finds what I can think of; breaking finds the rest. Both, every time.
- **Build output beside the folder that is ignored failed the linter.** New apps were
  built into `apps/desktop/release.next`, as on earlier days, and the full check stopped
  at files inside them, eight minutes in. Build into `release/next`.
- **My new tests were slow only because they kept every viewer's page open.** After the
  third restart of the capture a question took 20 s. Timed alone, the same steps took a
  quarter of a second. The machine (1.7 GB, two cores) held 34 Chrome processes, one for
  each viewer the file had ever made, and was reclaiming memory all the time. A test
  closes a viewer's page when that video is over; and a step that is slow in a test is
  timed outside it before the product is blamed.
- **The same early read, twenty lines further down in the same test.** "A window's place
  is read once it has stopped moving" was mended for where a new window appears. Where it
  fills the screen, the test still read its place the moment its width was right, and
  failed two runs in seven on a busy machine (20 of 20 since). A fault mended in one
  place of a test is looked for in the rest of that test.
- **Eight of eleven "faults" of a driver were the trial script's.** On the Windows laptop the
  driver's trial said that clicks, drags, the wheel and typing did not arrive. Every place
  was off by another amount, which no single fault of a driver does. The script took places
  from what its page said, and a page counts in its own points: on a screen that shows text
  at 125 % those are not the pixels the driver counts. It now sends the pointer to two
  places and measures how the two measures stand (1.25 there, 1 on the other systems).
  When a trial fails, read the pattern of what it saw before blaming what it tries.
- **A result that could not be read looked like "nothing failed".** Two deliberate breaks
  of the typing came back with no line at all, three tries each. The broken code typed a
  character with the number zero, the test's log held that byte, and `grep` then says
  "binary file matches" and prints nothing. Run by hand, both breaks failed their test, as
  they should. A run that says nothing is not a pass: look at the log itself (`grep -a`).
- **A reproduction that waits at its top level hides what ends a program.** The agent died
  of an error nothing listened for. My first reproduction printed the same error and went
  on running, twice, also as a compiled program: its main part was still waiting for a
  sleep, and Bun then only writes such an error down. The real agent's start is long over
  when the error comes, and then it is ended. Reproduce a program's death in a program
  shaped like it: started, idle, kept alive by what it waits for; and look at how it ended
  (its exit code, not that of the last command in a pipe).
- **A test that failed before it ended its helper kept the whole run waiting for twelve
  minutes.** The new test starts a stand-in agent, looks, and kills it. With a safeguard
  broken on purpose it failed at the look, the kill never ran, and the stand-in, which had
  the tests' own output as its own, kept whoever read that output waiting for ever. The
  lesson is already in this file (Desktop app: "a failed test must let go of the app"), and
  I wrote the test without it. Whatever a test starts is ended in `finally`; and a run of
  deliberate breaks gets a time limit of its own.
- **A window's place, read the moment it has a frame, is not its place yet.** A window
  manager puts a window into a frame and then moves the frame where it belongs: two steps.
  A test that waited for the frame read "2" for a place that became 390, two runs in four,
  and only on a busy machine. Wait until it has stopped moving.
- **A copy for a remote run left out what the tests needed, without a word.** `rsync
  --exclude dist` left out every folder called dist, also inside the packages: tests failed
  with "Cannot find package". And a server with no `bun` on its PATH failed every test that
  starts one. Both looked like faults of the product for a moment. An exclude without a
  leading slash matches at any depth; and before reading failures of a remote run, ask
  whether that machine is the product's fault or the copy's.
- **A test passed alone and failed after another file, because the pointer is in the
  picture.** The desktop's video test looks at the colour of a place on the screen. The
  driver's test, run before it in the same go, had left the pointer exactly there, and the
  video shows the pointer. Run alone three times it passed; run as CI runs it, it failed
  three times of three. What a test reads from a shared screen is put in a known state by
  that test, the pointer too.
- **"No screen" is only true on my own machine.** A test asked what happens when no screen is
  named and left the name out, so the code took the one from the environment. On the Mac
  there is none and the test passed; on a Linux machine with a screen it connected. Found
  only because the file was also run where the real screen is. A test that means "none"
  says none, and a new test is run on each system it will run on.
- **A deliberate break that never reached the machine it was tried on "passed".** The Linux
  driver's tests need a real X screen, so each break was copied to a server with rsync and
  run there. Two of them changed no byte count ("down : up" to "up : down") in the same
  second as the copy before: rsync compares size and time, took the file for unchanged, and
  the unbroken code passed. Copy with `rsync -c` when the point is that the bytes changed.
  The same run found two waits no test needed. One was superfluous (the X server applies a
  changed key before the key that follows it); the other was needed, and showed only once
  the test's window was made as slow as a real program.
- **What the unit tests could not see, the run with the real agent showed in a second.** The
  browser's fetcher was tested from every side, and the few lines that wire it into the agent
  were not. They said: when its state changes, look again; and looking again fetches when
  there is no browser. A fetch that failed was therefore tried again at once, without end:
  against the makers' site that would have been a request a second for as long as the agent
  ran. The first end-to-end run counted three fetches where one was expected. Wiring is code
  too; whatever starts by itself gets a test that counts how often it started.
- **A check I wrote for links let the worst one through.** The unpacking refused a link that
  climbs out of its folder with "..", and took one that points at `/etc/passwd`: joined to
  the folder, an address from the top of the disk looks like one inside it. The test for it
  was one line in a list of refusals, and it was the line that failed. Paths from outside
  are resolved, never joined, before they are compared.
- **A check that passes when the thing it guards is taken out is no check, however right it
  reads.** Eight of 49 deliberate breaks of the browser's video passed every test. "The
  viewer holds nothing back" was measured on a page that sat still, where there is little to
  hold back; it needed a page that moves, and a steady stretch of it (0.5 ms with the
  setting, 21 to 46 without). "A place is said with its size" passed because the test's video
  was as big as the page, so the numbers were the same without the size. "Not renewed at
  once" looked at the same instant the code runs in. Two guards were not needed at all and
  went. And one break could not be told by any test in a hidden browser, which the code now
  says. Break every safeguard before believing a single assertion about it.
- **Counting after a step races with the step.** "After the tab switch, a new picture comes"
  took the count once the old picture was forgotten and waited for one more. The new tab's
  picture often came in the same instant, before the count: nothing more came, and the test
  failed two runs in five, in the middle of a run about something else. Ask for the order
  (a picture after the forgetting), not for a count taken at some moment.
- **A click in a test moves the pointer across whatever lies on the way.** "After giving
  control back, nothing more is sent" counted one packet too many: on its way to the "Give
  back" button Playwright's pointer crossed the picture, still in control, and that move
  arrived after the count was taken. Count after the state has changed and settled. In the
  same test two wheel steps were expected in one message; they are added up only when they
  come within a moment of each other, which a test cannot promise: add up what arrived.
- **A new requirement of a shared stand-in is found by the tests that share it.** A desktop
  is now shown only by a computer that says it has video. The stand-in computer of nine test
  files did not say so, and a test about switched-off parts waited for a desktop picture that
  can no longer come. The full check found it; `grep` for who uses a fixture would have found
  it sooner.
- **A helper that fails quietly turns "another user" into nobody.** The test that only a
  computer's owner gets a link signed up a second account for the stranger. Sign-up was
  closed after the first account, the helper returned an empty sign-in, and the "other user"
  was refused for not being signed in at all. The test passed with the owner check taken
  out. A helper that makes something checks that it was made.
- **"Nothing was asked" needs the reason nothing was asked.** To show that the hidden Chrome's
  page cannot ask anything from anywhere, a test let it fetch from a local test server and
  looked at what the server got: nothing, also with the guard removed, because Chrome itself
  asks before a page of another site may reach the local network. The test now looks at why
  the request failed (refused by the agent, `ERR_BLOCKED_BY_CLIENT`), which only the guard
  explains.
- **A flag both ends are given is a flag neither end is tested for.** "Use the relay only"
  went to the device and to the computer in the same test, and the device's alone was enough
  for the result. With the computer's ignored, everything passed. Each end gets a test where
  only it is told.
- **A test that waits can outlive what it tests.** The relay's tests shared one relay whose
  places lasted 0.4 s, so the test for places running out would be quick. "Data to another
  address is not handed on" waited half a second for nothing to arrive, by which time the
  place it sent to was gone: it passed with the check taken out. Breaking the check on purpose
  showed it. Only the test about time gets the short time, a "nothing arrives" is followed by
  something that does arrive, and each test has a relay of its own, so one that fails leaves
  nothing behind for the next (three unrelated tests had failed with it).
- **Chrome's `requestVideoFrameCallback` counts what a page paints, not what arrives.** In a
  headless test page it said 5 pictures a second while 30 were decoded, and saw 5 of 12 clicks.
  To measure video in a test, read the frames themselves (`MediaStreamTrackProcessor`) or the
  connection's own count (`framesDecoded`).
- **Made-up text shrinks to nothing on the way.** To weigh a page of 150 earlier messages on the
  slow link I filled a chat from a dozen words: 2 KB, where a page of the developer's real chats
  was 15 KB. That measured the test, not the app. Text for weighing is made of words that do not
  repeat (a small generator with a seed), and its weight is held against a real one: 21 KB, 2.8 s.
- **A check that cannot fail in the test's browser proves nothing.** "Nothing is selected after a
  right-click" passed with the rule taken out: headless Chrome selects nothing there anyway, the
  developer's Mac app selected the whole row. Found by taking the rule out on purpose. What a
  test browser does not do by itself is asked directly: the computed style, and selecting the row
  on purpose. The same run showed a line of mine that was not needed (menus already never move
  the window): it was removed.
- **A deliberate break "caught" by a test that fails anyway is not caught.** To save time I ran
  each break against one test by name. Three of those tests need what the tests before them
  leave behind (a section made in the first one), so alone they fail with or without the break.
  I had written "all thirteen caught". Run the unbroken code the same way first, or run the
  whole file; then the three were caught for real, each by the test that should.
  I did it again on 6 Dec (`-t "the view"` without the test before it that opens the tabs):
  four red tests that said nothing. A file whose tests build on each other is run whole.
- **A shell helper of mine did not run the tests it named.** `bun test $tests` in zsh passes
  "file -t name" as one word (the lesson about zsh further down), so three of eight deliberate
  breaks "passed" with no test run at all. The summary line was empty, which I nearly read as
  "nothing failed". A run counts only when it says how many tests passed.
- **A test that passes alone can fail in its file.** The slow-link test expected the request
  `before=171`: true when it ran alone, wrong after the tests before it had written messages
  (their numbers go on across bots). The full check said so, three minutes later. A new test is
  run with its whole file before it counts as passing, and it does not expect a number that
  depends on its neighbours.
- **Counting a class counts the decorations.** "No bubble is left after the chat was cleared"
  failed on correct code: an empty chat draws a sample bubble. Ask for the thing itself (the
  lines' text), not for a class other parts use too.
- **The browser's "offline" is not offline.** Playwright's `setOffline` stops the page's own
  requests; the live socket stays up and the service worker keeps its network, so a message
  "sent without a network" arrived on the server. Cut the network below the browser:
  `link.down()` of `test/slow-link.ts` refuses every connection.
- **A new bubble fades in: read its look after that.** Its opacity was 0 when the test looked at
  once, which read like "the message is invisible". Wait for the entrance, or watch every frame
  when the point is that nothing flickers.
- **A button under growing text is never "stable".** Playwright waits for an element to stop
  moving before it clicks; while a bot writes above it, the button moves with each word, and the
  click timed out. A person can press it; the test presses it as it is (`force`).
- **A size limit in a test breaks when the test file grows.** "A new message writes less than
  3000 characters" failed after three more tests were added: the session, written with it, lists
  every bot, and the file had more bots. The test now looks at what is written (two message
  records, and none of the chat's earlier messages), not at a number that depends on its
  neighbours.
- **`getByText` in a chat finds your own message too.** "/say w0 w1 w2" is on screen in your
  bubble and in the bot's answer; a strict locator fails on the two, and the failure looked like
  the feature was broken. Ask for the last one, and count them.
  I made the same mistake again on 5 Dec, in a new test file: read this list before writing a test.
- **Break each safeguard on purpose; a test must notice.** For the numbered list I took out one
  line at a time and ran the tests. Twice nothing failed. Once the test looked too late: a bot's
  words must stop being "so far" the moment they are a message, and that matters during a tool
  call, in the middle of a run, not after it. Once the safeguard was not needed: a second one
  covered the same hole, so the first was removed instead of tested. Code whose removal no test
  notices is untested or superfluous; find out which.
- **Words that stream are on screen before the message is.** A test waited for "Echo: two" to
  prove that a lost message was fetched again; the text was there at once, from the stream, and
  the test went on too early. Wait for what proves the behaviour (here the second connection),
  then for the text.
- **"Until the text shows" does not time the network when a copy is kept.** A start on a link
  with 0.6 s per round trip "took 0.7 s": the saved copy was on screen before anything was
  asked. To time what a start costs, wait until the link has carried nothing for two seconds
  (`settled` in `test/slow-link.test.ts`).
- **"It fails on the old code" needs the reason, not only the red.** To show the cause first, I ran
  the new tests against the old server: four failed, in two milliseconds each, because a helper
  called a method the old code did not have. Run with a stand-in for it, they failed for what they
  test: 135 KB for one screenshot, and a chat that did not open in ten seconds. Read why a test
  fails before calling it proof.
- **A test that opens the app's IndexedDB must not name its version.** `indexedDB.open(name, 1)`
  fails once the app has moved the store on; without a number it opens what is there.
- **Run the full check alone.** Run next to the desktop smoke test and screenshot scripts (Chrome
  and Electron each), `bun run check` took 48 minutes and failed four tests; alone it took under
  three minutes and passed. Its output was cut to the last lines, so the failures had to be found
  again file by file: save the whole output to a file.
- **`startApp` serves no web pages unless it is given `webRoutes()`.** A script that started a
  server to screenshot a page got "Not found" for every page. Pass
  `{ routes: await webRoutes() }` as the second argument, as `test/window-drag.test.ts` does.
- **"Cannot reproduce" in a short run says nothing about a process that runs for hours.** The
  browser outage (see Bun) passed every quick check: from source, with the packaged agent,
  with a copy of the bot's profile. It needed a minute of work first. Reproduce in the
  conditions of the failure: the packaged agent, kept busy, for minutes; and a change to
  how the agent starts or ends processes gets that run before the developer's app is
  relaunched with it.
- **Hooks have the same 5-second limit as tests.** Closing headless Chrome in a `bun test`
  `afterAll` sometimes took longer on CI runners and failed the run as "(unnamed)". Give slow
  hooks a timeout (`afterAll(fn, 15_000)`), and bound shutdown work in the code itself
  (`BrowserManager.closeAll` waits at most 3 seconds).
- **Never let a test reach the internet.** A provider test called `models.refresh()`, which
  asked api.openai.com for its model list; it passed for weeks and then timed out on a slow
  network. Point every provider in a test at the local fake server.
- **Xvfb resets when its last client disconnects.** Each `xdotool` call is a new client, so
  under a bare `xvfb-run` the pointer jumped back to the screen center after every command
  and the X11 test failed while the driver was fine. CI starts Xvfb with `-noreset`. A real
  desktop always has other clients, so this only affects tests.
- **Keep server state on the app, not in module variables.** The sign-in and enrollment rate
  limiter was a module-level map, so every test server in one `bun test` process shared it and
  the suite failed once enough tests enrolled computers. It now lives per app.
- **`describe()` bodies run before `beforeAll`.** A provider or client built at describe level
  sees fixtures that do not exist yet. Start shared fake servers at module load
  (`test/providers.test.ts`).
- **zsh does not word-split unquoted variables.** `set -- $IDS` in a zsh script gives one
  argument. Write seeding and smoke-test scripts in TypeScript, not shell.

## Web UI

- **Dots at the end of a name that fits.** To let the computer's name shorten in a narrow window I
  gave its chip `text-overflow: ellipsis`. It then read "mac-m…" with room to spare: a box that
  takes its width from its text and also clips it differs from that text by a fraction of a
  pixel. The text goes into a span of its own inside the box, which shrinks only when the row
  does. And a row that may shrink says which part gives way first: mine shortened the bot's own
  name to "O…" before anything else, and squeezed the picker's arrow.
- **The same thing drawn by two parts of the page blinks when it changes hands.** A message on
  its way was drawn at the end of the chat; once stored, the list of messages drew it, as a new
  element, with the fade every new bubble has. It went out and came in again, which no board
  shows. A test now looks at the bubble at every frame from pressing Send to the answer: always
  one, lighter and then full. What moves from one list to another keeps its key where it can,
  and where it cannot, it must not play its entrance twice.
- **A retry must say what it is about.** "Stop the bot", sent again after a lost answer, would
  have stopped whatever the bot was doing by then: the next message's work. The same for a
  message sent twice. Whatever is sent until it arrives names its target (the run's id, the
  message's own id), so arriving late or twice changes nothing.
- **What is on its way into the copy is not in the copy yet.** Writes are gathered for a moment
  and saved together. A chat opened in that moment, read from the copy, lacked the message that
  had just arrived, and nothing would have fetched it: the copy counted as whole. What is read
  from a store is put together with what waits to be written to it, and with what arrives while
  it is read (`readCopy`). Found by a test that opens the chat right after the message.
- **Clearing and adding in one write need an order.** A message, the clearing of its chat and a
  new message can fall into one write: the first message must not come back. Whatever empties
  something also takes out what was waiting to go into it (`emptyCopy`).
- **A state that only lives in memory is not in the list of changes after a restart of the app.**
  The copy is saved with bots shown as working; started again, the app goes on from its number,
  and nothing after that number says that a bot still works. The board had it: "right after
  connecting, the app is told what is going on now: which bots work". I had left it out of the
  first step because the changes covered it while the app stayed open. Read the board again when
  the next step changes what an earlier one relied on.
- **Asking for everything again hides every change that is never told.** Until the numbered list,
  an app asked for all its lists after each reconnect and whenever "bots changed". Taking that
  away showed what it had been mending: a message that came live while a chat's first page was on
  its way was dropped (shown by a test on the old code), a site allowed "always" changed a bot
  without a word to the apps, a cleared chat kept its last words in the sidebar, and bots shown as
  working stayed so after the server started again. Before removing a refresh, list what only the
  refresh brought, and give each a change of its own (or a fresh copy, as after a restart).
- **"Not known yet" is not "none".** The app learns each chat's newest message from its fresh
  copy. Before the copy came, the empty list read as "the server has no messages here: the chat
  was cleared", and every open chat was asked for twice at each start. `test/pwa.test.ts` counts
  the requests of a reopened chat and said so. What is not known yet gets a state of its own
  (`null`), never the empty value.
- **A change is also what the app sends itself.** Showing a chat marks it read, and the read mark
  is a change with a number like any other. A check like "was this page made before or after my
  place in the list?" would have said "before" at nearly every start. Compare the thing itself
  (the chat's newest message), not the count of everything.
- **A limit said in one place and enforced in another is two limits.** The composer took a text
  file up to "200 KB at most" and pasted it into the words; the server refused words over 100,000
  characters, so a file between the two was accepted, then answered with the raw text of a failed
  check ("Too big: expected string to have <=100000 characters"). Nobody had ever sent one in a
  test. Found only by measuring what a file costs on the slow link, with files of three sizes.
  A limit lives in one place both sides read (`shared/message-files.ts`), and a test sends
  exactly the limit and one more.
- **What a message remembers about its input is sent to the apps too.** Input waits with its
  pictures in `meta`, and the stored message keeps `meta` without them. Files added the same way
  would have gone out whole in the waiting list and in every message's `meta`, beside the link
  that was meant to replace them. Strip from `meta` whatever became a block: with that line taken
  out, a page and the live events were 152 KB again, and the tests that weigh them said so.
- **A list is as heavy as its heaviest field.** A page of messages carried every screenshot inside
  it as base64: six made 600 KB, the developer's chats 3 MB, six minutes on their link, and that
  for a list of steps that are folded. The live socket sent each screenshot too, with "Stopped."
  waiting behind it. Measured through `test/slow-link.ts`; nothing on localhost showed it. Heavy
  things get an address of their own, and lists and events carry where they are, how big and what
  shape (`shared/message-pictures.ts`). Weigh a list with real content before it ships.
- **A slow download holds a connection, and a browser has six.** Pictures are fetched two at a
  time for that reason: on a slow link each takes a minute, and six of them would leave no
  connection for Stop, Allow or a message, the same waiting-behind as before in another place.
- **A repair that threw the saved copy away made people wait for the network.** To mend chats
  that already had a hole, copies saved before the sync fix were ignored, so a chat showed
  "Loading…" until the server's newest page came; over the slow relay that page (full of
  screenshots) took long, and the developer asked why they had to wait with the history on their
  Mac. On a slow link the copy is the whole point: an old copy now shows at once and the newest page
  replaces it when it comes (`test/chat-sync.test.ts` holds the server back to show it). Try
  every change that touches the copy with a slow server.
- **One lost request left "You're offline" on screen.** Any request that did not reach the server
  set the note, and only the live socket opening again cleared it, so on a lossy link it stayed
  up while messages kept arriving live. It now follows the live socket alone
  (`test/chat-sync.test.ts`). And my first test for it waited for the note to appear first: it
  had written the bug down as a step, so the fix failed it. A test for a fix asserts what people
  should see, and is checked to fail on the old code and pass on the new.
- **A live message made a chat skip the messages it had missed.** A chat caught up by asking for
  everything after its newest message, and a message that arrived live counted as that. On a slow
  link the live socket came back, "Stopped." arrived live, and only then did the catch-up ask:
  for messages after "Stopped.", so the five before it never came, and the saved copy kept the
  hole. A chat now catches up from `upTo`, the newest message it fetched from the server
  (`src/web/sync.ts`). The cause was shown by a test that cuts the socket and holds the page's
  lists back (`test/chat-sync.test.ts`) before anything was changed; it failed on the old code.
- **The app was never tried on a slow link.** Tailscale lost its direct path and relayed the
  developer's MacBook through a faraway relay, about 570 ms per round trip; the second Mac was
  relayed too. A 2 KB page then took 9 s and the window stayed blank meanwhile, the live socket
  dropped, Stop showed nothing while its request was on the way (the server had stopped the bot),
  "You're offline" stayed on screen while live messages still arrived, and a chat kept a hole
  where messages had been missed. Every test runs on localhost. Try the app on a slow, lossy link
  (a throttled network) before calling it stable; whatever waits on the network must show that it
  waits, and say when it gave up.
- **A page that returns early leaves out what comes after it.** The server console had sixteen
  places that report an error with `toast()` and showed none of them: the pop-up is drawn at the
  end of the app's page, and the console returns before that. Its tests only ever succeeded.
- **A link to a `data:` address opens a blank page.** Browsers refuse to open one as a page, and
  the Mac app opens only http links, so a click on a picture in a chat showed nothing at all.
  The thumbnail looked right and nothing ever clicked it. What you can click needs a test that
  clicks it; pictures open in `PictureView.tsx`, and long ones are saved through a blob.
- **A tap right after a swipe can be swallowed, but not on a Mac.** Chrome takes a swipe for a glide
  and the next tap for stopping it, on Android, Windows and Linux (`fling_touchscreen_tap_suppression`
  in its source); the Mac's Chrome does not, so the test passed here every time and failed in CI
  every time. A page that handles a swipe itself says so with `preventDefault` in a `touchmove`
  listener that is not passive (React's own are).
- **Taking an open dialog out of the page loses the keyboard's place.** Only the dialog's own
  `close()` gives the focus back to what opened it; a close button that just unmounts the
  component leaves it on the page. Close it, and unmount in `onClose`.
- **Playwright measures what is not to be seen.** `boundingBox` gives the size of an element with
  `visibility: hidden`: a test took the place of a picture before it was shown, clicked there and
  hit nothing, one run in two. Ask `isVisible()` first. A rounded corner is not clickable either.
- **Closing a dialog inside a dialog closed both.** React passes `close` (and `cancel`) on to the
  components around, unlike the browser: Escape in "Add an agent" also closed Settings, and "Add
  a computer" there had done so since it exists. Check `e.target` in a dialog's `onClose`.
- **An answer can be older than an event that came before it.** Opening the agents' view asked
  for the list; the live socket told a step while the answer was on its way, and the answer, put
  together just before, then took the step away again until the next event. Reading again after
  subscribing is not enough: what was heard since the question was sent must win over the answer.
- **Tests on localhost miss what breaks on plain HTTP.** Browsers count localhost as a secure
  context, so every test passed while adding a file on the developer's server
  (`http://<its private IP>:8080`) failed with "crypto.randomUUID is not a function", and copy
  buttons silently did nothing (no `navigator.clipboard`). To try a page as people get it,
  serve it on the Mac's own Tailscale address, not 127.0.0.1. The copy fallback's hidden field
  must sit inside an open modal `<dialog>`: everything outside it is inert and cannot take focus.
- **Read state on the device came back on every reload.** Read marks lived in each browser's
  localStorage, stamped with that device's clock: reading a bot in the Mac app did not clear it
  in Chrome, and a clock behind the server's kept replies "newer" than the mark. The developer
  called it critical. Anything a person expects to follow them (read marks, settings) belongs on
  the server, and comparisons use server times only.
- **A second rule for the same selector further down the stylesheet silently wins.** An old
  `a.button` (inline-block) in the templates section pushed the console's button labels to the
  top, an old `.invitations li` kept the cobalt invitation boxes, and the console's `.facts`
  grid replaced the definition lists in Settings. `test/styles.test.ts` now fails when a
  selector has two top-level rules; extend the existing rule, or give a new element its own
  class.

- **Short class names collide across the stylesheet.** The sidebar's account row was `.me`,
  and your chat bubbles are `.bubble.me`, so every bubble became a flex row (a "Request from"
  label sat beside its text). Give layout classes specific names (`.me-row`), and when an
  element looks wrong, read its computed style before hunting through the CSS.
- **A delayed save can outlive the delete it races.** Signing out cleared the saved history, but
  emptying the lists in the same step scheduled one more debounced write of the bot-list
  snapshot, which landed after the clear and left the signed-out user's data behind. Empty the
  state first, then cancel pending writes and clear; a delayed write checks it is still for the
  signed-in user.
- **Bots first; computers stay behind the bot.** The first UI grouped the sidebar by computer,
  had a Computers page and asked for a computer before a bot, because many computers is
  OpenBot's difference. The developer pointed at Grok Bot, where the sidebar lists only bots and
  the computer sits behind them. Keep the difference in the data model, not in the navigation.
- **Do not reuse a state class as a component class.** The tool card's state class `approval`
  also styled the approval button bar, so the whole card turned into a bar. State classes on
  `.tool` (`running`, `failed`, `approval`) must not match any standalone component class.
- **Bun's HTML bundle URLs depended on the working folder (Bun 1.3.11; fixed by 1.4.5).**
  Started from some other folder, the server served `/../../<that folder>/chunk-….js`, which
  404s and leaves a blank page. `serve` changed to the project folder before Bun bundled;
  under 1.4.5 the URLs are `/chunk-….js` from any folder, and it no longer does.
- **The server bundles the UI once at startup** (`development: false`). Restart it after
  changing files in `src/web/`, or run `bun run dev`.
- **Dark mode needs separate accent tokens for fills and for text.** A cobalt light enough
  for links on a dark background is too light under white button text (`--cobalt` vs
  `--cobalt-fill`).

## Git

- **`git commit -m "<long body>"` makes one unwrapped line.** Two plan commits went out with
  300-character body lines. Write the message to a file, wrap it at 72 characters, and commit
  with `git commit -F`; `scripts/check-commits.ts` and CI check it.

## Tooling

- **TypeScript 7 is the native compiler.** `typescript-eslint` depends on the old TypeScript
  API, so the linter is Biome (`biome.json`), not ESLint.
- **`bun test` fails when there are no test files.** The `test` script passes
  `--pass-with-no-tests`.

## Libraries

- **Playwright does not end a browser that does not answer, and waits three minutes for
  one to start** (playwright-core as pinned, under Bun 1.4.5, 8 Dec 2026). A browser that
  was started and never said a word: `launch` gives up after `timeout` (180 s unless
  told), and the process runs on. It goes only when our own program ends, which is when
  Playwright ends what it started. `browser.close()` asks the browser to close, waits,
  and ends it outright only after 30 s (read in its code). So the limit of 20 s on
  "taking the screen" had bounded only the last step: a browser that never spoke was
  waited for three minutes, with the view long gone. The
  process's number is in the fault's own words (`<launched> pid=`), and a child started
  this way is a group of its own, which Bun can end (`process.kill(-pid)`, tried on a Mac
  and on Linux).
- **On Ubuntu 24.04 the browser OpenBot brings does not start for a normal user** (a
  server, 8 Dec 2026): "No usable sandbox". The system forbids a sandbox of its own to
  programs outside its packages. An installed Chrome has the system's leave; Chrome for
  Testing, unpacked into a folder, has not. As root it runs (without its sandbox, as
  everywhere). `install-packages` still ended with "Bots here have a screen and a
  browser": it asks whether the libraries are there, not whether the browser starts.
  Found because the Linux tests moved to such a machine; not mended, it needs a decision.
- **macOS ends a screen capture when its display goes away, and its own log says so to the
  millisecond** (macOS 27 on a Mac mini without a monitor, 7 Dec 2026). A program made a
  virtual display there; it took the place of the screen that was (the display's number
  went from 100 to 101), and 16 ms later the capture of the old one was stopped
  ("Stopping stream due to stream frameStatus=7"). In Chrome the capture's track is then
  "ended", for good. Read with `log show --start ... --end ... --style compact
  --predicate 'process == "replayd" OR processID == <the hidden Chrome's>'`: every start
  and stop of a capture and why; WindowServer's lines say when a display was made or
  removed, and by which program. A time with parts of a second makes `log show` print
  nothing at all. Not tried yet: our own new capture right after such a change, on a Mac.
- **Windows gives a program a made-up screen unless the program says it counts real
  pixels** (Windows 11 on a laptop of 1920 x 1200 that shows text at 125 %, 7 Dec 2026).
  Asked for the screen's size, PowerShell and a plain C# program were told 1536 x 960; a
  program that calls `SetProcessDPIAware` first is told 1920 x 1200. The driver's helper
  did not: its capture of "the whole screen" was the top left 1536 x 960 of the real
  pixels, which a bot was then shown as the whole. Seen by putting the bot's picture
  beside the desktop's video: the clock in the middle of the lock screen sat at 62 % of the
  picture's width. The video had been asked for at the made-up size too, and came smaller
  than the screen. Asking the graphics card instead would have failed on this laptop: its
  first card is a virtual one with no size. The driver had "worked" since it exists, on
  no Windows computer anyone had looked at. Also measured there, through the real agent:
  first picture of the desktop 2.3 to 3.3 s after the click; a bot's picture 1.5 s; a
  bot's browser as video 3.1 s; with the agent ended
  outright, both hidden browsers were gone within 6 s. A locked laptop shows its lock
  screen in the video and in a bot's picture, and takes no mouse or keyboard from a program.
  The wheel, measured in Chrome there: one notch scrolls 100 of a page's points (the code
  assumed 60, so a viewer's wheel turned too far). One message that says five notches
  scrolled 300 points, a page of the box, where five messages scrolled 500. And five
  messages with no time between them were taken as one by a page that listens to the
  wheel; 10 ms apart nearly all arrived, 20 ms apart all, in four kinds of page.
- **Mouse wheel and typing on Linux, as measured in Chrome** (Chrome for Testing 158 with
  GTK, on a screen in memory with Openbox, 7 Dec 2026).
  - One notch scrolls 120 of a page's points. Notches sent with no time between them were
    taken as one, in some runs and not in others (five moved 110 or 590 in a box 110 high;
    ten moved 380 in one 380 high): 10 ms apart one of 96 was still lost, 20 ms apart none,
    in five kinds of page.
  - Typing a text of 36 characters, 29 of them different ones the layout has no key for:
    with one key lent again for each character and pressed at once, 13 of 20 arrived whole
    (870 ms a text; "气气" for "气很", "ß吃" for "你吃"). With 10 ms between lending and the
    press 20 of 20, at 1160 ms. With a key for each character, 19 at a time: no pause 57
    of 60 (wrong at the place where keys are lent a second time), 25 ms after lending and
    before lending anew 60 of 60, at 446 ms a text. Chrome keeps what keys make and reads a
    change a moment after it is told; a plain X program looks a key up when it gets to it,
    which may be after the key was lent to another character. Both have to be right.
- **The wheel on a Mac, as measured** (the developer's MacBook, Chrome, 7 Dec 2026): one
  notch scrolls 40 of a page's points. Five notches said in one event moved 95, a page of
  the trial's low box; sent one an event, 20 ms apart, they moved about five times one. It
  is Chrome that cuts one event to a page, the same on Windows (above).
- **A screen in memory for a Linux server, as built** (Ubuntu 22.04, 2 cores, 7 Dec 2026).
  - Xvfb told `-displayfd` picks a free number itself and says it when it can be connected
    to: 1.4 s the first time, 0.15 to 0.3 s after. With `-auth` and a file of one entry for "any
    address, any number", a client without the password is refused ("Authorization
    required"), and Chrome and the agent's own client both read that file. Openbox is there
    65 ms after its start (the screen then names its window manager). Together about 80 MB.
  - Openbox given its own settings file has no mouse bindings at all unless the file has
    them: a title that cannot be dragged. Chrome draws its own title bar and takes no frame.
  - `-noreset` (keep the screen's state when its last client leaves) was not needed: with a
    window manager on it the screen always has a client. Taken out, no test failed, and
    twenty other breaks of the same file each failed one.
  - A bare server has three font families, none for Chinese, Japanese or Korean: such a
    page is rows of empty boxes, in a bot's screenshot and in the view alike.
  - Chrome for Testing brings its makers' list of packages. On the bare server the
    installer named 20 packages and the system added 99 with what those need.
  - Seen through the real app: first picture 2.3 to 2.8 s after the click, 50 frames a
    second at 1280 × 800; when the screen was ended under a viewer, the view said so after
    0.5 s and was live again by itself after 3.8 s.
  - The agent's 113 MB came over a poor link in 100 s once and broke off twice: the
    installer's download cannot go on where it stopped. Not changed; said to the developer.
- **A Chrome without GTK types by an English keyboard, whatever the screen says** (Chrome
  for Testing 158 unpacked on a server, 7 Dec 2026). A character the layout has no key for
  is typed by lending a key that character for a moment. Chrome with no GTK library on the
  system ignores that: its own table says what each key makes (the Q key lent "ü" typed
  "q"; a key with no place on a keyboard typed nothing), and xdotool fails the same way.
  With GTK there, which its makers list and every installed Chrome has, the same Chrome
  reads the lent key and "Grüße 中文 😀" arrives, in every one of seventeen tries. So the makers' whole
  list is installed, not only what the loader misses: Chrome starts without GTK and is then
  another program.
- **A hidden Chrome that takes a desktop and sends it as video, on three systems** (Chrome
  158, 6 Dec 2026; `getDisplayMedia`, started through the agent's own line to it).
  - Measured, 60 asked: a MacBook 50 to 55 frames a second (H.264 from its graphics card at
    a tenth to a fifth of a core, AV1 at a fifth; the card's H.264 shows its first picture
    two seconds later than the others); Windows 11 on Intel graphics 28 with something
    moving and 1 when nothing moves (Windows gives a frame only on change), H.264 from the
    card; a Linux server with two cores and no card 27 to 29 at 30 asked, VP8 the cheapest.
    At a Retina screen's full 3024 pixels a Mac gave 40; at 1920 over 50. Asked for no size,
    the capture is 800 wide. The pointer is in the video.
  - Chrome asks a person which screen to share. `--auto-select-desktop-capture-source`
    answers for them by the screen's name, and the name is translated: told to speak
    Chinese, the same Chrome never answered. `--lang` sets the language on Windows and
    Linux, not on a Mac, where a program takes it from two words at the end of its start
    line (`-AppleLanguages (en)`). Playwright refuses such words ("Arguments can not specify
    page to be opened"), and a headless Chrome given them beside a page says "Multiple
    targets are not supported": a small script adds them. "creen" is in both English names.
  - `--use-fake-ui-for-media-stream` needs no name, but on Windows it left the pointer out
    and on a Mac it failed ("Could not start video source"). The older way of asking
    (`chromeMediaSource: "screen"`) never answers any more.
  - On an X screen where no program has ever used the names Chrome asks its windows about
    (a new Xvfb), Chrome ends with "BadAtom" at the first unknown one. It had worked in the
    trial only because other programs had run on that screen before. Shown by making the
    names known one group at a time; the agent now says them first.
  - A program started over SSH cannot see the screen: on a Mac it has no Screen Recording
    permission and the request never answers; on Windows it runs in a session of its own,
    and has to be started in the signed-in person's (a one-time task with `/IT`).
- **Sending mouse and keyboard on a Mac, as measured** (two builds of the same helper side
  by side on a test window, each twice, 6 Dec 2026). OpenBot's helper had been started anew
  for every action since it exists, and three things never worked on a real Mac:
  - A program that posts an event and ends at once loses it: a shortcut (Cmd+A) and Delete
    never arrived; the same helper kept alive 150 ms more delivered both. Clicks and text
    had arrived only because the helper happened to wait a little after them.
  - The wheel turns where the pointer was, not where it was just sent: the move before it
    is applied a moment later. Told its own place (`location`), the wheel turns there.
  - A modifier let go with its own mark still on the event reads as pressed again: of Shift
    held and let go, a page saw "down, down". Without the mark: "down, up".
  A page is told of the pointer once a frame, so three moves sent in one instant arrive as
  one; that is the browser, not the helper. Now the helper stays running, and one trial
  script tries all eleven kinds of input on a real window: all arrived.
- **The X server's protocol, spoken by the agent itself** (tried on a real Xvfb, 6 Dec
  2026). A few hundred lines replace xdotool and ImageMagick: a picture of a 1280 × 800
  screen is read in 30 to 60 ms and written as PNG in 10, a pointer move takes 0.3 ms
  (xdotool: 9 ms a call). The greeting's answer says how long it is in its own header, not
  like later answers. XTEST's "pointer" message means "by this much" when its detail byte
  is 1 and "to this place" when it is 0. A window with no window manager around gets the
  keyboard when the pointer is over it, which is how the test reads keys back.
- **A Linux server without a monitor, as measured** (Ubuntu 22.04, 2 cores, no graphics
  card, 6 Dec 2026; a virtual screen from Xvfb, 1440 × 900; watched from a Mac on the same
  private network). Xvfb alone is 37 packages. Three ways were put side by side:
  - Sunshine and Moonlight Web as their makers publish them, through OpenBot's own starter.
    Sunshine has no build that runs anywhere, only packages per distribution; its package
    wants Qt, PipeWire, PulseAudio and more (50 packages beyond Xvfb's), and its install
    script loads a kernel module and gives the program a capability. On a server it hangs at
    its tray icon until `system_tray = disabled`. It then shows the virtual screen
    (`capture = x11`, `encoder = software`), at 10 to 20 pictures a second with both cores
    busy: asked for 60 it gave 11 (Sunshine 143 % of 200, Xvfb 37 %), asked for 30 it gave
    17, at 960 × 600 it gave 22, and one stream died under the load. Its mouse and keyboard
    never reach the screen: Xvfb reads no input devices, and that is where Sunshine sends.
  - A hidden Chrome on the server that takes the X screen itself (`getDisplayMedia`, with
    `--auto-select-desktop-capture-source`), encodes and sends: 29 pictures a second still
    and 27 with a window moving, Chrome at 56 to 66 % and Xvfb at 13 to 18 %; first picture
    0.1 s after the connection. VP8 was the cheapest (H.264 and AV1 took up to 120 %); asked
    for 60 it gave 32 to 40. About 250 MB of memory. Without a size asked for, the capture
    is 800 wide, the hidden browser's own window.
  - Input by XTest (xdotool as a stand-in): move, press, move, release, a key with Shift
    held, and text with "ü" and "中" all arrived, 9 ms a call.
- **Chrome for Testing on a bare Linux server** (the pinned build, same server): OpenBot's
  own unpacking took 5.3 s. It did not start: such a server lacks libraries it needs (with
  Xvfb's and Sunshine's packages there, still ATK, Cairo, Pango, Xdamage and AT-SPI: 11
  packages). As root it refuses its sandbox and starts only without it; then a first page
  takes 3.4 s. So "OpenBot brings a browser" still needs the system's packages on Linux.
- **`cua-driver` 0.69.1 as measured on a Mac** (6 Dec 2026; a small window of the trial's own
  wrote down what arrived). Started the way an app embeds it (`serve --embedded --socket`),
  it is up in 66 ms, answers a small call in 0.1 ms, and macOS counts its permissions as the
  starting app's. On the whole screen ("desktop" scope) click, double and triple click
  (`count`), right click (`button`), a click with Shift, drag, scroll, keys, shortcuts and
  text ("Grüße @ 中文 😀") all arrived. It has no tool that presses a button and releases it
  later, and none that holds a key. A picture of the screen takes 1.1 s (OpenBot's own way:
  0.2 s). Positions count in the pixels of its newest capture, so two captures of different
  sizes change what a number means. Scrolling moves 10 px a line. Its memory went from 27 to
  140 MB with captures; it is 54 MB on disk. A socket path must be shorter than 104 bytes.
- **OpenBot's own Mac driver, in the same trial:** clicks, drag, press and release, and text
  arrived; a shortcut (Cmd+A), Delete and a scroll did not, and of a key held and let go only
  the press was seen. Seen once; the cause is not shown. (Its helper posts its events and
  ends at once; clicks and text wait a moment before that, keys and scroll do not.)
- **Chrome for Testing, fetched and used as a bot's browser** (158.0.8127.107 on the
  developer's Mac, 6 Dec 2026): 200 MB, fetched, hashed and unpacked by the agent's own code
  in 11 s; a bot's first page 3.5 s after that, from nothing. Its makers publish builds for
  all five systems OpenBot runs on (Linux on ARM too), and an MD5 but no hash one could pin,
  so each is fetched once and hashed here. To a site it says "Chrome/158" like any Chrome,
  but its brands say "Chromium", where an installed Chrome says "Google Chrome". Its Mac
  archive is full of links (an app bundle), which is why the unpacking has to make them.
- **Speaking to a relay over TCP, as the real ones do it** (6 Dec 2026). Chrome 158 does, and
  takes a place from each address its computer has (five places for one viewer and one bot's
  browser on the developer's Mac, where I had counted on two: a view's room went from 8 to
  32). Moonlight Web v3.0.2 does not: with only the relay's TCP port, no picture came. It
  takes the TCP entry in its list without complaint, and a view that comes over TCP meets it
  in the relay over UDP (60 pictures a second). And on a TCP port anything may arrive: a web
  request sent there starts with "GE", which reads as data on channel 0x4745 with 21 KB to
  follow, and the connection sat waiting for them. A length is believed only of what can be
  a message (the protocol's mark, a channel that side has bound). My own limit "no message
  is longer than this" could never be reached with two bytes of length: a test that sent
  the longest length showed it, and the limit went. And "a slow side never gets half a
  message" passed with the half-message code taken out: the test's messages were small and
  none was ever cut. With messages of 8 KB one is, every run.
- **Chrome sending video to Chrome, as measured** (Chrome 158 on the developer's Mac, a page
  of text 1440 × 900 that changes 60 times a second, made into video by the same hidden
  Chrome that shows it; 6 Dec 2026). It works: 59 pictures a second arrive, none dropped. Four
  things were not as I assumed:
  - The receiving Chrome holds every picture back to smooth them, about 70 ms, also with
    `jitterBufferTarget = 0`: from a click to the changed picture 130 ms. Only the sender can
    turn that off (it marks its video "show at once"), and Chrome's sender does so only when
    started with `--force-fieldtrials=WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/`. Then
    2 ms of waiting and 33 ms from the click. (Moonlight Web's sender marks its video itself,
    which is why a desktop never showed this.)
  - A sender starts at 300 kbit/s until it has measured the way. The first picture of a page
    of text is some 100 KB: it took 2.5 s to arrive, on a computer with several addresses,
    where the measuring kept starting over. `x-google-start-bitrate=2000` in the words of
    each video codec, written into the offer the sender is given: 0.5 s.
  - Which codec a sender uses is not set with `setCodecPreferences` on the answering side
    (nothing changed); `sender.setParameters` with `encodings[0].codec` does it. AV1 needed
    0.48 Mbit/s where VP8 needed 1.2, with the same delay and the same work.
  - A page gets one hidden name for the address its traffic leaves by; one that may use the
    microphone (granted by the agent, never opened) gets every address as it is. Looking for
    them takes 120 ms instead of 6.
  The cost: the pictures are JPEGs of 470 KB each (quality 80), and the bot's Chrome used
  1.4 processor cores while the page kept changing; a page that sits still costs nothing.
  A page's own statistics do not say which encoder is used (`encoderImplementation` is kept
  from pages).
- **Playwright puts every page of a browser into the one context, whoever made it.** A page
  of one's own in a bot's browser arrives as a new "page" like any tab a site opens, and
  nothing at that moment says which it is. Opened with `Target.createTarget` at
  `about:blank#<a secret>`, it reports that address at once, and no site can open one like
  it. In a hidden browser the bot's own page stays in front and in focus either way, with
  `background: true` or without: I had written that the setting did it, and taking it out
  changed nothing a test could see.
- **A video encoder refuses a picture size without a word.** Asked for the Mac's screen shape
  at 1920 × 1248, Sunshine connected, the view connected, and no picture ever came; its log
  said "Encoder did not produce IDR frame when requested" once a second. The system's H.264
  encoder takes at most 8,704 blocks of 16 × 16 at 60 a second (1920 × 1080 has 8,160), and
  a height that is a multiple of four: 1840 × 1194 gave nothing, 1840 × 1196 gave 60 a
  second. `streamMode` holds the rule; when a view connects and stays black, read the
  programs' own logs before anything else.
- **A protocol tested only against one implementation is tested against its habits.** The
  relay passed every test with Chrome on both sides. Moonlight Web's side (WebRTC written in
  Rust) found two faults in minutes. It keeps a socket for each of its own addresses and
  throws away an answer that comes from another address than it asked; the relay, listening
  on every address with one socket, let the system pick. And it does not pass on the viewer's
  addresses when its own answer is slow, so the two never met inside the relay, which hands
  data only between two sides that both know each other's place. Chrome forgives the first
  and my own test pages did the second right. Try a protocol against something you did not
  write, on a machine with more than one address.
- **Sunshine and Moonlight Web as they are** (v2026.914 and v3.0.2, on the developer's Mac,
  6 Dec 2026): this screen at 1920 × 1080 arrived as H.264 from the Mac's hardware encoder
  at 60 pictures a second, with 0.4 ms of waiting in the viewer and none dropped, directly and
  through OpenBot's relay alike. Sunshine takes a settings file and can be bound to the
  computer itself (`bind_address`); a pairing is confirmed with its id (`GET /api/pin`, then
  `POST /api/pin` with `pairing_id`). Moonlight Web takes an offer over HTTP at
  `/api/host/stream/webrtc` and answers once it knows its own addresses (WHEP); what to
  stream is written into the offer by its page; mouse and keyboard go on data channels named
  `moonlight.control.*`. On macOS a UDP socket bound to the loopback address cannot send to
  another address of the same machine (`EADDRNOTAVAIL`).
- **Chrome offers a page one address, and it may be the wrong one.** Measured on Chrome 158
  on the developer's Mac, which has a local network, a private network and a proxy tool's
  tunnel: a page gets a made-up `.local` name; with that turned off
  (`WebRtcHideLocalIpsWithMdns`), only the address its traffic leaves by, the tunnel's;
  `--force-webrtc-ip-handling-policy=default` changes nothing. A page that may use the
  microphone gets all of them, and a permission given by the agent is enough: no microphone
  is ever opened. That needs a page with an origin, so the engine's page is an `https`
  address that exists nowhere and is answered by the agent (`route.fulfill`).
- **Chrome's screencast with `everyNthFrame: 2` never sends a lone repaint.** A page that
  changes once (a click that turns a button blue) makes one frame, and every second frame
  means that one is skipped: the picture stayed old until something else moved (1 of 12 clicks
  seen). Take every frame and slow down by when frames are acknowledged. Measured on Chrome
  158: taking every frame, a scrolling page of 1440 × 900 gives 60 a second.
- **Chrome's screenshot clip counts from the top of the document, not from what is in view.**
  `zoom` gave `Page.captureScreenshot` the part of the picture a bot asked for. On a page
  scrolled down it returned a blank white picture: the part lay above the view, where nothing
  is drawn. No test had scrolled first; a probe run before changing anything showed it. Ask
  `Page.getLayoutMetrics` where the view is (`cssVisualViewport.pageX`, `pageY`) and add it.
- **Chrome's `Target.targetInfoChanged` leaves title changes out** (measured on Chrome 158, on a
  page's DevTools session): one tab's new title was told, another's was not, its own neither.
  `Target.getTargets` is always right, answered by the browser in about 2 ms also while a page
  is stuck; ask it once a second. Screencasts, clicks and typing all work in background tabs
  of a headless Chrome, several at once, with no need to bring a tab to the front.
- **A passkey prompt waits for ever in headless Chrome**, and one virtual authenticator is not
  enough (measured on Chrome 158): the usual "internal" one ends what it could answer, but a
  request limited to a security key or to a phone still waits. One each for `internal`, `usb`
  and `cable` ends all of them in about 10 ms, also in frames of other sites. With user
  verification (`hasUserVerification: true, isUserVerified: false`) none can be registered; a
  U2F one lets a site create a key that nobody has. Test on `localhost`: an address is no
  domain, and one request left waiting makes the next fail with another error.
- **Playwright drops a bot's downloads unless they are saved.** They sit in a temporary folder
  that goes with the browser. Going to a file's address fails with "Download is starting",
  possibly before the `download` event, so wait for that event before calling it an error. The
  size so far comes from `Page.downloadProgress` (a page's DevTools session with `Page.enable`);
  `totalBytes` is 0 for a chunked answer, so check what was received.
- **Playwright answers dialogs by itself when nobody listens.** `confirm()` returned false in
  every bot's browser and nothing said that the page had asked. With a listener the dialog
  stays, and then (measured on Chrome 158) the click that opened it, screenshots, snapshots and
  `evaluate` wait until it is answered, `page.title()` returns "" instead of waiting, the mouse
  and tab commands work, and navigating away ends it without any event. Race the action against
  the dialog, keep the last known title, and ask the page after a navigation whether the dialog
  is gone.
- **Element references can have a frame's prefix (`f1e3`).** In frames, and for the page itself
  after some navigations, Playwright's snapshot says `[ref=f1e3]`. Our check took only `e3`, so
  a bot was told that a reference it had just read was none. A test that always starts on a
  fresh page never saw it; the dialog tests, which navigate a lot, did.

- **Changing only the user agent of headless Chrome leaves it saying "Headless" elsewhere.**
  Measured on Chrome 158: Playwright's `userAgent` option changes pages but not service
  workers, and makes up client hints of its own (an x86 Mac with macOS 10_15_7);
  `--user-agent` reaches every worker but empties the detailed client hints (no full
  versions, no platform version), which no real Chrome sends; `navigator.webdriver` is true
  until `--disable-blink-features=AutomationControlled`. Only Chrome's own override with the
  real hints (`Emulation.setUserAgentOverride` with `userAgentMetadata`) gives everything, and
  it has to be sent to each page and each cross-site frame, with the session kept open. The
  real hints are read in the bot's own browser on a loopback page: `about:blank` is not a
  secure context and has no `userAgentData`. Left over: a popup's first script and the first
  load of a cross-site frame still see the empty hints of `--user-agent`.

- **Playwright starts Chrome without its sandbox unless asked.** `chromiumSandbox` defaults to
  false, so every bot's Chrome ran with `--no-sandbox`: pages from anywhere in unsandboxed
  renderers, and a warning bar in the visible window that the developer asked about. Headless
  tests never show the bar. Pass `chromiumSandbox: true` (Chrome refuses it only as root).
- **imapflow 2.x IDLEs on its own.** Auto-IDLE starts 15 s after the connection goes quiet, and
  a plain `idle()` call does not wait for the connection to be free. The email adapter called
  `idle()` in a loop next to auto-IDLE; about one full test run in five, its mail check hung
  and every later email test timed out. Set `disableAutoIdle: true` and call
  `idle({ whenFree: true })`.

## Bun

- **The Docker image stayed on the old Bun for six days.** The project moved to 1.4.5 on
  2 Dec, because 1.3.11 closed a finished program's pipes twice and killed bots'
  browsers. `.bun-version`, CI and the deploys moved; the Dockerfile names its Bun three
  times by hand, and kept 1.3.11, so every agent a Docker-made server handed out carried
  the fault. Found only because the Docker build failed for another reason. A version
  written in more than one place gets a test that compares them (`test/bun-version.test.ts`).
- **Linux tells a UDP socket when something it sent was refused, and Bun ends the program
  unless the socket listens for errors** (Bun 1.4.5, 7 Dec 2026). A datagram to an address
  where nobody listens comes back as "port unreachable"; Linux hands that to the socket
  (`ECONNREFUSED ... recv ... errqueue`), and a socket of `Bun.udpSocket` without an `error`
  handler makes it an error nothing caught: the process ends with code 1. A Mac says
  nothing, so nothing showed there. The agent's check of the way sends to every address an
  app names, and the relay answers whoever asks: an app that named a dead address ended
  the agent, and anyone who asked the relay and left ended the server. Every UDP socket
  gets an `error` handler, the tests' own too. The handler's second argument was undefined.
- **`writeFileSync(path, data, { mode })` sets the mode only of a file it creates** (as in
  Node). Moonlight Web writes its settings file itself first, so my rewrite left it readable
  by everyone, with the relay's names about to go in. A file that may exist gets `chmodSync`.
- **A program started with `Bun.spawn` did not get what the test had just put into
  `process.env`** (Bun 1.4.5) until the call said `env: process.env`. A test that switches a
  stand-in program's behaviour with a variable passed while nothing had changed.
- **`Awaited<ReturnType<typeof Bun.udpSocket>>` is the wrong socket.** The function has two
  forms and TypeScript takes the last, the connected one, whose `send` has no address: six
  type errors in code that ran. The type is `Bun.udp.Socket<"buffer">`.
- **Bun sends its HTML bundle as it is, and puts files named in CSS inside it.** Nothing was
  compressed, and the font package's rule names each weight as woff2 and as woff: all six files
  went into the stylesheet as base64, 220 KB of its 297 KB. The app's own files were 771 KB, and
  they are fetched again after every update (their names change with their content): about a
  minute and a half of blank window on the developer's link, worked out from the sizes and the
  link's speed. The slow link's byte counter showed it on the first try; no test on localhost
  could. The server now builds the files itself and sends them with gzip (`web.ts`), and
  `fonts.css` names one file per weight: 246 KB.
- **The compiled agent ran only on the computer that built it.** Playwright reads its
  package.json and browsers.json from `__dirname` when it loads, and Bun's bundler writes
  `__dirname` as the folder on the machine that built it, so anywhere else the agent stopped at
  once ("Cannot find module '/Users/…/node_modules/playwright-core/package.json'"). The desktop
  app on a second Mac never became a computer. Every check ran the agent where it was built (CI
  too), and the only computer so far was the developer's MacBook. The build now gives Playwright
  both files (`scripts/build-computer.ts`), and CI runs the agent with `node_modules` moved away.
  Try what you ship somewhere the sources are not.
- **Before working around a runtime bug, look for its fix in newer releases.** The pipe bug
  below was fixed in Bun 1.4.0 (oven-sh/bun#33828, "don't double-close extra stdio fds",
  July 2026), months before it broke browser use here, because the repository still pinned
  1.3.11. I built collections and liveness checks around it first, and the browser tests
  still failed two runs in six. A search of Bun's commits for "double close" found the fix in
  a minute; on 1.4.5 the reproduction and eight runs of the tests passed. When a bug is in
  the runtime, compare the pinned version with the latest release before anything else.
- **A finished subprocess's pipes were closed twice (Bun 1.3.11; fixed in 1.4); never start
  a browser to close it again.** To learn Chrome's user agent, the agent started a first headless Chrome,
  closed it, then started the bot's. When Bun collected the first one's handle it closed its
  pipes again, and those numbers by then belonged to the bot's Chrome, which lost its control
  pipe and quit: cleanly, without a crash report, seconds or minutes after opening a page.
  Playwright did not notice, so every later call waited 30 seconds for nothing. Browser use
  was broken for hours and I blamed a site's slider puzzle, then the network. It never showed
  in tests (short runs, no collection in between) or from a shell (the agent has to be busy).
  What found it: the bot's Chrome was simply not running any more, and the system log
  (`/usr/bin/log show`; `log` alone is a zsh builtin) showed it exit by itself. Playwright
  talks to Chrome over extra stdio pipes (fd 3 and 4), exactly what Bun 1.4 stopped closing
  twice. Still the rules: one browser process per bot, ask it what you need to know; check
  that a browser still answers before using it. `test/browser.test.ts` forces collections
  after starting a browser.
- **When a child process "hangs", look whether it still exists.** Three failures in a row
  were read as a frozen page. `ps` would have shown at once that there was no browser.

- **Read an upload's body before refusing it (Bun 1.3.11).** The picture upload answered 400
  from the Content-Length header without reading the body; the test's fetch never resolved and
  timed out. Read the whole body, then check its size (the server's own limit still caps it).
- **EBADF when writing to a new subprocess's stdin (Bun 1.3.11, Linux).** Once in CI, the
  fake ACP agent could not start: the first write to its stdin pipe failed with "EBADF: bad
  file descriptor", right after the browser tests: the browser's pipes closed twice (above),
  and the new pipe had reused a number. `AcpManager` retried such a start once; with Bun 1.4
  it no longer does.
- **`server.stop(true)` hung after a server-side WebSocket close (Bun 1.3.11; fixed by
  1.4.5).** Once the server had called `ws.close()` (kicking a removed computer, a heartbeat
  timeout), the promise from `server.stop(true)` never resolved, and `app.stop()` raced it
  with a 1 s timer. Under 1.4.5 it resolves at once, and `app.stop()` waits for it.
- **Handle SIGTERM yourself.** A compiled Bun 1.3.x program with an open WebSocket can stay
  alive after SIGTERM until systemd kills it. Both the server and the computer agent close
  their sockets and call `process.exit` on SIGTERM and SIGINT.
- **`bun:sqlite` with `strict: true`** binds `{ id }` to `$id` without the `$` prefix and throws
  on missing parameters. The store relies on this.

## Model API

- **An SDK fills in what you leave out.** Without a `baseURL` or a key, Anthropic's takes
  `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY` from the server's environment: a key typed in the
  console would have gone to whatever address the server has set. Say every such option out loud.
  It also wraps errors ("Connection error."); what a proxy said is in the `cause`.
- **Bun's `proxy` option is no promise that a proxy is used.** Measured on Bun 1.4.5: with
  `NO_PROXY` naming the service (or `*`), `fetch(url, { proxy })` connects directly without a
  word, and SOCKS5 is refused (`UnsupportedProxyProtocol`). `fetch(url, { unix })` goes to a
  socket of ours whatever `HTTP_PROXY` and `NO_PROXY` say, with TLS to the real name, so
  `src/server/proxy.ts` carries the connection on from there. A rule like "never around the
  proxy" needs a test with those variables set.
- **`socket.once("data")` loses what comes next.** The socket goes on flowing with nobody
  listening: a fake proxy dropped the second half of a request while it connected. Pause it first.
- **Never show what was not checked.** The console had an Anthropic card on a server with no
  Anthropic key ("the SDK might find credentials"), labelled it "Set on the server:
  ANTHROPIC_API_KEY" from the provider's name alone, listed four models from a table in the
  code, and its Test said "Working: 4 models" after reading that same table. All four claims
  were false on the developer's server, which Anthropic does not even serve. A status is the
  result of a real call, a label names what is really set, a list comes from the service, and
  a test does the thing it claims to test: listing models shows a key is accepted, only a
  message shows that bots can work.
- **A default that names a provider is not a default.** New bots got
  `anthropic/claude-opus-5-5` whatever the server had. The default is the admin's choice, else
  a model the server really offers.

- **Keep the conversation append-only.** Newer Claude models bind each thinking block to the
  exact conversation before it. Editing the system prompt or earlier messages makes those
  blocks invalid (a 400 on new accounts). The Anthropic provider sends
  `block_binding.prefix_mismatch_behavior: "drop_block"` so that rare edits (new memory,
  changed instructions) drop stale thinking instead of failing.
- **Facts that change every turn go into the new user message, not the system prompt.** The
  `<openbot-context>` block (time, bound computer, its status) is added to each new user
  message so the system prompt and the cached prefix stay stable.
- **Server-side compaction:** everything before the latest `compaction` block is ignored by the
  API, but a request must still start with a user turn, so the replay starts with a short stub
  user message.
