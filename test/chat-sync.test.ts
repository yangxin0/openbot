// A chat on a device must end up with every message the server has, also when its live
// socket went away and messages arrived meanwhile, and must say "offline" only while it is
// (both seen on a slow, relayed link: the developer's MacBook lacked five messages that the
// server and their other Mac had, and kept saying it was offline while messages arrived).
// The app follows its numbered list of changes on the live socket (the canvas's "Messages on
// every device" board); test/live.test.ts plays the app's side with a plain socket.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type WebSocketRoute } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";

const chrome = detectBrowser(null, realEnv());
const ALIVE = 300;
const SILENT = 1200;
let app: App;
let cookie = "";

beforeAll(async () => {
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    // Signs of life come quickly here, so a dead connection shows within the test's time.
    { routes: await webRoutes(), live: { aliveMs: ALIVE, silentMs: SILENT } },
  );
  const signup = await fetch(`${app.url}/api/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "password123" }),
  });
  cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0];
});

afterAll(() => app.stop());

const call = (method: string, path: string, body?: unknown) =>
  fetch(app.url + path, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => (r.status === 204 ? null : r.json()));

/** A bot that answers each message with "Echo: <message>". */
async function newBot(name: string) {
  const bot = await call("POST", "/api/bots", { name });
  const say = async (text: string) => {
    await call("POST", `/api/bots/${bot.id}/inbox`, { text });
    await app.runner.idle(bot.id);
  };
  return { id: bot.id as string, say };
}

interface HeldSocket {
  page: WebSocketRoute;
  server: WebSocketRoute;
  /** Nothing from the server arrives any more, as on a connection that died without a word. */
  mute: boolean;
  /** Loses a message from the server on the way (asked for each one). */
  drop: (frame: any) => boolean;
  /** What the app said. */
  said: any[];
}

/** A signed-in page whose live sockets the test holds: it can cut them, silence them, lose a message. */
async function openApp(browser: Browser) {
  const ctx = await browser.newContext();
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: app.url }]);
  const page = await ctx.newPage();
  const sockets: HeldSocket[] = [];
  // While set, what the app says on a new socket waits: the server does not know yet where it is.
  let gate: Promise<void> | null = null;
  await page.routeWebSocket(/\/api\/ws$/, (ws) => {
    const server = ws.connectToServer();
    const held: HeldSocket = { page: ws, server, mute: false, drop: () => false, said: [] };
    sockets.push(held);
    const wait = gate;
    server.onMessage((message) => {
      if (held.mute || held.drop(JSON.parse(String(message)))) return;
      ws.send(message);
    });
    ws.onMessage(async (message) => {
      held.said.push(JSON.parse(String(message)));
      if (wait) await wait;
      server.send(message);
    });
  });
  /** Holds back what the app says on sockets opened from now on; returns how to let it through. */
  const holdHello = () => {
    let release = () => {};
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      gate = null;
      release();
    };
  };
  /** Requests for data, as "GET /api/...". */
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) asked.push(`${r.method()} ${r.url().replace(app.url, "")}`);
  });
  return { page, sockets, asked, holdHello };
}

async function waitFor(ok: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

describe.skipIf(!chrome)("a chat that lost its live socket", () => {
  test("gets what it missed on its live socket, in order, and asks for no list or page again", async () => {
    const bot = await newBot("Gap");
    const say = bot.say;
    await say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, sockets, asked } = await openApp(browser);

      await page.goto(`${app.url}/#/bots/${bot.id}`);
      const transcript = page.locator(".transcript");
      await transcript.getByText("Echo: one").waitFor();
      await waitFor(() => sockets.length === 1);
      await page.waitForTimeout(300); // what the app asks for when it starts is over
      // Starting, it asked for no list: the socket brought the bots, computers and cards.
      const lists = /^GET \/api\/(bots|computers|approvals|vault-requests|users\/me)$|\/inbox$/;
      expect(asked.filter((a) => lists.test(a))).toEqual([]);
      expect(sockets[0].said[0]).toEqual({ type: "hello", have: null });

      // The live socket goes away; meanwhile the bot gets and answers "two".
      asked.length = 0;
      await sockets[0].page.close();
      await sockets[0].server.close();
      await say("two");
      // The page connects again by itself and says how far it is; "three" arrives after that.
      await waitFor(() => sockets.length === 2);
      await say("three");
      await transcript.getByText("Echo: three").waitFor();
      await transcript.getByText("Echo: two").waitFor({ timeout: 15_000 });
      const text = (await transcript.textContent()) ?? "";
      const at = ["Echo: one", "Echo: two", "Echo: three"].map((t) => text.indexOf(t));
      expect(at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1]))).toBe(true);
      // What it missed came on the socket: no list and no page of messages was asked for.
      await page.waitForTimeout(500);
      expect(asked.filter((a) => a.startsWith("GET "))).toEqual([]);
      // It said how far it was: the number of the last change it had.
      const hello = sockets[1].said[0];
      expect(hello.type).toBe("hello");
      expect(hello.have.seq).toBeGreaterThan(0);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("notices a message that was lost on the way, and gets it", async () => {
    const bot = await newBot("Lossy");
    await bot.say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, sockets, asked } = await openApp(browser);
      const transcript = page.locator(".transcript");
      await page.goto(`${app.url}/#/bots/${bot.id}`);
      await transcript.getByText("Echo: one").waitFor();
      await waitFor(() => sockets.length === 1);
      await page.waitForTimeout(300);
      asked.length = 0;

      // The answer to "two" never arrives; what comes after it does.
      let lost = 0;
      sockets[0].drop = (frame) => {
        const mine = frame.type === "message" && JSON.stringify(frame).includes("Echo: two");
        if (mine) lost++;
        return mine;
      };
      await bot.say("two");
      // The next change has a number that is not the next one: the app connects again from
      // the number it has, and gets what it lacks. (The words showed while they streamed; a
      // message is what stays.)
      await waitFor(() => sockets.length === 2);
      expect(lost).toBe(1);
      await waitFor(() => sockets[1].said.length > 0);
      expect(sockets[1].said[0].have.seq).toBeGreaterThan(0);
      await page.waitForTimeout(500);
      await transcript.getByText("Echo: two").waitFor({ timeout: 10_000 });
      expect(asked.filter((a) => a.startsWith("GET "))).toEqual([]);
      const text = (await transcript.textContent()) ?? "";
      expect(text.indexOf("Echo: two")).toBeGreaterThan(text.indexOf("Echo: one"));
      expect(text.split("Echo: two").length).toBe(2);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("notices a connection that died without a word, and connects again", async () => {
    const bot = await newBot("Silent");
    await bot.say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, sockets } = await openApp(browser);
      const transcript = page.locator(".transcript");
      await page.goto(`${app.url}/#/bots/${bot.id}`);
      await transcript.getByText("Echo: one").waitFor();
      await waitFor(() => sockets.length === 1);
      // While the connection lives, both sides say so, and it stays.
      await waitFor(() => sockets[0].said.filter((m) => m.type === "alive").length >= 2);
      await page.waitForTimeout(SILENT * 2);
      expect(sockets.length).toBe(1);

      // Nothing arrives any more, and nothing says that the connection is closed.
      sockets[0].mute = true;
      const since = Date.now();
      await bot.say("two");
      await waitFor(() => sockets.length === 2, SILENT * 5);
      expect(Date.now() - since).toBeGreaterThan(SILENT * 0.7);
      await transcript.getByText("Echo: two").waitFor({ timeout: 10_000 });
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("keeps a message that arrives while the chat's first page is on its way", async () => {
    const other = await newBot("Elsewhere");
    const bot = await newBot("Early");
    await bot.say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, sockets } = await openApp(browser);
      const transcript = page.locator(".transcript");
      await page.goto(`${app.url}/#/bots/${other.id}`);
      await waitFor(() => sockets.length === 1);
      await page.locator(".composer").waitFor();

      // The page of messages is made by the server now, and arrives late (a slow link).
      let arrive = () => {};
      const late = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      let made = () => {};
      const fetched = new Promise<void>((resolve) => {
        made = resolve;
      });
      await page.route(`**/api/bots/${bot.id}/messages*`, async (route) => {
        const response = await route.fetch();
        made();
        await late;
        await route.fulfill({ response });
      });
      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, bot.id);
      await fetched;
      // "two" is answered while that page is still on its way: it comes live, before the page.
      await bot.say("two");
      await page.waitForTimeout(300);
      arrive();
      await transcript.getByText("Echo: one").waitFor();
      await transcript.getByText("Echo: two").waitFor({ timeout: 5000 });
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("a chat opened before the app follows its changes lacks nothing that came in between", async () => {
    const bot = await newBot("Between");
    await bot.say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, sockets, asked, holdHello } = await openApp(browser);
      const transcript = page.locator(".transcript");
      await page.goto(`${app.url}/#/bots/${bot.id}`);
      await transcript.getByText("Echo: one").waitFor();
      await page.waitForTimeout(800); // the copy is written a moment after the messages arrive

      // Started again, the app shows its copy and asks for the chat's newer messages at once;
      // its live socket is slower, and "two" is answered before the server knows where it is.
      const release = holdHello();
      asked.length = 0;
      await page.reload();
      await transcript.getByText("Echo: one").waitFor();
      await waitFor(() => asked.some((a) => a.includes("/messages?after=")));
      await page.waitForTimeout(300);
      await bot.say("two");
      expect(await transcript.getByText("Echo: two").count()).toBe(0);
      release();
      // The fresh copy says the chat has a newer message than the app holds: it asks once more.
      await transcript.getByText("Echo: two").waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      expect(asked.filter((a) => a.includes("/messages?")).length).toBe(2);
      expect(sockets.length).toBe(2);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("too far behind, the app takes a fresh copy: a chat cleared meanwhile is empty, others are asked for", async () => {
    const gone = await newBot("Wiped");
    const kept = await newBot("Grown");
    await gone.say("old words");
    await kept.say("k1");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, sockets, asked, holdHello } = await openApp(browser);
      const transcript = page.locator(".transcript");
      // The app holds both chats.
      await page.goto(`${app.url}/#/bots/${kept.id}`);
      await transcript.getByText("Echo: k1").waitFor();
      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, gone.id);
      await transcript.getByText("Echo: old words").waitFor();
      await waitFor(() => sockets.length === 1);
      await page.waitForTimeout(300);

      // Its socket is away while one chat is cleared, the other gets a message, and more
      // happens than the server keeps a list of.
      const release = holdHello();
      await sockets[0].page.close();
      await sockets[0].server.close();
      expect(await call("DELETE", `/api/bots/${gone.id}/messages`)).toBeNull();
      await kept.say("k2");
      const owner = app.store.bot(kept.id)!.user_id;
      for (let i = 0; i < 1100; i++) app.events.toUser(owner, { type: "memories.changed", botId: `none${i}` });
      await waitFor(() => sockets.length === 2);
      asked.length = 0;
      release();

      // It cannot go on from its number. The fresh copy says what each chat's newest message
      // is: the cleared one has none, the other one is ahead of what the app holds.
      await transcript.getByText("Echo: old words").waitFor({ state: "detached", timeout: 10_000 });
      // Each of the two chats it holds was asked for once; no list was.
      await waitFor(() => asked.filter((a) => a.includes("/messages?")).length >= 2);
      await page.waitForTimeout(300);
      const pages = asked.filter((a) => a.includes("/messages?"));
      expect(pages.filter((a) => a.includes(gone.id)).length).toBe(1);
      expect(pages.filter((a) => a.includes(kept.id)).length).toBe(1);
      const lists = /^GET \/api\/(bots|computers|approvals|vault-requests|users\/me)$|\/inbox$/;
      expect(asked.filter((a) => lists.test(a))).toEqual([]);
      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, kept.id);
      await transcript.getByText("Echo: k2").waitFor({ timeout: 10_000 });
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("says it is offline only while it is: one failed request does not leave the note", async () => {
    const alpha = await newBot("Alpha");
    const beta = await newBot("Beta");
    await alpha.say("a1");
    await beta.say("b1");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, sockets } = await openApp(browser);
      const transcript = page.locator(".transcript");
      const note = page.getByText("You're offline. Showing saved messages.");
      // Both chats have been open, so the page holds a copy of each.
      await page.goto(`${app.url}/#/bots/${alpha.id}`);
      await transcript.getByText("Echo: a1").waitFor();
      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, beta.id);
      await transcript.getByText("Echo: b1").waitFor();
      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, alpha.id);
      await transcript.getByText("Echo: a1").waitFor();
      await waitFor(() => sockets.length === 1);

      // Opening Beta again, its request for messages fails on the way (as on a lossy link);
      // the live socket stays up.
      const lost = page.waitForEvent("requestfailed", (r) => r.url().includes(`/api/bots/${beta.id}/messages`));
      await page.route(`**/api/bots/${beta.id}/messages*`, (route) => route.abort("failed"));
      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, beta.id);
      await lost;
      await page.unroute(`**/api/bots/${beta.id}/messages*`);

      // A message still arrives live: the page is not offline, and must not say so.
      await beta.say("b2");
      await transcript.getByText("Echo: b2").waitFor();
      expect(sockets.length).toBe(1);
      await page.waitForTimeout(500);
      expect(await note.count()).toBe(0);

      // When the live socket is really gone, it says so, until the socket is back.
      await sockets[0].page.close();
      await sockets[0].server.close();
      await note.waitFor();
      await waitFor(() => sockets.length === 2);
      await note.waitFor({ state: "detached" });
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("a copy saved by an older version shows at once, while the server answers slowly", async () => {
    const bot = await newBot("Kept");
    await bot.say("k0");
    await bot.say("k1");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page } = await openApp(browser);
      const transcript = page.locator(".transcript");
      await page.goto(`${app.url}/#/bots/${bot.id}`);
      await transcript.getByText("Echo: k1").waitFor();
      await page.waitForTimeout(800); // the copy is written a moment after the messages arrive

      // The copy as an older version saved it: without `upTo`, and with a hole ("Echo: k0").
      const kept = await page.evaluate(async (id) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const r = indexedDB.open("openbot-history");
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        const ask = <T>(req: IDBRequest<T>) =>
          new Promise<T>((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
        const keys = await ask(db.transaction("lists").objectStore("lists").getAllKeys());
        const key = keys.find((k) => String(k).endsWith(`|bot|${id}|main`));
        if (key === undefined) return 0;
        const saved = await ask(db.transaction("lists").objectStore("lists").get(key));
        delete saved.upTo;
        saved.messages = saved.messages.filter((m: { content: unknown }) => !JSON.stringify(m.content).includes("Echo: k0"));
        await ask(db.transaction("lists", "readwrite").objectStore("lists").put(saved, key));
        return saved.messages.length as number;
      }, bot.id);
      expect(kept).toBeGreaterThan(0);

      // The server answers slowly, as over a relay; the saved messages show meanwhile.
      let answer = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await page.route(`**/api/bots/${bot.id}/messages*`, async (route) => {
        await answered;
        await route.continue();
      });
      await page.reload();
      await transcript.getByText("Echo: k1").waitFor({ timeout: 5000 });
      expect(await page.getByText("Loading…").count()).toBe(0);

      expect(await transcript.getByText("Echo: k0").count()).toBe(0);

      // Once the server answers, the chat has all it has: the hole is filled.
      await bot.say("k2");
      answer();
      await transcript.getByText("Echo: k2").waitFor();
      await transcript.getByText("Echo: k0").waitFor();
    } finally {
      await browser.close();
    }
  }, 60_000);
});
