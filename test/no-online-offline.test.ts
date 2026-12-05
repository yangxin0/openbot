// A chat has no online or offline (the canvas's board of that name): no label, light or mode
// for the app's connection or for a bot's computer. One grey line speaks about the messages
// after five seconds without the server; a bot says itself when it needed its computer.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import { PROTOCOL_VERSION } from "../src/shared/protocol.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

const chrome = detectBrowser(null, realEnv());
let f: FakeComputer;
let browser: Browser;

beforeAll(async () => {
  f = await fakeComputer({ routes: await webRoutes() });
  await f.connect();
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await f.stop();
}, 15_000);

/** A signed-in page; `sockets` lets the test take the live connection away and give it back. */
async function open(botId: string) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: 1100, height: 520 } });
  const [name, value] = f.cookie().split("=");
  await ctx.addCookies([{ name, value, url: f.app.url }]);
  const page: Page = await ctx.newPage();
  const net = { down: false, close: [] as (() => void)[] };
  await page.routeWebSocket(/\/api\/ws$/, (ws) => {
    if (net.down) return void ws.close();
    const server = ws.connectToServer();
    net.close.push(() => {
      void ws.close();
      void server.close();
    });
  });
  await page.goto(`${f.app.url}/#/bots/${botId}`);
  await page.locator(".composer textarea").waitFor();
  const cut = () => {
    net.down = true;
    for (const close of net.close.splice(0)) close();
  };
  const back = () => {
    net.down = false;
  };
  return { ctx, page, cut, back };
}

const say = async (botId: string, text: string) => {
  await f.api("POST", `/api/bots/${botId}/inbox`, { text });
  await f.app.runner.idle(botId);
};

/** A second computer of the same person, connected. */
async function otherComputer(name: string) {
  const { body: pair } = await f.api("POST", "/api/pairing-codes", {});
  const enrolled = (await f.api("POST", "/api/computers", { code: pair.code, name })).body;
  const ws = new WebSocket(`${f.app.url.replace("http", "ws")}/api/computer/ws`, {
    headers: { authorization: `Bearer ${enrolled.token}` },
  } as any);
  await new Promise((resolve) => {
    ws.onopen = resolve;
  });
  ws.send(
    JSON.stringify({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      info: {
        hostname: name,
        platform: "darwin",
        arch: "arm64",
        release: "27",
        username: "u",
        homedir: "/Users/u",
        shell: "/bin/zsh",
        agentVersion: "t",
      },
      capabilities: f.caps,
    }),
  );
  await waitFor(async () => (await f.api("GET", "/api/computers")).body.find((c: any) => c.id === enrolled.computerId)?.online);
  return { id: enrolled.computerId as string, close: () => ws.close() };
}

describe.skipIf(!chrome)("a chat has no online or offline", () => {
  test("without the server: no label, nothing for five seconds, then one line about the messages", async () => {
    const bot = await f.bot("Writer");
    await say(bot.id, "/say The draft is ready: 284 words.");
    const { ctx, page, cut, back } = await open(bot.id);
    try {
      const transcript = page.locator(".transcript");
      await transcript.getByText("The draft is ready: 284 words.").last().waitFor();
      const labels = page.getByText(/^(Offline|Connecting|Connected|Reconnecting)$/);
      const note = page.locator(".saved-note");
      expect(await labels.count()).toBe(0);

      cut();
      const since = Date.now();
      // A short break: nothing shows, anywhere.
      await page.waitForTimeout(3500);
      expect(await note.count()).toBe(0);
      expect(await labels.count()).toBe(0);
      expect(await page.getByText("You're offline").count()).toBe(0);
      // After five seconds: one grey line above the box, about the messages in front of you.
      await note.waitFor({ timeout: 4000 });
      expect(Date.now() - since).toBeGreaterThan(4800);
      expect(await note.textContent()).toBe("Showing saved messages. Newer ones will show by themselves.");
      const place = await page.evaluate(() => {
        const y = (sel: string) => (document.querySelector(sel) as HTMLElement).getBoundingClientRect();
        const line = y(".saved-note");
        const c = getComputedStyle(document.querySelector(".saved-note") as HTMLElement);
        return {
          under: line.top >= y(".transcript").bottom - 1,
          above: line.bottom <= y(".composer-box").top,
          align: c.textAlign,
          size: c.fontSize,
        };
      });
      expect(place).toEqual({ under: true, above: true, align: "center", size: "13px" });
      expect(await labels.count()).toBe(0);
      // Nothing is dimmed or switched off: you can still write and send.
      expect(await page.locator(".composer textarea").isEnabled()).toBe(true);
      expect(await transcript.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");

      // Up to date again: the line goes, the new message is simply there, nothing says "connected".
      await say(bot.id, "/say I also made a shorter one for the newsletter: 120 words.");
      back();
      await transcript.getByText("I also made a shorter one").last().waitFor({ timeout: 20_000 });
      await note.waitFor({ state: "detached" });
      expect(await labels.count()).toBe(0);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("a chat this device never opened shows the bot and one line, connected or not", async () => {
    const other = await f.bot("Elsewhere");
    const bot = await f.bot("Scout");
    await say(bot.id, "/say Found three flights under $900.");
    const { ctx, page } = await open(other.id);
    try {
      let arrive = () => {};
      const held = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      await page.route(`**/api/bots/${bot.id}/messages*`, async (route) => {
        await held;
        await route.continue();
      });
      await page.evaluate((id) => {
        location.hash = `#/bots/${id}`;
      }, bot.id);
      const waiting = page.locator(".transcript.loading");
      await waiting.getByText("Getting Scout's messages…").waitFor();
      expect(await waiting.locator(".pic").count()).toBe(1);
      expect(await page.getByText("Loading…").count()).toBe(0);
      expect(await waiting.getByRole("button").count()).toBe(0);
      // Its messages come by themselves.
      arrive();
      await page.locator(".transcript").getByText("Found three flights under $900.").last().waitFor();
      expect(await waiting.count()).toBe(0);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("a bot whose computer is off is itself: its picture, its name, its chat, and no card", async () => {
    const bot = await f.bot("Ops");
    await say(bot.id, "/say Yes. I restarted it at 14:02 and it answered 8 seconds later.");
    const { ctx, page } = await open(bot.id);
    try {
      const chip = page.locator(".computer-chip");
      const looks = async () => ({
        chip: await chip.textContent(),
        light: await chip.locator(".led").count(),
        outlines: await page.locator(".pic.mood-offline").count(),
        cards: await page.locator(".move-offer, .offline-card").count(),
        words: await page
          .locator(".chat-main")
          .getByText(/offline/i)
          .count(),
      });
      const on = await looks();
      expect(on).toEqual({ chip: "mac-mini", light: 0, outlines: 0, cards: 0, words: 0 });
      await f.disconnect();
      await page.waitForTimeout(500);
      // The computer is off: nothing changed on screen, in the top row or in the list.
      expect(await looks()).toEqual(on);
      // You just talk, and it answers as always.
      await page.locator(".composer textarea").fill("/say The api service, at 14:02.");
      await page.locator(".composer textarea").press("Enter");
      await page.locator(".transcript").getByText("The api service, at 14:02.").last().waitFor();
      expect(await looks()).toEqual(on);
    } finally {
      await f.connect();
      await ctx.close();
    }
  }, 60_000);

  test("the bot says when it needed its computer; then one offer, only if another computer is on", async () => {
    const bot = await f.bot("Mover");
    // A chat longer than the window, so what comes at its end has to be scrolled to.
    for (let i = 0; i < 4; i++) await say(bot.id, `/say Earlier answer number ${i}, ${"with some more words ".repeat(12)}`);
    const { ctx, page } = await open(bot.id);
    const offer = page.locator(".move-offer");
    const ask = async (text: string) => {
      await page.locator(".composer textarea").fill(text);
      await page.locator(".composer textarea").press("Enter");
    };
    try {
      await f.disconnect();
      // No other computer: only the bot's words.
      await ask("/sh systemctl restart api");
      await page.locator(".transcript").getByText('The computer "mac-mini" is offline').first().waitFor();
      await f.app.runner.idle(bot.id);
      await page.waitForTimeout(400);
      expect(await offer.count()).toBe(0);

      // Another of your computers is on: under the bot's answer, one offer.
      const other = await otherComputer("MacBook Pro");
      await offer.waitFor();
      expect(await offer.locator("strong").textContent()).toBe("Go on with MacBook Pro?");
      expect(await offer.locator(".muted").textContent()).toBe("Mover can work there instead of mac-mini.");
      expect(await offer.getByRole("button").allTextContents()).toEqual(["Not now", "Move to MacBook Pro"]);
      // It sits at the end of the chat, under what the bot said.
      const under = await page.evaluate(() => {
        const last = [...document.querySelectorAll(".transcript .bubble.bot")].at(-1) as HTMLElement;
        return (document.querySelector(".move-offer") as HTMLElement).getBoundingClientRect().top >= last.getBoundingClientRect().bottom;
      });
      expect(under).toBe(true);
      // And it is in view, whole: the chat went down with it.
      const inView = await page.evaluate(() => {
        const card = (document.querySelector(".move-offer") as HTMLElement).getBoundingClientRect();
        const chat = (document.querySelector(".transcript") as HTMLElement).getBoundingClientRect();
        return card.top >= chat.top && card.bottom <= chat.bottom + 1;
      });
      expect(inView).toBe(true);
      await offer.getByRole("button", { name: "Not now" }).click();
      await offer.waitFor({ state: "detached" });

      // You talk about something else: nothing waits in the chat.
      await ask("/say Understood.");
      await page.locator(".transcript").getByText("Understood.").last().waitFor();
      await f.app.runner.idle(bot.id);
      await page.waitForTimeout(300);
      expect(await offer.count()).toBe(0);

      // It needs the computer again: the offer is back, and moves the bot.
      await ask("/sh systemctl restart api");
      await offer.waitFor();
      await offer.getByRole("button", { name: "Move to MacBook Pro" }).click();
      await offer.waitFor({ state: "detached" });
      await waitFor(async () => (await f.api("GET", `/api/bots/${bot.id}`)).body.computerId === other.id);
      await page.locator(".computer-chip").getByText("MacBook Pro").waitFor();
      other.close();
    } finally {
      await f.connect();
      await ctx.close();
    }
  }, 90_000);
});
