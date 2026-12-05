// Scrolling up in a chat brings its earlier messages by itself (the canvas's "Earlier messages
// as you scroll" board): there is no link to click, nothing you are reading moves, a chat that
// does not fill the window fills itself, one grey line shows after a second, and not reaching
// the server is never a failure.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page, type Route } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";

const chrome = detectBrowser(null, realEnv());
const LINE = "Getting earlier messages…";
let app: App;
let browser: Browser;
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
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
});

afterAll(async () => {
  await browser?.close();
  await app.stop();
}, 15_000);

/** A bot whose chat is `count` lines, written straight into the server's store. */
async function longChat(name: string, count: number) {
  const res = await fetch(`${app.url}/api/bots`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const bot = (await res.json()) as { id: string };
  for (let i = 1; i <= count; i++) app.store.addMessage(bot.id, "assistant", [{ type: "text", text: `line ${i}.` }]);
  return bot.id;
}

interface Opened {
  page: Page;
  /** The requests for earlier messages the app made. */
  asked: string[];
  /** From now on such requests wait; the function it returns lets them through. */
  hold(): () => void;
  /** While true, such requests do not reach the server. */
  lost: boolean;
  /** When set, a request that waited gets this as its answer instead of the server's. */
  answer: string | null;
  close(): Promise<void>;
}

/** The app on a chat, with its requests for earlier messages in the test's hands. */
async function open(botId: string, viewport = { width: 1000, height: 700 }): Promise<Opened> {
  const ctx = await browser.newContext({ viewport });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: app.url }]);
  const page = await ctx.newPage();
  const asked: string[] = [];
  let gate: Promise<void> | null = null;
  const o: Opened = {
    page,
    asked,
    lost: false,
    answer: null,
    hold() {
      let open = () => {};
      gate = new Promise((resolve) => {
        open = resolve;
      });
      return () => {
        gate = null;
        open();
      };
    },
    close: () => ctx.close(),
  };
  await page.route(/\/messages\?.*before=/, async (route: Route) => {
    asked.push(new URL(route.request().url()).search);
    if (o.lost) return route.abort("connectionrefused");
    await gate;
    if (o.answer !== null) return route.fulfill({ status: 200, contentType: "application/json", body: o.answer });
    await route.continue();
  });
  // Whether a pop-up or the grey line was ever on screen is asked afterwards.
  await page.addInitScript(() => {
    const seen = { toast: false, line: false };
    (window as unknown as { seen: typeof seen }).seen = seen;
    new MutationObserver(() => {
      if (document.querySelector(".toast")) seen.toast = true;
      if (document.querySelector(".transcript")?.textContent?.includes("Getting earlier messages")) seen.line = true;
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.goto(`${app.url}/#/bots/${botId}`);
  return o;
}

const line = (page: Page, n: number) => page.locator(".transcript").getByText(`line ${n}.`, { exact: true });
const scrollTo = (page: Page, top: number) =>
  page.locator(".transcript").evaluate((el, y) => {
    el.scrollTop = y;
  }, top);
const topOf = (page: Page, n: number) => line(page, n).evaluate((el) => el.getBoundingClientRect().top);
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: { toast: boolean; line: boolean } }).seen);

describe.skipIf(!chrome)("earlier messages as you scroll", () => {
  test("scrolling up brings them, a page at a time; there is no link", async () => {
    const bot = await longChat("Long", 400);
    const o = await open(bot);
    try {
      await line(o.page, 400).waitFor();
      await line(o.page, 251).waitFor({ state: "attached" });
      expect(await line(o.page, 250).count()).toBe(0);
      expect(await o.page.getByText("Show earlier messages").count()).toBe(0);
      // A long chat is at its end when it opens: nothing earlier is asked for yet.
      await o.page.waitForTimeout(300);
      expect(o.asked).toEqual([]);

      // Less than a screen left above: the page before comes by itself.
      await scrollTo(o.page, 300);
      await line(o.page, 101).waitFor({ state: "attached" });
      expect(o.asked.length).toBe(1);
      expect(await line(o.page, 100).count()).toBe(0);

      // Further up, the next one; then the chat is at its start, and nothing more is asked.
      await scrollTo(o.page, 300);
      await line(o.page, 1).waitFor({ state: "attached" });
      expect(o.asked.length).toBe(2);
      await scrollTo(o.page, 0);
      await o.page.waitForTimeout(400);
      expect(o.asked.length).toBe(2);
      expect((await seen(o.page)).line).toBe(false);
    } finally {
      await o.close();
    }
  }, 60_000);

  test("what you are reading stays where it is when they come in", async () => {
    const bot = await longChat("Steady", 320);
    const o = await open(bot);
    try {
      await line(o.page, 320).waitFor();
      // In the middle of the page that is there, with the earlier one on its way.
      let let_through = o.hold();
      await scrollTo(o.page, 250);
      await o.page.waitForTimeout(200);
      expect(o.asked.length).toBe(1);
      const reading = (await o.page.locator(".transcript").evaluate((el) => {
        const box = el.getBoundingClientRect();
        const first = [...el.querySelectorAll(".bubble")].find((b) => b.getBoundingClientRect().top >= box.top);
        return first?.textContent ?? "";
      })) as string;
      const n = Number(/line (\d+)\./.exec(reading)?.[1]);
      expect(n).toBeGreaterThan(170);
      const before = await topOf(o.page, n);
      let_through();
      await line(o.page, 21).waitFor({ state: "attached" });
      expect(Math.abs((await topOf(o.page, n)) - before)).toBeLessThan(1.5);

      // At the very top, waiting, with the grey line showing: the first message does not move either.
      let_through = o.hold();
      await scrollTo(o.page, 0);
      await o.page.locator(".transcript").getByText(LINE).waitFor({ timeout: 5000 });
      const top = await topOf(o.page, 21);
      let_through();
      await line(o.page, 1).waitFor({ state: "attached" });
      expect(Math.abs((await topOf(o.page, 21)) - top)).toBeLessThan(1.5);
      expect(await o.page.locator(".transcript").getByText(LINE).count()).toBe(0);
    } finally {
      await o.close();
    }
  }, 60_000);

  test("one grey line says they are on their way, only after a second", async () => {
    const bot = await longChat("Slow", 200);
    const o = await open(bot);
    try {
      await line(o.page, 200).waitFor();
      const let_through = o.hold();
      await scrollTo(o.page, 0);
      await o.page.waitForTimeout(500);
      expect(o.asked.length).toBe(1);
      expect(await o.page.locator(".transcript").getByText(LINE).count()).toBe(0);
      const shown = o.page.locator(".transcript").getByText(LINE);
      await shown.waitFor({ timeout: 3000 });
      // It stands at the top, where the messages will be, and is on screen.
      const [lineTop, listTop, firstTop] = await Promise.all([
        shown.evaluate((el) => el.getBoundingClientRect().top),
        o.page.locator(".transcript").evaluate((el) => el.getBoundingClientRect().top),
        topOf(o.page, 51),
      ]);
      expect(lineTop).toBeGreaterThan(listTop);
      expect(lineTop).toBeLessThan(firstTop);
      let_through();
      await line(o.page, 1).waitFor({ state: "attached" });
      expect(await shown.count()).toBe(0);
      expect((await seen(o.page)).toast).toBe(false);
    } finally {
      await o.close();
    }
  }, 60_000);

  test("a chat that does not fill the window fills itself", async () => {
    const res = await fetch(`${app.url}/api/bots`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Folded" }),
    });
    const bot = (await res.json()) as { id: string };
    // One request and two hundred steps: steps fold, so the newest page is a line or two.
    app.store.addMessage(bot.id, "user", [{ type: "text", text: "Count the files." }]);
    for (let i = 1; i <= 200; i++) {
      app.store.addMessage(bot.id, "assistant", [{ type: "tool_use", id: `t${i}`, name: "shell", input: { command: `ls part-${i}` } }]);
      app.store.addMessage(bot.id, "user", [{ type: "tool_result", tool_use_id: `t${i}`, content: [{ type: "text", text: "ok" }] }]);
    }
    app.store.addMessage(bot.id, "assistant", [{ type: "text", text: "Done: 200 parts." }]);
    const o = await open(bot.id);
    try {
      const transcript = o.page.locator(".transcript");
      await transcript.getByText("Done: 200 parts.").waitFor();
      // Nobody scrolls: the earlier pages come until the chat is at its start.
      await transcript.getByText("Count the files.").waitFor({ timeout: 10_000 });
      expect(o.asked.length).toBe(2);
      // And the newest message is still what you see at the end.
      const [end, box] = await Promise.all([
        transcript.getByText("Done: 200 parts.").evaluate((el) => el.getBoundingClientRect().bottom),
        transcript.evaluate((el) => el.getBoundingClientRect().bottom),
      ]);
      expect(end).toBeLessThanOrEqual(box);
      await o.page.waitForTimeout(400);
      expect(o.asked.length).toBe(2);
    } finally {
      await o.close();
    }
  }, 60_000);

  test("not reaching the server is no failure: the line stays, and they come by themselves", async () => {
    const bot = await longChat("Away", 200);
    const o = await open(bot);
    try {
      await line(o.page, 200).waitFor();
      o.lost = true;
      await scrollTo(o.page, 0);
      await o.page.locator(".transcript").getByText(LINE).waitFor({ timeout: 5000 });
      await o.page.waitForTimeout(1500);
      // It was asked again meanwhile, and nothing said that it failed.
      expect(o.asked.length).toBeGreaterThan(1);
      expect(await o.page.locator(".transcript").getByText(LINE).count()).toBe(1);
      expect((await seen(o.page)).toast).toBe(false);
      expect(await o.page.getByRole("button", { name: /try again/i }).count()).toBe(0);

      o.lost = false;
      await line(o.page, 1).waitFor({ state: "attached", timeout: 15_000 });
      expect(await o.page.locator(".transcript").getByText(LINE).count()).toBe(0);
      expect((await seen(o.page)).toast).toBe(false);
    } finally {
      await o.close();
    }
  }, 60_000);

  test("a chat that was cleared meanwhile does not get its old messages back", async () => {
    const bot = await longChat("Cleared", 200);
    const o = await open(bot);
    try {
      await line(o.page, 200).waitFor();
      const let_through = o.hold();
      await scrollTo(o.page, 0);
      await o.page.waitForTimeout(200);
      expect(o.asked.length).toBe(1);
      // The page is taken from the server, then the chat is cleared, then the page arrives.
      o.answer = await fetch(`${app.url}/api/bots/${bot}/messages${o.asked[0]}`, { headers: { cookie } }).then((r) => r.text());
      expect(o.answer).toContain("line 50.");
      await fetch(`${app.url}/api/bots/${bot}/messages`, { method: "DELETE", headers: { cookie } });
      await line(o.page, 200).waitFor({ state: "detached" });
      let_through();
      await o.page.waitForTimeout(500);
      expect(
        await o.page
          .locator(".transcript")
          .getByText(/^line \d+\.$/)
          .count(),
      ).toBe(0);
      await o.page.locator(".transcript").getByText("Cleared is ready.").waitFor();
    } finally {
      await o.close();
    }
  }, 60_000);
});
