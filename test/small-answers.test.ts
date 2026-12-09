// What the server sends is made smaller on the way: the app's own files, answers in JSON and
// live events. Measured through the slow link on 4 Dec 2026: the app's files were 771 KB
// uncompressed (the font was inside the stylesheet in two formats), a minute and a half on
// the developer's link after every update, with a blank window meanwhile.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import { botMessage, storeChat } from "./fixtures/messages.ts";
import { FAST, type SlowLink, slowLink } from "./slow-link.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let link: SlowLink;
let cookie = "";

beforeAll(async () => {
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
  );
  link = await slowLink(app.url, FAST);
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
    headers: { cookie, "content-type": "application/json", origin: app.url },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => (r.status === 204 ? null : r.json()));

/** What a bot writes: words that repeat, as words do. */
const prose = (lines: number) =>
  Array.from({ length: lines }, (_, i) => `Step ${i + 1}: restarted the api service and checked that it answers on port ${8000 + i}.`).join(
    "\n",
  );
const reply = (botId: string, text: string) => {
  for (const row of storeChat(app.store, botId, [botMessage(text)])) app.runner.tell(row);
};

describe("answers on the way", () => {
  test("a page of messages in words is sent compressed, to whoever takes that", async () => {
    const bot = (await call("POST", "/api/bots", { name: "Words" })).id as string;
    for (let i = 0; i < 40; i++) reply(bot, prose(6));
    const path = `/api/bots/${bot}/messages?limit=150`;

    link.reset();
    const taken = await fetch(link.url + path, { headers: { cookie } });
    const text = await taken.text();
    expect(JSON.parse(text).messages.length).toBe(40);
    expect(text.length).toBeGreaterThan(20_000);
    expect(link.bytes.down).toBeLessThan(text.length / 4);

    // Somebody who does not take it gets the same, as it is.
    const plain = await fetch(app.url + path, { headers: { cookie, "accept-encoding": "identity" } });
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe(text);
  });

  test("a short answer is left as it is", async () => {
    const res = await fetch(`${app.url}/api/session`, { headers: { cookie, "accept-encoding": "gzip" }, decompress: false } as RequestInit);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(JSON.parse(await res.text()).user.username).toBe("owner");
  });
});

describe("the app's own files", () => {
  test("the page is asked for each time, and answers that nothing changed", async () => {
    const first = await fetch(`${app.url}/`);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-cache");
    const etag = first.headers.get("etag") ?? "";
    expect(etag.length).toBeGreaterThan(2);
    const again = await fetch(`${app.url}/`, { headers: { "if-none-match": etag } });
    expect(again.status).toBe(304);
  });

  test.skipIf(!chrome)(
    "arrive compressed: a first start is a third of what it was, a second one nearly nothing",
    async () => {
      const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
      try {
        const ctx = await browser.newContext();
        const [name, value] = cookie.split("=");
        await ctx.addCookies([{ name, value, url: link.url }]);
        const page = await ctx.newPage();
        const files: { path: string; encoding: string; cache: string }[] = [];
        page.on("response", (r) => {
          const path = new URL(r.url()).pathname;
          if (/\.(js|css)$/.test(path))
            files.push({ path, encoding: r.headers()["content-encoding"] ?? "", cache: r.headers()["cache-control"] ?? "" });
        });
        link.reset();
        await page.goto(`${link.url}/`);
        await page.locator(".sidebar").waitFor();
        expect(files.length).toBeGreaterThanOrEqual(2);
        expect(files.map((f) => f.encoding)).toEqual(files.map(() => "gzip"));
        expect(files.every((f) => f.cache.includes("immutable"))).toBe(true);
        // 771 KB before; the developer's link carries 8 KB a second.
        expect(link.bytes.down).toBeLessThan(280_000);

        link.reset();
        await page.reload();
        await page.locator(".sidebar").waitFor();
        expect(link.bytes.down).toBeLessThan(12_000);
      } finally {
        await browser.close();
      }
    },
    60_000,
  );
});

describe.skipIf(!chrome)("live events", () => {
  test("a long answer arrives compressed", async () => {
    const quiet = (await call("POST", "/api/bots", { name: "Quiet" })).id as string;
    const bot = (await call("POST", "/api/bots", { name: "Talker" })).id as string;
    reply(bot, "First.");
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext();
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: link.url }]);
      const page = await ctx.newPage();
      await page.goto(`${link.url}/#/bots/${bot}`);
      await page.locator(".transcript").getByText("First.").waitFor();
      await page.waitForTimeout(500);
      void quiet;

      const text = prose(260);
      expect(text.length).toBeGreaterThan(20_000);
      link.reset();
      reply(bot, text);
      await page.locator(".transcript").getByText("answers on port 8259.").waitFor();
      // The message alone is more than 20 KB; the page asks for nothing else of that size.
      expect(link.bytes.down).toBeLessThan(8000);
    } finally {
      await browser.close();
    }
  }, 60_000);
});
