// OpenBot for macOS, Windows and Linux: the web app of the user's own OpenBot
// server in a window, with native notifications, a tray (or menu bar) icon
// that shows who needs you and who is working, a global shortcut, starting at
// login and openbot:// links. The page only ever shows the chosen server; other links
// open in the default browser.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  type NativeImage,
  Notification,
  nativeImage,
  nativeTheme,
  powerMonitor,
  session,
  shell,
  systemPreferences,
  Tray,
} from "electron";
import { type AgentState, agentCommand, agentRequest, ComputerAgent, LINUX_TERMINALS, terminalScript } from "./agent.ts";
import { autostartEnabled, HIDDEN_FLAG, setAutostart } from "./autostart.ts";
import { normalizeServer, type Profile, Profiles, routeOfLink } from "./profiles.ts";
import {
  addDot,
  EMPTY_SUMMARY,
  FRAME_MS,
  glyphOf,
  namesText,
  PICTURE_SIZE,
  parseSummary,
  type TrayBot,
  type TrayGlyph,
  tint,
} from "./tray.ts";
import { Updates } from "./updates.ts";
import { BUTTONS_HEIGHT, buttonColors, firstColors, windowChrome } from "./window-chrome.ts";

const SHORTCUT = "CommandOrControl+Shift+O";
/** Tests: hidden windows, no system integration, and hooks to look inside. */
const TEST = process.env.OPENBOT_DESKTOP_TEST === "1";
// Not __dirname: Bun's bundler writes the source folder's absolute path into it.
const APP_DIR = app.getAppPath();
const ASSETS = join(APP_DIR, "assets");

if (process.env.OPENBOT_DESKTOP_DATA) app.setPath("userData", process.env.OPENBOT_DESKTOP_DATA);

const profiles = new Profiles(join(app.getPath("userData"), "profiles.json"));
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let waiting = 0;
/** Who needs you, who is working, and which bots use this computer (from the page). */
let summary = EMPTY_SUMMARY;
let quitting = false;
/** A page to open once the server's web app is loaded (from a link that started the app). */
let pendingRoute: string | null = null;

/** Packaged builds update themselves from GitHub releases (not in tests or with OPENBOT_NO_UPDATES=1). */
let updates: Updates | null = null;

/**
 * One computer agent per server profile: a desktop app signed in to a server is
 * one of your computers there, unless you turn that off for the server.
 */
const agents = new Map<string, ComputerAgent>();
let agentsStopped = false;
/** The server's sign-in cookie (src/server/auth.ts); setting it pairs this computer. */
const SESSION_COOKIE = "openbot_session";
/** Partitions whose sign-ins are watched. */
const watched = new Set<string>();

/** What tests can look at (OPENBOT_DESKTOP_TEST=1). */
const probe = {
  notifications: [] as { title: string; body: string; shown: boolean }[],
  external: [] as string[],
  waitingReports: 0,
  /** What the app asked before adding a program, and what the test answers. */
  questions: [] as { message: string; detail: string }[],
  answer: false,
  terminals: [] as string[][],
  waiting: () => waiting,
  /** The tray's picture as Windows and Linux get it, on any system. */
  otherTray: () => [
    ...[glyphImage("ready", "white", true), glyphImage("off", "black", false)].map((i) => (i.isEmpty() ? null : i.getSize())),
    ...(summary.message ? [pictureImage(summary.message, true)?.getSize() ?? null] : []),
  ],
  tray: () => ({ glyph: shownGlyph, bot: shownBot, message: shownMessage, summary, menu: trayMenu.map((i) => i.label ?? "") }),
  openLink: (link: string) => openLink(link),
  current: () => profiles.current?.url ?? null,
  setComputer: (on: boolean) => setComputer(on),
  computer: () => computerState(),
  updates: () => updates?.state ?? null,
  windowSize: () => win?.getSize() ?? null,
  /** The bots that have a window of their own, and how big each is. */
  botWindows: () => [...botWindows].filter(([, w]) => !w.isDestroyed()).map(([id, w]) => ({ id, size: w.getSize() })),
};
if (TEST) (globalThis as Record<string, unknown>).openbotDesktop = probe;

const isHttp = (url: string) => /^https?:\/\//i.test(url);
const serverOrigin = () => (profiles.current ? new URL(profiles.current.url).origin : null);
const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

function openExternal(url: string) {
  if (!isHttp(url)) return;
  if (TEST) probe.external.push(url);
  else void shell.openExternal(url);
}

// ---------- the window ----------

/**
 * Windows shows an app's menus as a row inside its window. OpenBot's window has none (the canvas's "The Windows
 * app's window" board): the menu stays the app's, so that its keys go on working, and what it alone held is in
 * the tray icon's menu there (`trayItems`).
 */
function noMenuRow(w: BrowserWindow) {
  if (process.platform === "win32") w.setMenuBarVisibility(false);
}

function createWindow(showNow: boolean) {
  const profile = profiles.current;
  // Grok Bot's first window, comfortable on a laptop (the canvas's "first window" board).
  const w = new BrowserWindow({
    width: 1040,
    height: 760,
    minWidth: 380,
    minHeight: 520,
    title: "OpenBot",
    show: false,
    // Started without its window, the page must know it is hidden: else the chat it opens
    // counts as looked at, and what its bot writes as read.
    paintWhenInitiallyHidden: showNow,
    icon: join(ASSETS, "icon.png"),
    // On a Mac and on Windows the page fills the whole window, as in the design: no title bar, the window's
    // own buttons over the page's top row (the page leaves room and makes its top rows draggable).
    ...windowChrome(process.platform, firstColors(nativeTheme.shouldUseDarkColors)),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0e0e0e" : "#f6f6f6",
    webPreferences: {
      preload: join(APP_DIR, "dist", "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      partition: profile?.partition ?? "picker",
    },
  });
  win = w;
  noMenuRow(w);
  guard(w, profile);
  w.once("ready-to-show", () => {
    if (showNow && !TEST) w.show();
  });
  // Closing the window keeps OpenBot running in the tray; Quit ends it.
  w.on("close", (e) => {
    if (!quitting && tray) {
      e.preventDefault();
      w.hide();
    }
  });
  w.on("closed", () => {
    if (win === w) win = null;
  });
  if (profile) {
    const route = pendingRoute;
    pendingRoute = null;
    void w.loadURL(`${profile.url}/${route ? `#/${route}` : ""}`);
  } else void w.loadFile(join(ASSETS, "picker.html"));
}

/**
 * A bot's chat in a window of its own (the canvas's "Right-click on a bot" board, "New
 * window"): the same web app, told by its address that it is one, so it draws the chat alone.
 * One window per bot: asking again brings that window to the front.
 */
const botWindows = new Map<string, BrowserWindow>();

function openBotWindow(botId: string) {
  const profile = profiles.current;
  if (!profile) return;
  const open = botWindows.get(botId);
  if (open && !open.isDestroyed()) {
    if (TEST) return;
    if (open.isMinimized()) open.restore();
    open.show();
    open.focus();
    return;
  }
  const w = new BrowserWindow({
    // As wide as a phone, as tall as the main window.
    width: 520,
    height: win?.getSize()[1] ?? 760,
    minWidth: 380,
    minHeight: 520,
    title: "OpenBot",
    show: false,
    icon: join(ASSETS, "icon.png"),
    ...windowChrome(process.platform, firstColors(nativeTheme.shouldUseDarkColors)),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#121212" : "#ffffff",
    webPreferences: {
      preload: join(APP_DIR, "dist", "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      partition: profile.partition,
    },
  });
  botWindows.set(botId, w);
  noMenuRow(w);
  guard(w, profile);
  w.once("ready-to-show", () => {
    if (!TEST) w.show();
  });
  w.on("closed", () => {
    if (botWindows.get(botId) === w) botWindows.delete(botId);
  });
  void w.loadURL(`${profile.url}/?window=bot#/bots/${botId}`);
}

/** The windows of bots belong to a server and a sign-in: they go with either. */
function closeBotWindows() {
  for (const w of botWindows.values()) if (!w.isDestroyed()) w.destroy();
  botWindows.clear();
}

/** Keeps the page on its server: other pages open in the browser; only the server may ask for permissions. */
function guard(w: BrowserWindow, profile: Profile | null) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    const origin = serverOrigin();
    if (origin ? originOf(url) === origin : url.startsWith("file:")) return;
    e.preventDefault();
    openExternal(url);
  });
  if (!profile) return;
  const ses = session.fromPartition(profile.partition);
  const allowed = new Set(["notifications", "clipboard-sanitized-write", "clipboard-read", "fullscreen"]);
  ses.setPermissionRequestHandler((_wc, permission, done, details) => {
    done(allowed.has(permission) && originOf(details.requestingUrl) === new URL(profile.url).origin);
  });
}

function show(route?: string) {
  if (!win) createWindow(true);
  if (!win) return;
  if (!TEST) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  if (route !== undefined) win.webContents.send("openbot:navigate", route);
}

/** Switches to another server (or to the picker): a new window with that server's session. */
function reopen() {
  closeBotWindows();
  const old = win;
  win = null;
  if (old) {
    old.removeAllListeners("close");
    old.destroy();
  }
  createWindow(true);
  summary = EMPTY_SUMMARY;
  waiting = 0;
  refreshMenus();
}

function openLink(link: string) {
  const route = routeOfLink(link);
  if (route === null) return;
  if (win && profiles.current) show(route);
  else pendingRoute = route;
}

// ---------- this computer ----------

function computerChanged() {
  refreshMenus();
  win?.webContents.send("openbot:computer", computerState());
}

function agentFor(profile: Profile): ComputerAgent {
  let agent = agents.get(profile.url);
  if (!agent) {
    agent = new ComputerAgent({
      command: agentCommand(process.env, process.resourcesPath, APP_DIR, app.isPackaged),
      home: join(app.getPath("userData"), "computers", profile.partition.replace(/^persist:/, "")),
      onChange: computerChanged,
      // Removed in the web app: keep it off for this server instead of pairing it right back.
      onRemoved: () => {
        profiles.setComputer(profile.url, false);
        computerChanged();
      },
    });
    agents.set(profile.url, agent);
  }
  return agent;
}

function computerState(): { enabled: boolean; computerId: string | null } & AgentState {
  const p = profiles.current;
  if (!p) return { enabled: false, status: "off", detail: "", computerId: null };
  const agent = agentFor(p);
  return { enabled: !p.computerOff, ...agent.state, computerId: agent.computerId };
}

/** A pairing code from the server, asked for with this server's own sign-in. */
async function pairingCode(profile: Profile): Promise<string> {
  const res = await session.fromPartition(profile.partition).fetch(`${profile.url}/api/pairing-codes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (res.status === 401) throw new Error("Sign in to OpenBot first.");
  const body = (await res.json()) as { code?: string; error?: string };
  if (!res.ok || !body.code) throw new Error(body.error ?? `The server answered ${res.status}.`);
  return body.code;
}

function runAgent(profile: Profile) {
  void agentFor(profile).enable(profile.url, () => pairingCode(profile), hostname().replace(/\.local$/, ""));
}

/** Signing in to a server makes this computer one of yours there (unless turned off for it). */
function watchSignIn(profile: Profile) {
  if (watched.has(profile.partition)) return;
  watched.add(profile.partition);
  session.fromPartition(profile.partition).cookies.on("changed", (_e, cookie, cause, removed) => {
    // Signed out (the cookie is gone, not replaced): the windows of bots close.
    if (removed && cookie.name === SESSION_COOKIE && cause !== "overwrite" && profiles.current?.url === profile.url) closeBotWindows();
    if (removed || cookie.name !== SESSION_COOKIE) return;
    const p = profiles.list().find((x) => x.url === profile.url);
    if (p && !p.computerOff) runAgent(p);
  });
}

async function setComputer(on: boolean) {
  const p = profiles.current;
  if (!p) return;
  profiles.setComputer(p.url, on);
  if (on) runAgent(p);
  else await agentFor(p).stop();
  refreshMenus();
}

/** macOS asks for these for the app (the agent is its child process). */
function macPermissions(): { screen: boolean; input: boolean } | null {
  if (process.platform !== "darwin" || TEST) return null;
  return {
    screen: systemPreferences.getMediaAccessStatus("screen") === "granted",
    input: systemPreferences.isTrustedAccessibilityClient(false),
  };
}

function computerItems(): MenuItemConstructorOptions[] {
  const p = profiles.current;
  if (!p) return [];
  const { enabled, status, detail } = computerState();
  const text: Record<string, string> = {
    off: detail || "Bots cannot use this computer",
    pairing: detail,
    starting: "Starting…",
    connected: `Bots can use this computer ("${detail}")`,
    reconnecting: detail,
    error: detail,
  };
  if (status === "connected" && summary.here.length) text.connected = `${detail}, used by ${namesText(summary.here)}`;
  else if (status === "connected") text.connected = detail;
  const perms = enabled ? macPermissions() : null;
  const label =
    process.platform === "darwin"
      ? "This Mac is a computer"
      : process.platform === "win32"
        ? "This PC is a computer"
        : "Bots can use this computer";
  const toggle = (item: { checked: boolean }) => void setComputer(item.checked);
  // One ticked line, as in the design; what went wrong shows only when something did.
  const trouble = status === "error" || status === "pairing" ? text[status] : null;
  return [
    { label, type: "checkbox" as const, checked: enabled, click: toggle, toolTip: text[status] ?? status },
    ...(trouble ? [{ label: trouble, enabled: false }] : []),
    ...(perms && !perms.screen
      ? [
          {
            label: "Allow OpenBot to see the screen…",
            click: () => void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"),
          },
        ]
      : []),
    ...(perms && !perms.input
      ? [{ label: "Allow OpenBot to use the mouse and keyboard…", click: () => systemPreferences.isTrustedAccessibilityClient(true) }]
      : []),
    ...(perms && (!perms.screen || !perms.input)
      ? [
          {
            // The agent looks at its permissions and apps again when it starts.
            label: "Check this computer again",
            click: () =>
              void agentFor(p)
                .stop()
                .then(() => runAgent(p)),
          },
        ]
      : []),
  ];
}

async function stopAgents() {
  await Promise.all([...agents.values()].map((a) => a.stop()));
}

// ---------- where you are ----------

/** Seconds without keyboard or mouse after which you count as away from the computer. */
const AWAY_AFTER_S = 120;
let locked = false;

/**
 * Tells the server (through the page's live socket) whether you are at this
 * computer; while you are, phones get no replies and other pushes later.
 */
function reportPresence() {
  const active = !locked && powerMonitor.getSystemIdleTime() < AWAY_AFTER_S;
  win?.webContents.send("openbot:presence", active);
}

// ---------- tray and menus ----------

function serverItems(): MenuItemConstructorOptions[] {
  const current = profiles.current?.url;
  return [
    ...profiles.list().map(
      (p): MenuItemConstructorOptions => ({
        label: p.name,
        type: "radio",
        checked: p.url === current,
        click: () => {
          if (p.url === profiles.current?.url) return;
          profiles.use(p.url);
          reopen();
        },
      }),
    ),
    { type: "separator" },
    {
      label: "Add a server…",
      click: () => {
        profiles.useNone();
        reopen();
      },
    },
    {
      label: "Forget this server",
      enabled: !!current,
      click: () => {
        if (current) profiles.remove(current);
        reopen();
      },
    },
  ];
}

/** The app's own settings in its menu: start at login, updates, settings (the tray keeps only the essentials). */
function appItems(): MenuItemConstructorOptions[] {
  return [
    { label: "Settings…", accelerator: "CommandOrControl+,", click: () => show("settings") },
    {
      label: "Start at login",
      type: "checkbox",
      checked: !TEST && autostartEnabled(app),
      enabled: !TEST,
      click: (item) => setAutostart(app, item.checked),
    },
    ...(updates
      ? [
          {
            label: updates.label(),
            enabled: !["checking", "downloading"].includes(updates.state.status),
            click: () => (updates?.state.status === "ready" ? updates.install() : void updates?.check()),
          },
        ]
      : []),
  ];
}

function refreshMenus() {
  const template: MenuItemConstructorOptions[] = [
    process.platform === "darwin"
      ? {
          label: app.name,
          submenu: [
            { role: "about" },
            { type: "separator" },
            ...appItems(),
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        }
      : { label: "OpenBot", submenu: [...appItems(), { type: "separator" }, { role: "quit" }] },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
      ],
    },
    { label: "Server", submenu: serverItems() },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  if (!tray) return;
  tray.setToolTip(waiting ? `OpenBot: ${waiting} waiting for you` : "OpenBot");
  if (process.platform === "darwin") tray.setTitle(waiting ? String(waiting) : "");
  trayMenu = trayItems();
  tray.setContextMenu(Menu.buildFromTemplate(trayMenu));
  updateTray();
}

/** macOS 14 and later draw menu headers. */
const MAC_VERSION = process.platform === "darwin" ? process.getSystemVersion().split(".").map(Number) : [];
const macAtLeast = (major: number, minor: number) => MAC_VERSION[0] > major || (MAC_VERSION[0] === major && (MAC_VERSION[1] ?? 0) >= minor);

const header = (label: string): MenuItemConstructorOptions => (macAtLeast(14, 0) ? { type: "header", label } : { label, enabled: false });

/** A bot's picture as the page drew it (a PNG at 2x), if it did. */
function botImage(b: TrayBot): NativeImage | null {
  if (!b.icon) return null;
  const image = nativeImage.createFromBuffer(Buffer.from(b.icon.slice(b.icon.indexOf(",") + 1), "base64"), { scaleFactor: 2 });
  return image.isEmpty() ? null : image;
}

/** A bot in the tray menu: its picture (an amber dot when it needs you) and its name; it opens its chat. */
function botItem(b: TrayBot): MenuItemConstructorOptions {
  const icon = botImage(b);
  return {
    label: b.name,
    ...(b.needs ? { toolTip: b.what ? `${b.name}: ${b.what}` : `${b.name} needs you` } : {}),
    ...(icon ? { icon } : {}),
    click: () => show(`bots/${b.id}`),
  };
}

let trayMenu: MenuItemConstructorOptions[] = [];

/**
 * The tray menu, after Grok Bot's: your recent bots (those that need you first, with an amber
 * dot, then new messages), whether this computer is one of yours, then Open, Settings and Quit.
 */
function trayItems(): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  if (summary.recent.length) items.push(header("Recent bots"), ...summary.recent.map(botItem), { type: "separator" });
  // An older server reports only how many things wait.
  else if (waiting) items.push({ label: `${waiting} waiting for you`, click: () => show() }, { type: "separator" });
  const computer = computerItems();
  if (computer.length) items.push(...computer, { type: "separator" });
  items.push(
    { label: "Open OpenBot", accelerator: SHORTCUT, click: () => show() },
    // Windows has no row of menus: what only that row held is here (start at login, updates, your servers).
    ...(process.platform === "win32"
      ? [...appItems(), { label: "Server", submenu: serverItems() }]
      : [
          { label: "Settings…", accelerator: "CommandOrControl+,", click: () => show("settings") },
          ...(updates?.state.status === "ready" ? [{ label: updates.label(), click: () => updates?.install() }] : []),
        ]),
    { type: "separator" },
    { label: "Quit OpenBot", accelerator: "CommandOrControl+Q", click: () => app.quit() },
  );
  return items;
}

// The tray glyph: the bot shape in one colour, its eyes cut out (assets/tray), or the bot
// you chose as the icon, drawn the same way by the page (`summary.glyph`).
const trayImages = new Map<string, NativeImage>();
let shownGlyph: TrayGlyph = "ready";
/** Whether the glyph shown is your chosen bot's, not the drop. */
let shownBot = false;
/** The bot whose picture is in the glyph's place (its id), if any. */
let shownMessage: string | null = null;
let shownKey = "";
let frame = 0;
let animation: ReturnType<typeof setInterval> | null = null;
let trayState = { computerOn: true, working: false, still: false };

/** A template image on macOS (it tints it for the bar); white or black elsewhere, with an amber dot when something waits. */
function trayImage(glyph: TrayGlyph, dot: boolean): NativeImage {
  if (process.platform === "darwin") return glyphImage(glyph, "template", false);
  // Windows says whether its taskbar is dark; Linux panels mostly are.
  const black = process.platform === "win32" && !nativeTheme.shouldUseDarkColorsForSystemIntegratedUI;
  return glyphImage(glyph, black ? "black" : "white", dot);
}

/** The chosen bot's glyph at 2x (40 px), if the page drew it at that size. */
function botGlyph(glyph: TrayGlyph): Buffer | null {
  const url = summary.glyph?.[glyph];
  if (!url) return null;
  const bytes = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  const { width, height } = nativeImage.createFromBuffer(bytes).getSize();
  return width === PICTURE_SIZE && height === PICTURE_SIZE ? bytes : null;
}

function glyphImage(glyph: TrayGlyph, colour: "template" | "black" | "white", dot: boolean): NativeImage {
  const key = `${glyph}|${colour}|${dot}|${summary.glyph ? "bot" : "drop"}`;
  let image = trayImages.get(key);
  if (image) return image;
  const bot = botGlyph(glyph);
  if (bot && colour === "template") {
    image = nativeImage.createFromBuffer(bot, { scaleFactor: 2 });
    image.setTemplateImage(true);
  } else if (colour === "template") {
    image = nativeImage.createFromPath(join(ASSETS, "tray", `${glyph}Template.png`));
    image.setTemplateImage(true);
  } else {
    // From its bytes: from its path, "@2x" would halve its size but not its bitmap, and
    // making the image of them fails.
    const src = nativeImage.createFromBuffer(bot ?? readFileSync(join(ASSETS, "tray", `${glyph}Template@2x.png`)));
    const { width, height } = src.getSize();
    let bitmap = tint(src.toBitmap(), colour === "black" ? [0, 0, 0] : [255, 255, 255]);
    if (dot) bitmap = addDot(bitmap, width, height);
    image = nativeImage.createFromBitmap(Buffer.from(bitmap), { width, height, scaleFactor: 2 });
  }
  trayImages.set(key, image);
  return image;
}

/** The picture of a bot that wrote to you, in its own colours; null until it is drawn, or when it is not an icon's size. */
function pictureImage(b: TrayBot, dot: boolean): NativeImage | null {
  const image = botImage(b);
  if (!image) return null;
  const bitmap = image.toBitmap({ scaleFactor: 2 });
  const { width, height } = image.getSize();
  if (width * 2 !== PICTURE_SIZE || height * 2 !== PICTURE_SIZE) return null;
  if (!dot) return image;
  const size = { width: PICTURE_SIZE, height: PICTURE_SIZE };
  return nativeImage.createFromBitmap(Buffer.from(addDot(bitmap, size.width, size.height)), { ...size, scaleFactor: 2 });
}

function reducedMotion(): boolean {
  try {
    return systemPreferences.getAnimationSettings().prefersReducedMotion;
  } catch {
    return false;
  }
}

/**
 * The picture of the bot that wrote to you, still, until you have read it. Else the glyph: an
 * outline while bots cannot use this computer; its eyes glance while a bot works.
 */
function updateTray() {
  const { enabled, status } = computerState();
  trayState = {
    computerOn: enabled && status !== "off" && status !== "error",
    working: summary.working.length > 0,
    still: reducedMotion(),
  };
  const animate = trayState.computerOn && trayState.working && !trayState.still && !summary.message?.icon;
  if (animate && !animation) {
    animation = setInterval(() => {
      frame++;
      paintTray();
    }, FRAME_MS);
  } else if (!animate && animation) {
    clearInterval(animation);
    animation = null;
    frame = 0;
  }
  paintTray();
}

function paintTray() {
  if (!tray) return;
  const glyph = glyphOf(trayState, frame);
  const { message } = summary;
  const key = `${message?.icon ?? `${glyph}|${summary.glyph?.[glyph] ?? ""}`}|${waiting > 0}`;
  if (key === shownKey) return;
  shownKey = key;
  // macOS writes the number of bots that need you beside it; the others get the dot.
  const picture = message && pictureImage(message, waiting > 0 && process.platform !== "darwin");
  shownGlyph = glyph;
  shownMessage = picture ? message.id : null;
  shownBot = !picture && !!botGlyph(glyph);
  tray.setImage(picture ?? trayImage(glyph, waiting > 0));
}

function createTray() {
  tray = new Tray(trayImage("ready", false));
  tray.on("click", () => show());
  nativeTheme.on("updated", () => {
    trayImages.clear();
    shownKey = "";
    paintTray();
  });
  refreshMenus();
}

// ---------- what the page may ask ----------

const fromServer = (e: IpcMainEvent | IpcMainInvokeEvent) => {
  const origin = serverOrigin();
  return !!origin && originOf(e.senderFrame?.url ?? "") === origin;
};
/** From the main window's page: what the tray shows and what is notified is its business alone. */
const fromMain = (e: IpcMainEvent | IpcMainInvokeEvent) => fromServer(e) && e.sender === win?.webContents;
const fromPicker = (e: IpcMainEvent | IpcMainInvokeEvent) => (e.senderFrame?.url ?? "").startsWith("file:");
const text = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");

ipcMain.on("openbot:notify", (e, n: unknown) => {
  if (!fromMain(e) || !n || typeof n !== "object") return;
  const { title, body, url } = n as Record<string, unknown>;
  const note = { title: text(title, 200), body: text(body, 500) };
  if (!note.title) return;
  // Only when no window of ours shows it in front: in front, the page itself shows what happened.
  const about = /^#?\/?bots\/([\w-]+)/.exec(text(url, 500))?.[1];
  const own = about ? botWindows.get(about) : undefined;
  const shown = !(win?.isVisible() && win.isFocused()) && !(own && !own.isDestroyed() && own.isVisible() && own.isFocused());
  if (TEST) probe.notifications.push({ ...note, shown });
  if (!shown || !Notification.isSupported()) return;
  const notification = new Notification({ ...note, icon: join(ASSETS, "icon.png") });
  const route = text(url, 500).replace(/^#\/?/, "");
  notification.on("click", () => show(route));
  notification.show();
});

// Windows draws the window's three buttons over the page's top right corner: the page says what lies under them
// now (its own ground, a view that covers the window), and they take those colours. Each window for itself.
ipcMain.on("openbot:window-buttons", (e, raw: unknown) => {
  const colors = buttonColors(raw);
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!fromServer(e) || !colors || !w || process.platform !== "win32") return;
  w.setTitleBarOverlay({ color: colors.color, symbolColor: colors.symbol, height: BUTTONS_HEIGHT });
});

ipcMain.on("openbot:waiting", (e, count: unknown) => {
  if (!fromMain(e)) return;
  waiting = Number.isInteger(count) ? Math.max(0, Math.min(999, count as number)) : 0;
  probe.waitingReports++;
  if (!TEST) app.setBadgeCount(waiting);
  refreshMenus();
});

ipcMain.on("openbot:open-bot", (e, raw: unknown) => {
  if (!fromServer(e)) return;
  const botId = text(raw, 64);
  if (/^[A-Za-z0-9_-]{1,64}$/.test(botId)) openBotWindow(botId);
});

// A bot's window was asked for another page: the main window shows it.
ipcMain.on("openbot:show-main", (e, raw: unknown) => {
  if (!fromServer(e)) return;
  const route = text(raw, 500).replace(/^#?\/?/, "");
  if (/^[\w\-/?=&%.~:+]*$/.test(route)) show(route);
});

ipcMain.on("openbot:tray", (e, raw: unknown) => {
  if (!fromMain(e)) return;
  const before = summary.glyph?.ready;
  summary = parseSummary(raw);
  // Another bot (or another look of it) as the icon: the old glyphs go.
  if (summary.glyph?.ready !== before) trayImages.clear();
  refreshMenus();
});

ipcMain.handle("openbot:computer", (e) => (fromServer(e) ? computerState() : null));

ipcMain.handle("openbot:set-computer", async (e, on: unknown) => {
  if (fromServer(e) && typeof on === "boolean") await setComputer(on);
});

/** The system's settings for a permission; asking for it first puts OpenBot on the list there. */
ipcMain.handle("openbot:permission", async (e, which: unknown) => {
  if (!fromServer(e) || process.platform !== "darwin" || (which !== "screen" && which !== "input")) return;
  const pane = which === "screen" ? "Privacy_ScreenCapture" : "Privacy_Accessibility";
  if (TEST) return void probe.external.push(pane);
  if (which === "screen") await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
  else systemPreferences.isTrustedAccessibilityClient(true);
  await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
});

/**
 * This computer's coding agents, changed from the page: only for someone at this computer, so
 * what adds a program is asked once more in a window the page cannot press.
 */
ipcMain.handle("openbot:agent", async (e, raw: unknown) => {
  const p = profiles.current;
  const what = agentRequest(raw);
  if (!fromServer(e) || !p || !what) return { error: "Not allowed." };
  const agent = agentFor(p);
  if (!agent.joined) return { error: "This computer is not connected to the server yet." };
  if (what.action === "sign-in") return openTerminal(agent, ["agents", "sign-in", what.id]);
  const question =
    what.action === "install"
      ? { message: `Install ${what.id} on this computer?`, detail: "npm downloads it. Your bots can then give it coding tasks, as you." }
      : { message: `Let your bots use ${what.name} on this computer?`, detail: `It runs as you with this command:\n\n${what.command}` };
  if (!(await confirmed(question))) return {};
  const args = what.action === "install" ? ["agents", "install", what.id] : ["agents", "add", what.name, what.command];
  const r = await agent.command(args);
  return r.code === 0 ? {} : { error: r.text.trim().split("\n").pop() || "That did not work." };
});

async function confirmed(question: { message: string; detail: string }): Promise<boolean> {
  if (TEST) {
    probe.questions.push(question);
    return probe.answer;
  }
  const options = { type: "question" as const, ...question, buttons: ["Allow", "Cancel"], defaultId: 1, cancelId: 1 };
  const r = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  return r.response === 0;
}

/** Runs one of the agent's commands in a terminal window, for a sign-in someone has to go through. */
async function openTerminal(agent: ComputerAgent, args: string[]): Promise<{ error?: string }> {
  const words = agent.commandLine(args);
  if (TEST) {
    probe.terminals.push(words);
    return {};
  }
  const cannot = { error: `Run this in a terminal: ${words.join(" ")}` };
  if (process.platform === "win32") {
    spawn("cmd.exe", ["/c", "start", "", ...words], { detached: true, stdio: "ignore" }).unref();
    return {};
  }
  const script = join(agent.home, "sign-in.command");
  writeFileSync(script, terminalScript(words), { mode: 0o700 });
  if (process.platform === "darwin") return (await shell.openPath(script)) ? cannot : {};
  for (const [terminal, flags] of LINUX_TERMINALS) {
    const started = await new Promise<boolean>((resolve) => {
      const child = spawn(terminal, [...flags, script], { detached: true, stdio: "ignore" });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    });
    if (started) return {};
  }
  return cannot;
}

ipcMain.handle("openbot:servers", (e) => (fromPicker(e) ? profiles.list().map((p) => ({ url: p.url, name: p.name })) : []));

ipcMain.handle("openbot:add-server", async (e, raw: unknown) => {
  if (!fromPicker(e)) return { error: "Not allowed." };
  const url = normalizeServer(text(raw, 300));
  if (!url) return { error: "That is not a server address." };
  try {
    const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(10_000) });
    const health = (await res.json()) as { ok?: boolean };
    if (!health.ok) throw new Error("not OpenBot");
  } catch {
    return { error: `No OpenBot server answers at ${url}.` };
  }
  watchSignIn(profiles.add(url));
  reopen();
  return {};
});

// ---------- the app ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // A second start (or an openbot:// link on Windows and Linux) comes to the running app.
  app.on("second-instance", (_e, argv) => {
    const link = argv.find((a) => a.startsWith("openbot://"));
    if (link) openLink(link);
    else show();
  });
  app.on("open-url", (e, link) => {
    e.preventDefault();
    openLink(link);
  });
  // The agents stop before the app quits, so no bot command is left running unseen.
  app.on("before-quit", (e) => {
    quitting = true;
    if (agentsStopped) return;
    e.preventDefault();
    void stopAgents().finally(() => {
      agentsStopped = true;
      app.quit();
    });
  });
  app.on("activate", () => show());
  app.on("will-quit", () => globalShortcut.unregisterAll());
  // With a tray, closing the last window keeps OpenBot running.
  app.on("window-all-closed", () => {
    if (!tray) app.quit();
  });

  void app.whenReady().then(() => {
    if (process.env.OPENBOT_DESKTOP_SERVER && !profiles.current) profiles.add(process.env.OPENBOT_DESKTOP_SERVER);
    const link = process.argv.find((a) => a.startsWith("openbot://"));
    if (link) pendingRoute = routeOfLink(link);
    if (!TEST) {
      if (process.defaultApp) app.setAsDefaultProtocolClient("openbot", process.execPath, [APP_DIR]);
      else app.setAsDefaultProtocolClient("openbot");
      if (!globalShortcut.register(SHORTCUT, () => (win?.isFocused() ? win.hide() : show()))) {
        console.warn(`The shortcut ${SHORTCUT} is taken by another app.`);
      }
    }
    // The packaged app has its icon; a development build shows it in the Dock too.
    if (process.platform === "darwin" && !app.isPackaged && !TEST) app.dock?.setIcon(join(ASSETS, "icon-mac.png"));
    // Without its tray (a desktop that has none, say) it is still an app.
    try {
      createTray();
    } catch (err) {
      console.warn("The tray could not be made:", err);
    }
    createWindow(!process.argv.includes(HIDDEN_FLAG));
    for (const p of profiles.list()) {
      watchSignIn(p);
      if (!p.computerOff) runAgent(p);
    }

    setInterval(reportPresence, 30_000);
    powerMonitor.on("lock-screen", () => {
      locked = true;
      reportPresence();
    });
    powerMonitor.on("unlock-screen", () => {
      locked = false;
      reportPresence();
    });
    app.on("web-contents-created", (_e, wc) => wc.on("did-finish-load", reportPresence));

    // A test feed (OPENBOT_UPDATE_URL) lets tests of a packaged build check updates without the internet.
    const feed = process.env.OPENBOT_UPDATE_URL;
    if (app.isPackaged && process.env.OPENBOT_NO_UPDATES !== "1" && (!TEST || feed)) {
      // Loaded only here: it reads the app's update settings, which development builds lack.
      const { autoUpdater } = require("electron-updater") as typeof import("electron-updater");
      if (feed) autoUpdater.setFeedURL({ provider: "generic", url: feed });
      updates = new Updates(autoUpdater, () => refreshMenus());
      updates.start();
    }
  });
}
