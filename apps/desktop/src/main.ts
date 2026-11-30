// OpenBot for macOS, Windows and Linux: the web app of the user's own OpenBot
// server in a window, with native notifications, a tray (or menu bar) icon
// that shows what waits for approval, a global shortcut, starting at login and
// openbot:// links. The page only ever shows the chosen server; other links
// open in the default browser.

import { join } from "node:path";
import {
  app,
  BrowserWindow,
  globalShortcut,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  nativeImage,
  session,
  shell,
  Tray,
} from "electron";
import { autostartEnabled, HIDDEN_FLAG, setAutostart } from "./autostart.ts";
import { normalizeServer, type Profile, Profiles, routeOfLink } from "./profiles.ts";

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
let quitting = false;
/** A page to open once the server's web app is loaded (from a link that started the app). */
let pendingRoute: string | null = null;

/** What tests can look at (OPENBOT_DESKTOP_TEST=1). */
const probe = {
  notifications: [] as { title: string; body: string; shown: boolean }[],
  external: [] as string[],
  waitingReports: 0,
  waiting: () => waiting,
  openLink: (link: string) => openLink(link),
  current: () => profiles.current?.url ?? null,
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

function createWindow(showNow: boolean) {
  const profile = profiles.current;
  const w = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 380,
    minHeight: 520,
    title: "OpenBot",
    show: false,
    icon: join(ASSETS, "icon.png"),
    webPreferences: {
      preload: join(APP_DIR, "dist", "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      partition: profile?.partition ?? "picker",
    },
  });
  win = w;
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
  const old = win;
  win = null;
  if (old) {
    old.removeAllListeners("close");
    old.destroy();
  }
  createWindow(true);
  refreshMenus();
}

function openLink(link: string) {
  const route = routeOfLink(link);
  if (route === null) return;
  if (win && profiles.current) show(route);
  else pendingRoute = route;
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

function refreshMenus() {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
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
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: waiting ? `${waiting} waiting for your approval` : "Nothing waits for you", enabled: waiting > 0, click: () => show() },
      { label: "Open OpenBot", accelerator: SHORTCUT, click: () => show() },
      { type: "separator" },
      { label: "Server", submenu: serverItems() },
      {
        label: "Start at login",
        type: "checkbox",
        checked: !TEST && autostartEnabled(app),
        enabled: !TEST,
        click: (item) => setAutostart(app, item.checked),
      },
      { type: "separator" },
      { label: "Quit OpenBot", click: () => app.quit() },
    ]),
  );
}

function createTray() {
  const image = nativeImage.createFromPath(join(ASSETS, "icon.png")).resize({ width: 18, height: 18 });
  tray = new Tray(image);
  tray.on("click", () => show());
  refreshMenus();
}

// ---------- what the page may ask ----------

const fromServer = (e: IpcMainEvent | IpcMainInvokeEvent) => {
  const origin = serverOrigin();
  return !!origin && originOf(e.senderFrame?.url ?? "") === origin;
};
const fromPicker = (e: IpcMainEvent | IpcMainInvokeEvent) => (e.senderFrame?.url ?? "").startsWith("file:");
const text = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");

ipcMain.on("openbot:notify", (e, n: unknown) => {
  if (!fromServer(e) || !n || typeof n !== "object") return;
  const { title, body, url } = n as Record<string, unknown>;
  const note = { title: text(title, 200), body: text(body, 500) };
  if (!note.title) return;
  // Only when the window is not in front: in front, the page itself shows what happened.
  const shown = !(win?.isVisible() && win.isFocused());
  if (TEST) probe.notifications.push({ ...note, shown });
  if (!shown || !Notification.isSupported()) return;
  const notification = new Notification({ ...note, icon: join(ASSETS, "icon.png") });
  const route = text(url, 500).replace(/^#\/?/, "");
  notification.on("click", () => show(route));
  notification.show();
});

ipcMain.on("openbot:waiting", (e, count: unknown) => {
  if (!fromServer(e)) return;
  waiting = Number.isInteger(count) ? Math.max(0, Math.min(999, count as number)) : 0;
  probe.waitingReports++;
  if (!TEST) app.setBadgeCount(waiting);
  refreshMenus();
});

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
  profiles.add(url);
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
  app.on("before-quit", () => {
    quitting = true;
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
    createTray();
    createWindow(!process.argv.includes(HIDDEN_FLAG));
  });
}
