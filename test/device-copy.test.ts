// The copy a device keeps (src/web/history.ts): one record per message, saved together with
// the number of the last change it stands for, and what the screen shows (the canvas's
// "Messages on every device" board). A chat with 500 messages used to be written again in
// full for each new one, and an app that started again asked for everything.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let cookie = "";
let browser: Browser;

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
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
});

afterAll(async () => {
  await browser?.close();
  await app.stop();
}, 15_000);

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

interface Device {
  ctx: BrowserContext;
  page: Page;
  /** Requests for data, as "GET /api/...". */
  asked: string[];
  /** What the app said first on each live socket it opened. */
  hellos: any[];
}

/** A signed-in device: its copy stays between pages of the same device. */
async function device(): Promise<Device> {
  const ctx = await browser.newContext();
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: app.url }]);
  const d: Device = { ctx, page: null as unknown as Page, asked: [], hellos: [] };
  ctx.on("request", (r) => {
    if (r.url().includes("/api/")) d.asked.push(`${r.method()} ${r.url().replace(app.url, "")}`);
  });
  ctx.on("page", (page) => {
    page.on("websocket", (ws) => {
      let first = true;
      ws.on("framesent", (f) => {
        if (first) d.hellos.push(JSON.parse(String(f.payload)));
        first = false;
      });
    });
  });
  d.page = await ctx.newPage();
  return d;
}

const go = (page: Page, botId: string) =>
  page.evaluate((id) => {
    location.hash = `#/bots/${id}`;
  }, botId);

/** Long enough for the copy to be written after the last change. */
const SAVED = 900;

const lists = /^GET \/api\/(bots|computers|approvals|vault-requests|users\/me)$|\/inbox$/;

describe.skipIf(!chrome)("the copy on a device", () => {
  test("started again, the app goes on from the number its copy stands for", async () => {
    const bot = await newBot("Resumed");
    await bot.say("one");
    const d = await device();
    try {
      const transcript = d.page.locator(".transcript");
      await d.page.goto(`${app.url}/#/bots/${bot.id}`);
      await transcript.getByText("Echo: one").waitFor();
      await d.page.waitForTimeout(SAVED);
      expect(d.hellos).toEqual([{ type: "hello", have: null }]);
      await d.page.close();

      // While the app is closed, the bot answers "two".
      await bot.say("two");
      d.asked.length = 0;
      d.page = await d.ctx.newPage();
      await d.page.goto(`${app.url}/#/bots/${bot.id}`);
      await d.page.locator(".transcript").getByText("Echo: two").waitFor({ timeout: 10_000 });
      await d.page.waitForTimeout(500);
      // It said where its copy was, and got what it missed on the socket: no list, no page.
      expect(d.hellos.length).toBe(2);
      expect(d.hellos[1].have.seq).toBeGreaterThan(0);
      expect(d.asked.filter((a) => lists.test(a))).toEqual([]);
      expect(d.asked.filter((a) => a.includes("/messages"))).toEqual([]);
      const text = (await d.page.locator(".transcript").textContent()) ?? "";
      expect(text.indexOf("Echo: two")).toBeGreaterThan(text.indexOf("Echo: one"));
      expect(text.split("Echo: two").length).toBe(2);
      // The sidebar has the bot's last words too.
      await d.page.locator(".nav-row").filter({ hasText: "Resumed" }).getByText("Echo: two").waitFor();
    } finally {
      await d.ctx.close();
    }
  }, 60_000);

  test("started again while a bot works, the app shows it working, with its words so far", async () => {
    const bot = await newBot("Busy");
    await bot.say("hello");
    const d = await device();
    try {
      await d.page.goto(`${app.url}/#/bots/${bot.id}`);
      await d.page.locator(".transcript").getByText("Echo: hello").waitFor();
      // A long answer begins; the copy is saved while the bot works on it.
      const long = Array.from({ length: 1500 }, (_, i) => `w${i}`).join(" ");
      await call("POST", `/api/bots/${bot.id}/inbox`, { text: `/say ${long}` });
      const stop = () => d.page.getByRole("button", { name: "Stop Busy" });
      await stop().waitFor();
      await d.page.waitForTimeout(SAVED);

      await d.page.reload();
      // It went on from its number: nothing said since then that the bot works. It is told
      // what goes on right now, and shows the words the bot has said so far.
      await stop().waitFor({ timeout: 5000 });
      // (Your own message has them too, after "/say": the bot's are the last.)
      await d.page.locator(".transcript").getByText("w0 w1 w2 w3").last().waitFor({ timeout: 5000 });
      expect(await d.page.locator(".transcript").getByText("w0 w1 w2 w3").count()).toBe(2);
      expect(d.hellos.length).toBe(2);
      expect(d.hellos[1].have.seq).toBeGreaterThan(0);
      expect(app.runner.state(bot.id)).toBe("running");
      // And when the bot is done, so is its button.
      await app.runner.idle(bot.id);
      await stop().waitFor({ state: "detached", timeout: 5000 });
      await d.page.locator(".transcript").getByText("w1499").last().waitFor();
    } finally {
      app.runner.stop(bot.id);
      await d.ctx.close();
    }
  }, 60_000);

  test("a new message is one small write, not the whole chat again", async () => {
    const bot = await newBot("Long");
    // A chat of some length: 60 messages of about 400 characters.
    const long = "words ".repeat(60);
    for (let i = 0; i < 30; i++) await bot.say(`/say ${i} ${long}`);
    const d = await device();
    try {
      const transcript = d.page.locator(".transcript");
      // Notes what is written into the copy from here on: where, how much, and whether one
      // of the chat's earlier messages is in it.
      await d.page.addInitScript(() => {
        const w = window as unknown as { written: { store: string; chars: number; earlier: boolean }[] };
        w.written = [];
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
          const json = JSON.stringify(value) ?? "";
          w.written.push({ store: this.name, chars: json.length, earlier: json.includes("words words") });
          return put.call(this, value, key);
        };
      });
      await d.page.goto(`${app.url}/#/bots/${bot.id}`);
      await transcript.getByText(`29 ${long}`.trim()).first().waitFor();
      await d.page.waitForTimeout(SAVED);
      type Written = { store: string; chars: number; earlier: boolean }[];
      const written = () => d.page.evaluate(() => (window as unknown as { written: Written }).written);
      const chars = (w: Written) => w.reduce((n, x) => n + x.chars, 0);
      const whole = chars(await written());
      expect(whole).toBeGreaterThan(20_000);

      await d.page.evaluate(() => {
        (window as unknown as { written: unknown[] }).written.length = 0;
      });
      await bot.say("/say short");
      await transcript.getByText("short", { exact: true }).waitFor();
      await d.page.waitForTimeout(SAVED);
      const after = await written();
      if (process.env.OPENBOT_TEST_NUMBERS) console.log(`one new message: ${chars(after)} characters written; the chat: ${whole}`);
      // The two new messages (yours and the answer) as two records, and nothing of the sixty
      // before them: a fraction of what the chat is.
      const records = after.filter((x) => x.store === "messages");
      expect(records.length).toBe(2);
      expect(chars(records)).toBeLessThan(1500);
      expect(after.filter((x) => x.earlier)).toEqual([]);
      expect(chars(after)).toBeLessThan(whole / 3);
    } finally {
      await d.ctx.close();
    }
  }, 120_000);

  test("a chat that is not open still gets its messages into the copy", async () => {
    const seen = await newBot("Seen");
    const aside = await newBot("Aside");
    await seen.say("s1");
    await aside.say("a1");
    const d = await device();
    try {
      const transcript = d.page.locator(".transcript");
      // The device has a copy of both chats.
      await d.page.goto(`${app.url}/#/bots/${aside.id}`);
      await transcript.getByText("Echo: a1").waitFor();
      await go(d.page, seen.id);
      await transcript.getByText("Echo: s1").waitFor();
      await d.page.waitForTimeout(SAVED);
      // Started again on the other chat, "Aside" is not open; it gets a message.
      await d.page.reload();
      await transcript.getByText("Echo: s1").waitFor();
      await d.page.waitForTimeout(500);
      await aside.say("a2");
      await d.page.locator(".nav-row").filter({ hasText: "Aside" }).getByText("Echo: a2").waitFor();
      await d.page.waitForTimeout(SAVED);

      // Without a network, the chat opens from the copy, with that message.
      await d.ctx.setOffline(true);
      await d.page.reload();
      await transcript.getByText("Echo: s1").waitFor({ timeout: 10_000 });
      await go(d.page, aside.id);
      await transcript.getByText("Echo: a2").waitFor({ timeout: 5000 });
      await transcript.getByText("Echo: a1").waitFor();
    } finally {
      await d.ctx.setOffline(false);
      await d.ctx.close();
    }
  }, 60_000);

  test("opening a chat it has a whole copy of asks the server for nothing", async () => {
    const one = await newBot("Here");
    const two = await newBot("There");
    await one.say("h1");
    await two.say("t1");
    const d = await device();
    try {
      const transcript = d.page.locator(".transcript");
      await d.page.goto(`${app.url}/#/bots/${one.id}`);
      await transcript.getByText("Echo: h1").waitFor();
      await go(d.page, two.id);
      await transcript.getByText("Echo: t1").waitFor();
      await d.page.waitForTimeout(SAVED);
      await d.page.reload();
      await transcript.getByText("Echo: t1").waitFor();
      await d.page.waitForTimeout(500);

      // The other chat got a message while it was not open; opening it shows it at once.
      await one.say("h2");
      d.asked.length = 0;
      await go(d.page, one.id);
      await transcript.getByText("Echo: h2").waitFor({ timeout: 5000 });
      await d.page.waitForTimeout(300);
      expect(d.asked.filter((a) => a.includes("/messages"))).toEqual([]);
    } finally {
      await d.ctx.close();
    }
  }, 60_000);

  test("a copy an older version saved whole becomes records, shows at once, and its holes are filled", async () => {
    const bot = await newBot("Kept");
    await bot.say("k0");
    await bot.say("k1");
    const d = await device();
    try {
      // The device as an older version of the app left it: each chat in one value, without
      // saying how far it is complete, and with a hole ("Echo: k0" is missing).
      const session = (await call("GET", "/api/session")) as { user: { id: string } };
      const bots = await call("GET", "/api/bots");
      const page0 = (await call("GET", `/api/bots/${bot.id}/messages?limit=150`)) as { messages: { id: number; content: unknown }[] };
      const kept = page0.messages.filter((m) => !JSON.stringify(m.content).includes("Echo: k0"));
      await d.page.goto(`${app.url}/api/session`);
      await d.page.evaluate(
        async ({ user, bots, key, messages }) => {
          await new Promise<void>((resolve, reject) => {
            const open = indexedDB.open("openbot-history", 2);
            open.onupgradeneeded = () => {
              open.result.createObjectStore("lists");
              open.result.createObjectStore("pictures");
            };
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const tx = open.result.transaction("lists", "readwrite");
              tx.objectStore("lists").put({ user, config: null, bots, computers: [] }, "session");
              tx.objectStore("lists").put({ messages, hasMore: false }, key);
              tx.oncomplete = () => {
                open.result.close();
                resolve();
              };
              tx.onerror = () => reject(tx.error);
            };
          });
        },
        { user: session.user, bots, key: `${session.user.id}|bot|${bot.id}|main`, messages: kept },
      );

      // The server answers slowly, as over a relay; the saved messages show meanwhile.
      let answer = () => {};
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await d.page.route(`**/api/bots/${bot.id}/messages*`, async (route) => {
        await answered;
        await route.continue();
      });
      const transcript = d.page.locator(".transcript");
      await d.page.goto(`${app.url}/#/bots/${bot.id}`);
      await transcript.getByText("Echo: k1").waitFor({ timeout: 5000 });
      expect(await d.page.getByText("Loading…").count()).toBe(0);
      expect(await transcript.getByText("Echo: k0").count()).toBe(0);
      // Its copy stood for no number: it said so, and asked for the chat.
      expect(d.hellos).toEqual([{ type: "hello", have: null }]);

      // Once the server answers, the chat has all it has: the hole is filled.
      await bot.say("k2");
      answer();
      await transcript.getByText("Echo: k2").waitFor();
      await transcript.getByText("Echo: k0").waitFor();
      await d.page.waitForTimeout(SAVED);
      // The copy holds one record per message now, the whole chat, and says how far it is whole.
      const copy = await d.page.evaluate(async (id) => {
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
        const records = (await ask(db.transaction("messages").objectStore("messages").getAllKeys())).filter((k) =>
          String(k).includes(`|bot|${id}|main|`),
        );
        const lists = db.transaction("lists").objectStore("lists");
        const key = (await ask(lists.getAllKeys())).find((k) => String(k).endsWith(`|bot|${id}|main`));
        return { records: records.length, note: await ask(lists.get(key as IDBValidKey)), have: await ask(lists.get("have")) };
      }, bot.id);
      expect(copy.records).toBe(6);
      expect(copy.note.messages).toBeUndefined();
      expect(copy.note.upTo).toBeGreaterThan(0);
      expect(copy.have.seq).toBeGreaterThan(0);
    } finally {
      await d.ctx.close();
    }
  }, 60_000);

  test("a chat cleared while the app was closed is empty when it starts again", async () => {
    const bot = await newBot("Emptied");
    await bot.say("gone soon");
    const d = await device();
    try {
      await d.page.goto(`${app.url}/#/bots/${bot.id}`);
      await d.page.locator(".transcript").getByText("Echo: gone soon").waitFor();
      await d.page.waitForTimeout(SAVED);
      await d.page.close();
      expect(await call("DELETE", `/api/bots/${bot.id}/messages`)).toBeNull();
      await bot.say("fresh start");

      d.page = await d.ctx.newPage();
      await d.page.goto(`${app.url}/#/bots/${bot.id}`);
      const transcript = d.page.locator(".transcript");
      await transcript.getByText("Echo: fresh start").waitFor({ timeout: 10_000 });
      expect(await transcript.getByText("gone soon").count()).toBe(0);
      await d.page.waitForTimeout(SAVED);
      // And stays so: the copy was emptied too.
      await d.ctx.setOffline(true);
      await d.page.reload();
      await d.page.locator(".transcript").getByText("Echo: fresh start").waitFor({ timeout: 10_000 });
      expect(await d.page.locator(".transcript").getByText("gone soon").count()).toBe(0);
    } finally {
      await d.ctx.setOffline(false);
      await d.ctx.close();
    }
  }, 60_000);

  /** What the copy holds of a chat: how many message records, and whether it has a note. */
  const inCopy = (page: Page, botId: string) =>
    page.evaluate(async (id) => {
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
      const records = (await ask(db.transaction("messages").objectStore("messages").getAllKeys())).filter((k) =>
        String(k).includes(`|bot|${id}|main|`),
      );
      const notes = (await ask(db.transaction("lists").objectStore("lists").getAllKeys())).filter((k) =>
        String(k).endsWith(`|bot|${id}|main`),
      );
      db.close();
      return { records: records.length, notes: notes.length };
    }, botId);

  test("a chat cleared, or a bot deleted, while the app is open leaves the copy too", async () => {
    const cleared = await newBot("Wiped");
    const deleted = await newBot("Removed");
    await cleared.say("w1");
    await deleted.say("r1");
    const d = await device();
    try {
      const transcript = d.page.locator(".transcript");
      await d.page.goto(`${app.url}/#/bots/${deleted.id}`);
      await transcript.getByText("Echo: r1").waitFor();
      await go(d.page, cleared.id);
      await transcript.getByText("Echo: w1").waitFor();
      await d.page.waitForTimeout(SAVED);
      expect(await inCopy(d.page, cleared.id)).toEqual({ records: 2, notes: 1 });
      expect(await inCopy(d.page, deleted.id)).toEqual({ records: 2, notes: 1 });

      // A message, the clearing and another message, all within one write to the copy.
      await cleared.say("w2");
      expect(await call("DELETE", `/api/bots/${cleared.id}/messages`)).toBeNull();
      await cleared.say("w3");
      expect(await call("DELETE", `/api/bots/${deleted.id}`)).toBeNull();
      await transcript.getByText("Echo: w3").waitFor();
      expect(await transcript.getByText("Echo: w1").count()).toBe(0);
      await d.page.waitForTimeout(SAVED);
      expect(await inCopy(d.page, cleared.id)).toEqual({ records: 2, notes: 1 });
      expect(await inCopy(d.page, deleted.id)).toEqual({ records: 0, notes: 0 });

      // Started again without a network: the chat is what it was when the app was closed.
      await d.ctx.setOffline(true);
      await d.page.reload();
      await d.page.locator(".transcript").getByText("Echo: w3").waitFor({ timeout: 10_000 });
      expect(await d.page.locator(".transcript").getByText("Echo: w2").count()).toBe(0);
      expect(await d.page.locator(".nav-row").filter({ hasText: "Removed" }).count()).toBe(0);
    } finally {
      await d.ctx.setOffline(false);
      await d.ctx.close();
    }
  }, 60_000);

  test("keeps the newest 500 messages of a chat: older ones leave the copy when it is opened", async () => {
    const bot = await newBot("Endless");
    // A long chat, written straight into the server's store.
    for (let i = 1; i <= 640; i++) app.store.addMessage(bot.id, "assistant", [{ type: "text", text: `line ${i}.` }]);
    const d = await device();
    try {
      const transcript = d.page.locator(".transcript");
      await d.page.goto(`${app.url}/#/bots/${bot.id}`);
      await transcript.getByText("line 640.", { exact: true }).waitFor();
      // Looking far back brings older pages, and they are kept too.
      for (const until of [341, 191, 41]) {
        await transcript.evaluate((el) => {
          el.scrollTop = 0;
        });
        await transcript.getByText(`line ${until}.`, { exact: true }).waitFor();
      }
      await d.page.waitForTimeout(SAVED);
      expect((await inCopy(d.page, bot.id)).records).toBe(600);

      // Opened again, the chat shows its newest 500 from the copy, and only they stay in it.
      d.asked.length = 0;
      await d.page.reload();
      await d.page.locator(".transcript").getByText("line 640.", { exact: true }).waitFor();
      await d.page.locator(".transcript").getByText("line 141.", { exact: true }).waitFor();
      expect(await d.page.locator(".transcript").getByText("line 140.", { exact: true }).count()).toBe(0);
      expect(d.asked.filter((a) => a.includes("/messages"))).toEqual([]);
      await d.page.waitForTimeout(SAVED);
      expect((await inCopy(d.page, bot.id)).records).toBe(500);
      // Older ones are still on the server, a scroll away.
      await d.page.locator(".transcript").evaluate((el) => {
        el.scrollTop = 0;
      });
      await d.page.locator(".transcript").getByText("line 1.", { exact: true }).waitFor();
    } finally {
      await d.ctx.close();
    }
  }, 120_000);
});
