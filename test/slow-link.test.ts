// The slow link itself (test/slow-link.ts), and the app through it: what the developer's
// relayed link carried on 4 Dec 2026 (8 KB a second, 0.6 s per round trip).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import { FAST, RELAYED, type SlowLink, slowLink } from "./slow-link.ts";

const chrome = detectBrowser(null, realEnv());

describe("the slow link", () => {
  let server: ReturnType<typeof Bun.serve>;
  let link: SlowLink;

  beforeAll(async () => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/ws") return srv.upgrade(req, { data: {} }) ? undefined : new Response("no", { status: 400 });
        // Bytes that cannot be made smaller on the way.
        return new Response(crypto.getRandomValues(new Uint8Array(Number(url.searchParams.get("bytes") ?? 1))));
      },
      websocket: {
        message(ws, message) {
          ws.send(message);
        },
      },
    });
    link = await slowLink(`http://127.0.0.1:${server.port}`);
  });

  afterAll(() => {
    link.stop();
    void server.stop(true);
  });

  const took = async (work: () => Promise<unknown>) => {
    const start = performance.now();
    await work();
    return performance.now() - start;
  };
  const get = (bytes: number) => fetch(`${link.url}/?bytes=${bytes}`).then((r) => r.arrayBuffer());

  test("carries everything, and counts it", async () => {
    link.set(FAST);
    link.reset();
    const body = await get(200_000);
    expect(body.byteLength).toBe(200_000);
    expect(link.bytes.down).toBeGreaterThan(200_000);
    expect(link.bytes.down).toBeLessThan(201_000);
    expect(link.bytes.up).toBeGreaterThan(0);
    expect(link.connections).toBe(1);
  });

  test("limits the speed", async () => {
    link.set({ bytesPerSecond: 60_000, delayMs: 0 });
    const ms = await took(() => get(45_000));
    // 45 KB at 60 KB a second: three quarters of a second, less the little let through at once.
    expect(ms).toBeGreaterThan(450);
    expect(ms).toBeLessThan(3000);
  });

  test("shares the speed between connections", async () => {
    link.set({ bytesPerSecond: 60_000, delayMs: 0 });
    const ms = await took(() => Promise.all([get(22_000), get(22_000)]));
    expect(ms).toBeGreaterThan(450);
  });

  test("adds its delay to a round trip", async () => {
    link.set({ bytesPerSecond: Number.POSITIVE_INFINITY, delayMs: 300 });
    const ms = await took(() => get(1));
    expect(ms).toBeGreaterThan(290);
    expect(ms).toBeLessThan(2000);
  });

  test("cuts connections; new ones work", async () => {
    link.set(FAST);
    const ws = new WebSocket(`${link.url.replace("http", "ws")}/ws`);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    const closed = new Promise((resolve) => {
      ws.onclose = resolve;
    });
    link.cut();
    await closed;
    expect((await get(10)).byteLength).toBe(10);
  });

  test("refuses connections while it is down", async () => {
    link.set(FAST);
    link.down();
    await expect(get(10)).rejects.toThrow();
    link.up();
    expect((await get(10)).byteLength).toBe(10);
  });
});

describe.skipIf(!chrome)("the app on the developer's link", () => {
  let app: App;
  let link: SlowLink;
  let cookie = "";

  beforeAll(async () => {
    app = await startApp(
      { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
      { routes: await webRoutes() },
    );
    link = await slowLink(app.url);
    const signup = await fetch(`${app.url}/api/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner", password: "password123" }),
    });
    cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0];
  });

  afterAll(async () => {
    link.stop();
    await app.stop();
  });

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

  /** What the link carried since `reset()`, once nothing has moved for two seconds. */
  async function settled() {
    const start = performance.now();
    let last = start;
    let seen = -1;
    for (;;) {
      const now = link.bytes.down + link.bytes.up;
      if (now !== seen) {
        seen = now;
        last = performance.now();
      } else if (performance.now() - last > 2000) break;
      await Bun.sleep(50);
    }
    return { down: link.bytes.down, up: link.bytes.up, connections: link.connections, seconds: (last - start) / 1000 };
  }

  /** Says what was measured, when asked to (OPENBOT_TEST_NUMBERS=1). */
  function numbers(what: string, m: Awaited<ReturnType<typeof settled>>) {
    if (process.env.OPENBOT_TEST_NUMBERS)
      console.log(`${what}: ${m.connections} connection(s), ${m.down} B down, ${m.up} B up, quiet after ${m.seconds.toFixed(1)} s more`);
  }

  test("a chat in words opens, and a new message arrives, in seconds", async () => {
    const first = await newBot("First");
    const second = await newBot("Second");
    await first.say("one");
    await second.say("two");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext();
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: link.url }]);
      const page = await ctx.newPage();
      const transcript = page.locator(".transcript");
      // The app itself comes over a fast link; from then on the link is the developer's.
      link.set(FAST);
      await page.goto(`${link.url}/#/bots/${first.id}`);
      await transcript.getByText("Echo: one").waitFor();
      link.set(RELAYED);
      link.reset();

      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, second.id);
      await transcript.getByText("Echo: two").waitFor({ timeout: 10_000 });

      await second.say("three");
      await transcript.getByText("Echo: three").waitFor({ timeout: 10_000 });
      // A chat in words is small: all of this is a few seconds of the link.
      expect(link.secondsFor(link.bytes.down)).toBeLessThan(3);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 60_000);

  test("after the link broke, the app gets only what it missed, on its live connection", async () => {
    const bot = await newBot("Broken");
    await bot.say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext();
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: link.url }]);
      const page = await ctx.newPage();
      const transcript = page.locator(".transcript");
      link.set(FAST);
      await page.goto(`${link.url}/#/bots/${bot.id}`);
      await transcript.getByText("Echo: one").waitFor();
      await page.waitForTimeout(500);
      link.set(RELAYED);

      // Every connection breaks; the bot answers "two" meanwhile.
      const asked: string[] = [];
      page.on("request", (r) => asked.push(`${r.method()} ${r.url().replace(link.url, "")}`));
      page.on("websocket", (ws) => asked.push(`WS ${ws.url().replace(link.url.replace("http", "ws"), "")}`));
      link.reset();
      link.cut();
      const since = performance.now();
      await bot.say("two");
      await transcript.getByText("Echo: two").waitFor({ timeout: 20_000 });
      const seconds = (performance.now() - since) / 1000;
      const back = await settled();
      numbers(`after a break: "Echo: two" after ${seconds.toFixed(1)} s`, back);
      // What was missed came on the live connection: no list and no page of messages was asked
      // for. (What the app sends itself, that you read the chat, is all else there is.)
      expect(asked.filter((a) => a.startsWith("WS "))).toEqual(["WS /api/ws"]);
      expect(asked.filter((a) => a.startsWith("GET "))).toEqual([]);
      expect(back.down).toBeLessThan(3000);
      expect(seconds).toBeLessThan(10);

      // Starting again on that link (the app's own files are kept by the browser): what it
      // keeps live comes on the socket, in one go.
      asked.length = 0;
      link.reset();
      await page.reload();
      await transcript.getByText("Echo: two").waitFor({ timeout: 30_000 });
      const started = await settled();
      numbers("a start", started);
      const lists = /^GET \/api\/(bots|computers|approvals|vault-requests|users\/me)$|\/inbox$/;
      expect(asked.filter((a) => lists.test(a))).toEqual([]);
      expect(started.down).toBeLessThan(8000);
      expect(started.seconds).toBeLessThan(8);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);

  test("scrolling up brings earlier messages with one request, and the chat can be used meanwhile", async () => {
    const bot = await newBot("Long");
    // Made-up words, so a page does not shrink to nothing on the way: it weighs about what a
    // page of the developer's real chats did (15 KB), or more.
    let seed = 7;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const word = () => Array.from({ length: 3 + Math.floor(next() * 7) }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join("");
    for (let i = 1; i <= 320; i++) {
      const text = Array.from({ length: 30 }, word).join(" ");
      app.store.addMessage(bot.id, "assistant", [{ type: "text", text: `Line ${i}: ${text}.` }]);
    }

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: link.url }]);
      const page = await ctx.newPage();
      const transcript = page.locator(".transcript");
      link.set(FAST);
      await page.goto(`${link.url}/#/bots/${bot.id}`);
      await transcript.getByText("Line 320:").waitFor();
      await page.waitForTimeout(500);
      link.set(RELAYED);

      const asked: string[] = [];
      page.on("request", (r) => asked.push(`${r.method()} ${r.url().replace(link.url, "")}`));
      link.reset();
      const since = performance.now();
      await transcript.evaluate((el) => {
        el.scrollTop = 0;
      });
      await transcript.getByText("Line 21:").waitFor({ state: "attached", timeout: 30_000 });
      const seconds = (performance.now() - since) / 1000;
      const m = await settled();
      numbers(`an earlier page of 150 messages after ${seconds.toFixed(1)} s`, m);
      // One request, for the page before the oldest message the chat had.
      const gets = asked.filter((a) => a.startsWith("GET "));
      expect(gets.length).toBe(1);
      expect(gets[0]).toMatch(new RegExp(`^GET /api/bots/${bot.id}/messages\\?limit=150&before=\\d+$`));
      // A page of words is a few seconds of the link at most.
      expect(link.secondsFor(m.down)).toBeLessThan(4);
      expect(seconds).toBeLessThan(8);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);
});
