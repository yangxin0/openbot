// The desktop app against a real OpenBot server, driven by Playwright's
// Electron support: picking a server, signing in, a live notification, the
// waiting count, deep links, links to other sites, and the sign-in kept when
// the app starts again. Runs under Node (`node --test`): Playwright attaches
// to Electron over a WebSocket that fails under Bun (see LESSONS.md). The
// server runs as a Bun process. On Linux CI it runs under Xvfb.

import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { _electron, type ElectronApplication } from "playwright-core";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(desktopDir, "..", "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
/** A packaged app to test instead of the sources (its executable), e.g. release/mac-arm64/OpenBot.app/Contents/MacOS/OpenBot. */
const packaged = process.env.OPENBOT_DESKTOP_APP;
const BUN = process.env.BUN ?? "bun";
const PASSWORD = "correct-horse-battery";

let data: string;
let serverUrl: string;
let server: ChildProcess;
let desktop: ElectronApplication | null = null;
/** A local update feed for packaged builds: it offers the version they already have. */
let feedUrl = "";
const feed = createHttpServer((req, res) => {
  // electron-updater adds ?noCache=… to the file name.
  if (!/^\/latest.*\.yml$/.test(new URL(req.url ?? "/", "http://x").pathname)) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": "text/yaml" });
  res.end(
    "version: 0.1.0\nfiles:\n  - url: OpenBot.zip\n    sha512: none\n    size: 1\npath: OpenBot.zip\nsha512: none\nreleaseDate: '2026-11-30T00:00:00.000Z'\n",
  );
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

async function waitFor<T>(
  what: string,
  fn: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  ms = 15_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Signs in through the API; returns the session cookie. */
async function signIn(username: string): Promise<string> {
  const res = await fetch(`${serverUrl}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: serverUrl },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  assert.equal(res.status, 201);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

async function api(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(serverUrl + path, {
    method,
    headers: { "content-type": "application/json", cookie, origin: serverUrl },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}

/** The app under test: its own data, no real agents, updates from the local feed. */
const appEnv = (): Record<string, string> => ({
  OPENBOT_CHECK_AGENTS: "off", // never the real agents of this computer
  OPENBOT_DESKTOP_TEST: "1",
  OPENBOT_DESKTOP_DATA: join(data, "desktop"),
  ...(packaged ? { OPENBOT_UPDATE_URL: feedUrl } : {}),
});

async function launch(): Promise<ElectronApplication> {
  desktop = await _electron.launch({
    executablePath: packaged ?? electronPath,
    args: [...(packaged ? [] : [desktopDir]), ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
    env: { ...process.env, ...appEnv() } as Record<string, string>,
    timeout: 30_000,
  });
  return desktop;
}

/** The main process's test probe (OPENBOT_DESKTOP_TEST=1). */
const probe = <T,>(app: ElectronApplication, key: string): Promise<T> =>
  app.evaluate((_electron, k) => {
    const p = (globalThis as any).openbotDesktop;
    return typeof p[k] === "function" ? p[k]() : p[k];
  }, key);

before(async () => {
  data = mkdtempSync(join(tmpdir(), "openbot-desktop-smoke-"));
  await new Promise<void>((r) => feed.listen(0, "127.0.0.1", r));
  feedUrl = `http://127.0.0.1:${(feed.address() as { port: number }).port}/`;
  const env = {
    ...process.env,
    OPENBOT_DATA: join(data, "server"),
    OPENBOT_HOST: "127.0.0.1",
    OPENBOT_MOCK_MODEL: "1",
    OPENBOT_DEFAULT_MODEL: "mock/scripted",
  };
  for (const name of ["alice"]) {
    const r = spawnSync(BUN, ["src/server/main.ts", "user", "add", name, "--password-stdin"], {
      cwd: root,
      env,
      input: PASSWORD,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
  }
  const port = await freePort();
  serverUrl = `http://127.0.0.1:${port}`;
  server = spawn(BUN, ["src/server/main.ts", "serve"], { cwd: root, env: { ...env, OPENBOT_PORT: String(port) }, stdio: "ignore" });
  await waitFor("the server", () =>
    fetch(`${serverUrl}/healthz`)
      .then((r) => r.ok)
      .catch(() => false),
  );
});

after(async () => {
  await desktop?.close().catch(() => {});
  server?.kill("SIGTERM");
  feed.close();
  rmSync(data, { recursive: true, force: true });
});

test("pick a server, sign in, and use the app", async () => {
  const app = await launch();
  const picker = await app.firstWindow();
  // The first window has Grok Bot's comfortable size.
  assert.deepEqual(await probe(app, "windowSize"), [1040, 760]);
  await picker.getByLabel("Server address").fill("http://127.0.0.1:9");
  await picker.getByRole("button", { name: "Connect" }).click();
  await picker.getByText("No OpenBot server answers at http://127.0.0.1:9.").waitFor();

  // Connecting opens the server's web app in a new window with that server's session.
  const opened = app.waitForEvent("window");
  await picker.getByLabel("Server address").fill(serverUrl);
  await picker.getByRole("button", { name: "Connect" }).click();
  const page = await opened;
  await page.getByLabel("Username").fill("alice");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "New bot" }).waitFor();
  assert.equal(await probe(app, "current"), serverUrl);

  // A packaged build checks for updates (here against the local feed); a development build does not.
  // (On Linux only AppImages update, so the unpacked test build does not check.)
  if (!packaged) assert.equal(await probe(app, "updates"), null);
  else if (process.platform !== "linux") {
    await waitFor("the update check", async () => (await probe<{ status: string } | null>(app, "updates"))?.status === "none");
  }

  // The page gets the bridge, never Node.
  assert.deepEqual(await page.evaluate(() => [typeof (window as any).openbotDesktop?.notify, typeof (window as any).require]), [
    "function",
    "undefined",
  ]);

  // The web app reports what waits for approval; the tray shows the count.
  await waitFor("a waiting report", async () => (await probe<number>(app, "waitingReports")) > 0);
  await page.evaluate(() => (window as any).openbotDesktop.setWaiting(3));
  await waitFor("the count", async () => (await probe<number>(app, "waiting")) === 3);

  // The tray menu lists recent bots (from the page), then this computer, Open, Settings and Quit.
  await page.evaluate(() =>
    (window as any).openbotDesktop.setTray({
      recent: [
        { id: "b1", name: "Ops", what: "Run a command", icon: null, needs: true },
        { id: "b2", name: "Writer", what: "", icon: null, needs: false },
      ],
      needs: [],
      working: [],
      here: [],
    }),
  );
  const tray = await waitFor("the tray menu", async () => {
    const t = await probe<{ glyph: string; menu: string[] }>(app, "tray");
    return t.menu.includes("Recent bots") ? t : null;
  });
  const expected = ["Ops", "Writer", "Open OpenBot", "Settings…", "Quit OpenBot"];
  if (process.platform === "darwin") expected.push("This Mac is a computer");
  for (const item of expected) assert.ok(tray.menu.includes(item), item);

  // Windows and Linux make the tray's picture another way; it is checked everywhere.
  assert.deepEqual(await probe(app, "otherTray"), [
    { width: 20, height: 20 },
    { width: 20, height: 20 },
  ]);

  // A picture that is not an icon's size (it would cover the menu bar) leaves the glyph there.
  const wide = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 40;
    return canvas.toDataURL("image/png");
  });
  const trayNow = () => probe<{ message: string | null; summary: { message: { id: string } | null } }>(app, "tray");
  await page.evaluate((icon) => {
    const list = { recent: [], needs: [], working: [], here: [] };
    (window as any).openbotDesktop.setTray({ ...list, message: { id: "b1", name: "Ops", what: "", icon, needs: false } });
  }, wide);
  await waitFor("the picture that is too wide", async () => (await trayNow()).summary.message);
  assert.equal((await trayNow()).message, null);

  // Alice's bot asks for a secret: the server's live notification becomes a native one
  // (the window is hidden in tests, so it is shown).
  const alice = await signIn("alice");
  const writer = await api(alice, "POST", "/api/bots", { name: "Writer" });
  await api(alice, "POST", `/api/bots/${writer.id}/inbox`, { text: "/vault-request deploy-key secret to publish" });
  const notes = await waitFor("the notification", async () => {
    const n = await probe<{ title: string; body: string; shown: boolean }[]>(app, "notifications");
    return n.length ? n : null;
  });
  // Its chat is the open one, so what it wrote is read. Scout's is not open: its picture takes the icon's place.
  await waitFor("the open chat", () => page.evaluate((id) => location.hash === `#/bots/${id}`, writer.id));
  const scout = await api(alice, "POST", "/api/bots", { name: "Scout", color: "#f0383e", shape: "pebble" });
  await api(alice, "POST", `/api/bots/${scout.id}/inbox`, { text: "hello" });
  await waitFor("Scout's picture", async () => (await trayNow()).message === scout.id);
  assert.deepEqual((await probe<object[]>(app, "otherTray"))[2], { width: 20, height: 20 });
  // Read on another device, the glyph is back.
  const [{ createdAt }] = (
    (await api(alice, "GET", `/api/bots/${scout.id}/messages`)) as { messages: { createdAt: number }[] }
  ).messages.slice(-1);
  await api(alice, "PATCH", `/api/bots/${scout.id}`, { readAt: createdAt });
  await waitFor("the glyph", async () => (await trayNow()).message === null);

  assert.deepEqual(notes[0], { title: "Writer asks for “deploy-key”", body: "Open OpenBot to add it to your vault.", shown: true });

  // openbot:// links open pages of the web app.
  await app.evaluate((_electron, link) => (globalThis as any).openbotDesktop.openLink(link), "openbot://settings");
  await page.getByRole("heading", { name: "Settings" }).waitFor();

  // Settings, General: Scout as the icon, drawn by the page in one colour; then the drop again.
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Scout", exact: true }).click();
  await waitFor("Scout as the icon", async () => (await probe<{ bot: boolean }>(app, "tray")).bot);
  assert.equal(((await api(alice, "GET", "/api/users/me")) as { trayBot: string }).trayBot, scout.id);
  assert.deepEqual((await probe<object[]>(app, "otherTray")).slice(0, 2), [
    { width: 20, height: 20 },
    { width: 20, height: 20 },
  ]);
  await settings.getByRole("button", { name: "OpenBot", exact: true }).click();
  await waitFor("the drop again", async () => !(await probe<{ bot: boolean }>(app, "tray")).bot);

  // Other sites open in the browser, not in the app.
  await page.evaluate(() => window.open("https://example.com/docs"));
  await page.evaluate(() => {
    location.href = "https://example.com/elsewhere";
  });
  await waitFor("external links", async () => (await probe<string[]>(app, "external")).length === 2);
  assert.deepEqual(await probe(app, "external"), ["https://example.com/docs", "https://example.com/elsewhere"]);
  assert.equal(new URL(page.url()).origin, serverUrl);

  // Signed in, the app is one of your computers: it paired by itself and runs the real agent.
  assert.equal((await probe<{ enabled: boolean }>(app, "computer")).enabled, true);
  await app.evaluate((_electron, link) => (globalThis as any).openbotDesktop.openLink(link), "openbot://computers");
  await page.getByText(/Bots can use this computer as/).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "Stop letting bots use it" }).waitFor();
  await waitFor("the computer online", async () =>
    ((await api(alice, "GET", "/api/computers")) as { online: boolean }[]).some((c) => c.online),
  );

  // Its coding agents, changed from the page: asked once more in a window the page cannot press.
  const ask = (what: object) => page.evaluate((w) => (window as any).openbotDesktop.agent(w), what);
  const goose = async () =>
    (
      (await api(alice, "GET", "/api/computers")) as { capabilities: { acp: { id: string; command: string }[] } }[]
    )[0].capabilities.acp.find((a) => a.id === "goose");
  const add = { action: "add", name: "Goose", command: "node goose.js acp" };
  assert.deepEqual(await ask(add), {}); // "Cancel"
  assert.equal(await goose(), undefined);
  assert.deepEqual(await probe(app, "questions"), [
    {
      message: "Let your bots use Goose on this computer?",
      detail: "It runs as you with this command:\n\nnode goose.js acp",
    },
  ]);
  await app.evaluate(() => {
    (globalThis as any).openbotDesktop.answer = true;
  });
  assert.deepEqual(await ask(add), {});
  assert.equal((await waitFor("the added agent", goose)).command, "node goose.js acp");
  assert.match((await ask({ ...add, name: "Nothing", command: "no-such-program-here" })).error, /no program "no-such-program-here"/);
  assert.deepEqual(await ask({ action: "run", id: "x" }), { error: "Not allowed." });
  assert.deepEqual(await ask({ action: "sign-in", id: "claude" }), {});
  const [terminal] = await probe<string[][]>(app, "terminals");
  assert.deepEqual(terminal.slice(terminal.indexOf("agents"), terminal.indexOf("agents") + 3), ["agents", "sign-in", "claude"]);

  await app.close();
  desktop = null;
});

test("starting again opens the same server, still signed in, with the agent running", async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await page.getByRole("button", { name: "New bot" }).waitFor({ timeout: 15_000 });
  assert.equal(new URL(page.url()).origin, serverUrl);
  const alice = await signIn("alice");
  // The agent stopped with the app, and starts again with it (no second pairing).
  await waitFor(
    "the computer online again",
    async () => {
      const list = (await api(alice, "GET", "/api/computers")) as { online: boolean }[];
      return list.length === 1 && list[0].online;
    },
    30_000,
  );
  // The page shows it online too, without a reload (it started before the agent connected).
  await page.evaluate(() => {
    location.hash = "#/computers";
  });
  await page
    .locator(".computer-sets")
    .getByText(/^Online/)
    .waitFor({ timeout: 15_000 });

  // Switching it off stops the agent.
  await page.evaluate(() => {
    location.hash = "#/computers";
  });
  await page.getByRole("button", { name: "Stop letting bots use it" }).click();
  await page.getByText("Bots cannot use this computer.").waitFor();
  await waitFor("the computer offline", async () => !((await api(alice, "GET", "/api/computers")) as { online: boolean }[])[0].online);
  await app.close();
  desktop = null;
});

test("New window opens a bot's chat alone, one window for each bot", async () => {
  const app = await launch();
  // Whatever happens, the app is closed: left open, it keeps the next start from running.
  try {
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "New bot" }).waitFor({ timeout: 15_000 });
    const row = page.locator(".nav-row").first();
    const name = ((await row.locator(".nav-name").textContent()) ?? "").trim();
    await row.click({ button: "right" });
    const opened = app.waitForEvent("window");
    await page.getByRole("menuitem", { name: "New window" }).click();
    const alone = await opened;
    await alone.locator(".composer textarea").waitFor({ timeout: 15_000 });
    // The chat alone, in a window as wide as a phone and as tall as the main one.
    assert.match(alone.url(), /\/\?window=bot#\/bots\/[\w-]+$/);
    assert.equal(await alone.locator("nav.sidebar").count(), 0);
    assert.equal(((await alone.locator(".nameplate").textContent()) ?? "").trim().startsWith(name), true);
    const windows = () => probe<{ id: string; size: number[] }[]>(app, "botWindows");
    assert.deepEqual(
      (await windows()).map((w) => w.size),
      [[520, 760]],
    );
    // Only the main window's page speaks for the tray: what a bot's window reports is not taken.
    const reports = await probe<number>(app, "waitingReports");
    await alone.evaluate(() => (window as any).openbotDesktop.setWaiting(7));
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await probe<number>(app, "waitingReports"), reports);

    // Asked again, the same window: no second one.
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "New window" }).click();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(app.windows().length, 2);
    assert.equal((await windows()).length, 1);

    // Another page asked for in it goes to the main window; the bot's window stays with its bot.
    await alone.evaluate(() => {
      location.hash = "#/templates";
    });
    await waitFor("the main window on that page", () => page.evaluate(() => location.hash === "#/templates"));
    await waitFor("the bot's window back on its bot", () => alone.evaluate(() => location.hash.startsWith("#/bots/")));

    // Closing it leaves the main window as it is.
    await alone.close();
    await waitFor("the bot's window gone", async () => (await windows()).length === 0);
    assert.equal(app.windows().length, 1);
  } finally {
    await app.close();
    desktop = null;
  }
});

test("started without its window (at login), the page knows that nobody looks at it", async () => {
  // Not with Playwright: it makes every page believe it is visible.
  const port = await freePort();
  const app = spawn(
    packaged ?? electronPath,
    [
      ...(packaged ? [] : [desktopDir]),
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      `--remote-debugging-port=${port}`,
      "--hidden",
    ],
    { env: { ...process.env, ...appEnv() }, stdio: "ignore" },
  );
  try {
    const target = await waitFor("the page", async () => {
      const list = (await fetch(`http://127.0.0.1:${port}/json/list`)
        .then((r) => r.json())
        .catch(() => [])) as { type: string; url: string; webSocketDebuggerUrl: string }[];
      return list.find((t) => t.type === "page" && t.url.startsWith(serverUrl));
    });
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r));
    const state = await new Promise((resolve) => {
      ws.addEventListener("message", (e) => resolve(JSON.parse(String(e.data)).result.result.value));
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.visibilityState" } }));
    });
    ws.close();
    assert.equal(state, "hidden");
  } finally {
    const gone = new Promise((r) => app.once("exit", r));
    app.kill("SIGKILL"); // no agent runs: it was switched off
    await gone;
  }
});
