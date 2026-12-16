# LESSONS.md

What this project has taught: how its code, tools and systems behave. Condensed, under 100 lines.
Add a line in the commit that found it, or sharpen an old line instead of repeating it.

## Project
- References in `~/build`: `openbot-nc` (OpenBot-NC; chat design in `openbot`), `OpenUU`, `OpenMausBot`.
- CI runs only for main and pull requests. The Dockerfile and deploy notes copy file lists: add new imports there.
- The link may be relayed (570 ms, 8 KB/s) or stop for seconds (the tailnet, 14 KB/s): heavy things get their own address (two at a time), a computer's pictures their own upload; Bun's own 10 s without a byte closed a request on its way (`idleTimeout`).
- Render boards with `artifact-type/dc-runtime.js` as `support.js` beside `.dc.html`; they measure boxes without padding (app: `border-box`). Mac screenshots are 2×.
  A board's text `{{…}}` is the runtime's own, even as entities: split the braces with spans. An `<sc-for>` in a `<table>` draws nothing (the parser moves it out): a grid. Boards draw bots three ways (fixed numbers, from data, with mood styles) and the OpenBot mark like a bot: redraw by script, and tell the mark by the word after it.
- Measure a built box itself against the board, not its holder: `button { min-height: 40px }` outgrew a 26 px button, then the live view's tabs (40 for 26): a test measures each small button a board draws.
- A changed colour is grepped by its old value in the styles and on every board (an old blue stayed a day).

## Tests
- `getByText` in a chat also finds your own bubble; streamed words show before the message. The mock model reads a message's last line only (`/say` takes `\n` for a new line).
- `setOffline` is not offline: use `link.down()` of `test/slow-link.ts`. `boundingBox` measures hidden elements. A button under growing text needs `force`. A `reader.read()` loop that misses `done` spins: no timer fires again. A pseudo-element's computed size is there without `content`: check `content`. `requestVideoFrameCallback` counts paints: use `framesDecoded`.
- `startApp` serves pages only with `{ routes: await webRoutes() }`; hooks have the 5 s limit. Xvfb resets when its last client leaves (CI: `-noreset`): say "no screen".
- Read a window's place only after it stops moving, the pointer in a known place first. `rsync` needs `-c`; zsh does not word-split `$vars`; use `grep -a`. Never expect ids or sizes that depend on neighbouring tests. Resolve outside paths; never just join them.

## Live view
- Chrome sends a picture only on a repaint: repeat the newest every second, and send the first several times. No decoded frame for 5 s means the connection is lost; one can stay "checking" for good.
- Two messages about one change, sent two ways, arrive in either order. On one socket: the message, then the inbox.
- A screen can be replaced under its capture (a Mac's virtual display): that Chrome must go. Playwright kills a silent Chrome after 30 s: kill its group (`-pid`).
- Whoever holds input state releases it when it ends: each button and each key on its own (a Mac's chord of modifiers posts only flags, no key), noted before it goes down. A release sent along with a goodbye can be dropped.

## Desktop app (Electron 45)
- Finder starts apps with `PATH=/usr/bin:/bin:/usr/sbin:/sbin`. Use the login shell's PATH (`login-path.ts`).
- `open` from a terminal passes that terminal's environment on: `env -u NAME ... open OpenBot.app`.
- A window that was never shown reports "visible". Use `paintWhenInitiallyHidden: false`.
- A drag row takes clicks from what lies over it. Floating things are `no-drag`, after the row in the page.
- `bun run dist` packs the agent but does not build it. Playwright cannot attach to Electron under Bun.
- A menu `sublabel` needs macOS 14.4. Opaque icons must have no alpha channel (the App Store refuses them). `scripts/app-icons.ts` re-renders every icon (a newer Chrome moves tray pixels): commit only those you meant to change.

## Phone apps
- iPhone installs need Xcode signed in; a free team cannot sign push (`--no-push` edits the project's entitlements: `no-push.ts`, also the simulator's, so no test reaches Apple); an App Group registers only with the team in the project's own settings (`ios.appleTeamId` via `app.config.ts`), never from xcodebuild's command line; ids and groups are global (`iphone.ts` adds the team); deleting a free team's last app drops the phone's trust in it (Settings > General > VPN & Device Management).
- A WKWebView (the live view's) takes the keyboard off the window and calls it a zoom (1.07), kept afterwards without `maximum-scale=1`; it slides its page unless its scroll offset is pinned.
  Android builds only in CI. React Native's iPhone `Switch` sets `alignSelf: flex-start` on itself: centre it in its row. A controlled `TextInput`'s state lags fast keys: Return submits `e.nativeEvent.text` (facts arrived as "U"). A `flex: 1` text in a box that shrinks to fit (a chat bubble) has no width of its own, and its height is measured at the full width: `flexShrink: 1`. keyboard-controller's chat scroll view counts from 0: a list resting at the system's top inset (`contentInsetAdjustmentBehavior="automatic"` under a clear bar) jumps up by it when the keyboard opens, and a `LegendList` opened at its end (`initialScrollAtEnd`) rests at 0 under the bar: `never`, and padding of its own. A `box-none` view over a list passes presses to rows hidden under its opaque child marked `none`: what covers takes the press.
  expo-share-intent writes its extension's App Group from the app's identifier at prebuild (a team's build prebuilds with its own: `app.config.ts`), names it after its Xcode target (`plugins/share-name.js` renames it) and opens the app with `openbot://dataUrl=` (`+native-intent`).
  expo-image-picker's `microphonePermission: false` removes the microphone's description and blocks Android's for every package; expo-speech-recognition's Web Speech stand-in lists only the newest result an event.
  react-native-webview hands an address its `originWhitelist` refuses to another app (`Linking`): allow `["*"]` and refuse in `onShouldStartLoadWithRequest`; a pressed `aria-pressed` button is not `.buttons` to XCUITest.
- iOS's `NSAllowsLocalNetworking` leaves out Tailscale's 100.x and voids `NSAllowsArbitraryLoads`; "no server answers": log a simulator copy's own error (-1022).
- `apps/mobile` (Expo 58): `bun install` before `bun expo install` (never `bunx`); read docs.expo.dev/versions/v58.0.0, not memory. A native package added after `expo prebuild` is missing ("Cannot find native module"): prebuild again (`ui-tests/run.ts` does).
  A blocked `Stack.Protected` screen falls back to the first unguarded route by file name: give each group `redirectTo`.
- Expo's `fetch` throws `FetchError`, not a `TypeError`; Hermes has no `crypto` (platform.ts gives both). Unsigned simulator builds have no keychain: `CODE_SIGN_IDENTITY=-`.
  expo-notifications: `setNotificationCategoryAsync` reads all categories and writes them back (set them one after another); a push's own keys are in `trigger.payload` on iOS (`content.data` is Expo's `body`); an action that leaves the app closed runs no JS there: `opensAppToForeground`.
- `Link.Menu` and `Stack.Toolbar` read their children's types: make items directly, never in a component of ours. A `Link`'s tap needs `asChild` + `Link.Trigger`. A sheet covers the root's views (its layout draws its own toast). `headerBlurEffect` is a grey band on iOS 26, over the system's own edge effect: leave it out; a fade is `backgroundImage: "linear-gradient(…)"`, no package. A `Stack.Toolbar.View` gets 4 points of glass on each side (36 across is a circle of 44). The bar gives glass only to toolbar items, left and right: a pill in its middle is a `GlassView` (expo-glass-effect; a plain view on Android and before iOS 26). `@expo/ui`'s SwiftUI views need a font's own name (`Inter-SemiBold`), not expo-font's (`Inter_600SemiBold`): the system's regular face comes silently.
- App Intents must be compiled into the app target (expo-app-intents: Swift in `app-intents/`, an inline module); iOS Search
  is its own app (`com.apple.Spotlight`) and a new install lives in the App Library: tests hold OpenBot there for its shortcuts.
- XCUITest: a link's label hides the words in it (a row's is its whole line); a row under the floating Search is the search's (`Phone.open` scrolls it clear); "Save Password?" covers the app after signing in (up to 12 s late; a tap on Not Now while its sheet slides in is lost: `Phone.notNow` taps until it has gone) or any form that closes with text in a secure field (`clearSecrets`); `run.ts` waits for the Mac to settle after the simulator starts (keys and taps were lost); `run.ts` takes the plain iPhone (a foldable iPhone Duo came first and lost typed keys) and the English keyboard for the run (one that composes words cut what was typed); its stand-in computer reconnects, so the server it reaches goes first (`app = null`), else `run.ts` never ends.

## Web UI
- localhost is a secure context. Plain HTTP has no `crypto.randomUUID` and no `navigator.clipboard`. React passes `close` and `cancel` on to outer dialogs: check `e.target`. A `data:` link opens a blank page (`PictureView.tsx`).
- Read the device store together with the writes still pending (`readCopy`). "Not known yet" is `null`.
- An answer can be older than an event heard on its way. Outside macOS, a tap after a swipe is lost: `preventDefault` in `touchmove` (`passive: false`); a hold's menu, in `touchend`.

## Agent loop and models
- `ThreadHandler` hooks must not throw. One run takes each thread's input in turn: a task's grants end where `loop` takes the next. To remove a feature, also grep its words, routes and class names.
- A stored row is pi's session entry: helpers that take parts get `partsOf(stored)` (the file link broke).
- pi sends only a key's `auth.resolve` headers; a runtime's own `apiKey` in the options wins: drop it (all got 401).
- pi's session: give prompt and tools in `context_with_system` (else its own and `<cwd>`); test on a fake provider.
- pi's session keeps a user message as one text plus real pictures (others become text); marks go in the meta.
- pi's session reports `entry_appended` only for custom entries (read `getEntries()`); it compacts by reported usage.
- Bun's fetch takes `HTTP_PROXY` from the env (`proxy: false`: direct; WebSocket never); `proxy` is skipped under `NO_PROXY`: `fetch({ unix })` to `proxy.ts`.
- Thinking blocks are bound to the exact prefix. Facts that change each turn go into the new user message.
- Hide every one of the owner's vault values in every result, not only the values of the current call.
- What a computer reports passes `sanitizeCapabilities` (a new field or tool is dropped there) and is parsed on each read.

## Libraries (measured on Chrome 158 and Bun 1.4.5, Dec 2026)
- Playwright answers dialogs nobody listens for, drops unsaved downloads, turns the sandbox off, hides scrollbars (test a styled one: a trackpad Mac's take no width).
- Only `Emulation.setUserAgentOverride` with `userAgentMetadata`, per page and frame, hides "Headless"; workers begun before
  the `--user-agent` flag still say it. Chrome's page-size emulation makes `screen.avail*` the whole screen (read as headless):
  `viewport: null`, a fitted window (headless frame: Mac, Linux 0 × 87, Windows 16 × 95) and `--screen-info` (CreepJS checks).
- Screenshot clips count from the page's top (add `cssVisualViewport.pageX`/`pageY`). `everyNthFrame: 2` drops lone repaints; poll `Target.getTargets` for titles.
- Playwright 1.65 `ariaSnapshot({ mode: "ai", boxes: true })`: a line holding ": " comes in YAML's quotes (`unquoted`); each box in viewport px, a frame's in its own; no hidden ones; a holder
  takes the words (and the ref) of the small part inside it that listens for clicks: aim at the words.
  `trial: true` still sends a click (page listeners see it); a click's timeout counts the page it starts (`noWaitAfter`).
  `aria-ref=` finds only a frame's last snapshot: any `ariaSnapshot`, of one element too, replaces its refs; an element keeps its ref while its role and name stay, a renamed one gets a new one; a line's own ref is before its colon (a page writes "[ref=e3]" in its text: `snapshotLine`).
- Virtual authenticators for `internal`, `usb` and `cable` end every passkey request in about 10 ms.
- WebRTC: `WebRTC-ForceSendPlayoutDelay` (130 to 33 ms), `x-google-start-bitrate=2000` (2.5 to 0.5 s), codec by `sender.setParameters`; mic permission shows every address.
- `--auto-select-desktop-capture-source` matches the translated screen name: `--lang`; Mac `-AppleLanguages (en)`.
- A new Xvfb needs its atoms interned first (BadAtom). Codecs: AV1 on a Mac, H.264 on Windows, VP8 on Linux.
- Without GTK, Chrome ignores lent keys. Ubuntu 23.10+ refuses Chrome for Testing's sandbox to non-root users.
- A wheel notch: 40 points on a Mac, 100 on Windows, 120 on Linux; one per event, 20 ms apart, with its location. The Mac input helper must keep running.
- Windows: call `SetProcessDPIAware` (else 1536 × 960 at 125 %). X11: a lent key per missing character, pressed 25 ms later.
- macOS logs why a capture ended (`/usr/bin/log show --predicate 'process == "replayd"'`; zsh's `log` is another); its H.264: ≤ 8,704 macroblocks at 60 fps, height a multiple of 4.
- imapflow 2.x: `disableAutoIdle`, `idle({ whenFree: true })`. pi 1.8.0: `identity.attribution: null` (else it credits OpenRouter).
- pi-codemode 1.8: an abort from a global ends the script at once (its `catch` never runs); `start()`'s `onIdle` says when the VM waits.
- Cua Driver 0.73 sends telemetry unless told (`cuaEnv`); its daemon outlives a killed parent without `--parent-liveness-stdio`;
  a Mac refuses socket paths over 104 bytes; tokens belong to a named session; its policy passes arguments no rule names.
  A launch name: Linux runs its first word from PATH, Windows searches PATH if no Start-menu app has it; a Windows id without
  `!` is a name; Linux ignores `bundle_id`; opened apps get its working folder. Empty windows: a locked Mac, Linux before a11y.

## Bun
- UDP: on Linux a refused send ends the process unless the socket has an `error` handler; `Bun.udp.Socket<"buffer">`. `Bun.serve` without `hostname` listens on `::`: macOS gives it a port another app holds on 127.0.0.1, which then answers 127.0.0.1 (name it: `server-address.test.ts`).
- Compiled programs bake in `__dirname`: the build ships Playwright's `package.json` and `browsers.json`.
- The HTML bundle is not compressed and inlines files named in CSS. `web.ts` builds and gzips them.
- `writeFileSync`'s `mode` applies only on create. `Bun.spawn` needs `env: process.env` to see later changes. Handle SIGTERM yourself. A signalled child has `signalCode`. A Bun child's `process.stdout` holds fd 1 till it exits.
- Windows: writing a `Bun.spawn` child's stdin after its output ended is an uncatchable EPIPE; use `node:child_process`.
