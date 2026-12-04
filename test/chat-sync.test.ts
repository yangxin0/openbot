// A chat on a device must end up with every message the server has, also when its live
// socket went away and messages arrived meanwhile, and must say "offline" only while it is
// (both seen on a slow, relayed link: the developer's MacBook lacked five messages that the
// server and their other Mac had, and kept saying it was offline while messages arrived).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type WebSocketRoute } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let cookie = "";

beforeAll(async () => {
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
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

/** A signed-in page whose live sockets the test holds (it can cut them). */
async function openApp(browser: Browser) {
  const ctx = await browser.newContext();
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: app.url }]);
  const page = await ctx.newPage();
  const sockets: { page: WebSocketRoute; server: WebSocketRoute }[] = [];
  await page.routeWebSocket(/\/api\/ws$/, (ws) => {
    sockets.push({ page: ws, server: ws.connectToServer() });
  });
  return { page, sockets };
}

async function waitFor(ok: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

describe.skipIf(!chrome)("a chat that lost its live socket", () => {
  test("gets every message back, also when a live one arrives before it has caught up", async () => {
    const bot = await newBot("Gap");
    const say = bot.say;
    await say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, sockets } = await openApp(browser);
      const asked: string[] = [];
      page.on("request", (r) => {
        if (r.url().includes("/messages")) asked.push(r.url().replace(app.url, ""));
      });
      // Over a slow link the page's lists answer late; here only once the socket came back.
      let slow = false;
      await page.route(/\/api\/bots$/, async (route) => {
        if (slow) await Bun.sleep(2500);
        await route.continue();
      });

      await page.goto(`${app.url}/#/bots/${bot.id}`);
      await page.locator(".transcript").getByText("Echo: one").waitFor();
      await waitFor(() => sockets.length === 1);

      // The live socket goes away; meanwhile the bot gets and answers "two".
      slow = true;
      await sockets[0].page.close();
      await sockets[0].server.close();
      await say("two");
      // The page connects again by itself; "three" arrives live before it has caught up.
      await waitFor(() => sockets.length === 2);
      await say("three");
      await page.locator(".transcript").getByText("Echo: three").waitFor();
      // It catches up from the last message it fetched, not from "three", which came live.
      const transcript = page.locator(".transcript");
      await transcript.getByText("Echo: two").waitFor({ timeout: 15_000 });
      const { messages } = (await call("GET", `/api/bots/${bot.id}/messages?limit=50`)) as {
        messages: { id: number; content: unknown }[];
      };
      const fetched = messages.find((m) => JSON.stringify(m.content).includes("Echo: one"))?.id;
      expect(asked.filter((a) => a.includes("after="))).toEqual([`/api/bots/${bot.id}/messages?after=${fetched}&limit=500`]);
      const text = (await transcript.textContent()) ?? "";
      const at = ["Echo: one", "Echo: two", "Echo: three"].map((t) => text.indexOf(t));
      expect(at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1]))).toBe(true);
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
          const r = indexedDB.open("openbot-history", 1);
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
