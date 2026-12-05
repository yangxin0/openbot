// What you send shows at once and is never lost or doubled (the canvas's "A message on its way"
// and "Stop and Allow on their way" boards): a message is in the chat the moment you press
// Send and goes out by itself; Stop and the answers to a card are taken the moment you press.
// test/sends.test.ts has the server's side.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page, type Route } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";
import { RELAYED, type SlowLink, slowLink } from "./slow-link.ts";

const chrome = detectBrowser(null, realEnv());
let f: FakeComputer;
let browser: Browser;
let link: SlowLink;

beforeAll(async () => {
  f = await fakeComputer({ routes: await webRoutes() });
  await f.connect();
  link = await slowLink(f.app.url);
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  link.stop();
  await f.stop();
}, 15_000);

/** A signed-in page on a bot's chat. */
async function open(botId: string, base = f.app.url): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const [name, value] = f.cookie().split("=");
  await ctx.addCookies([{ name, value, url: base }]);
  const page = await ctx.newPage();
  await page.goto(`${base}/#/bots/${botId}`);
  await page.locator(".composer textarea").waitFor();
  return { ctx, page };
}

/** A bubble comes in with a short fade: its own look is there after it. */
const ARRIVED = 400;

const type = async (page: Page, text: string) => {
  await page.locator(".composer textarea").fill(text);
  await page.locator(".composer textarea").press("Enter");
};

/** The user's messages the server has stored for a bot, as text. */
const stored = async (botId: string) =>
  ((await f.api("GET", `/api/bots/${botId}/messages?limit=100`)).body.messages as { role: string; content: any[] }[])
    .filter((m) => m.role === "user")
    .map((m) => m.content.find((b) => b.type === "text" && !b.text.startsWith("<openbot-context>"))?.text);

/** Holds requests that match until `release()`; `seen` counts them. */
async function hold(page: Page, url: string | RegExp, method: string) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = { seen: 0, release };
  await page.route(url, async (route: Route) => {
    if (route.request().method() !== method) return route.continue();
    held.seen++;
    await gate;
    await route.continue();
  });
  return held;
}

describe.skipIf(!chrome)("a message on its way", () => {
  test("is in the chat the moment you press Send, lighter until the server has it", async () => {
    const bot = await f.bot("Writer");
    const { ctx, page } = await open(bot.id);
    try {
      const sending = await hold(page, `**/api/bots/${bot.id}/inbox`, "POST");
      const mine = page.locator(".transcript .bubble.me");
      await type(page, "Publish it on Friday morning.");
      // At once: in the chat, a little lighter, and the box is empty.
      await mine.getByText("Publish it on Friday morning.").waitFor({ timeout: 1000 });
      expect(await page.locator(".composer textarea").inputValue()).toBe("");
      await page.waitForTimeout(ARRIVED);
      expect(await mine.evaluate((el) => [el.classList.contains("on-its-way"), getComputedStyle(el).opacity])).toEqual([true, "0.55"]);
      expect(await page.locator(".under-line").count()).toBe(0);
      // Still on its way after three seconds: a small word under it, nothing to do.
      await page.waitForTimeout(1600);
      expect(await page.locator(".under-line").count()).toBe(0);
      await page.locator(".under-line").getByText("Sending…").waitFor({ timeout: 2500 });
      expect(sending.seen).toBe(1);

      // From here on its look is noted at every frame: it must never go out and come in again.
      await page.evaluate(() => {
        const w = window as unknown as { seen: number[]; watching: boolean };
        w.seen = [];
        w.watching = true;
        const look = () => {
          const mine = [...document.querySelectorAll<HTMLElement>(".transcript .bubble.me")].filter((el) =>
            el.textContent?.includes("Friday"),
          );
          w.seen.push(mine.length === 1 ? Number(getComputedStyle(mine[0]).opacity) : -mine.length);
          if (w.watching) requestAnimationFrame(look);
        };
        look();
      });
      sending.release();
      // The server has it: full colour, an ordinary message, and the bot answers.
      await page.locator(".transcript").getByText("Echo: Publish it on Friday morning.").waitFor();
      expect(await page.locator(".under-line").count()).toBe(0);
      expect(await mine.count()).toBe(1);
      expect(await mine.evaluate((el) => [el.classList.contains("on-its-way"), getComputedStyle(el).opacity])).toEqual([false, "1"]);
      const seen = await page.evaluate(() => {
        const w = window as unknown as { seen: number[]; watching: boolean };
        w.watching = false;
        return w.seen;
      });
      // Always exactly one bubble, lighter and then full: never gone, never fading in again.
      expect(seen.length).toBeGreaterThan(1);
      expect(seen.filter((v) => v !== 0.55 && v !== 1)).toEqual([]);
      expect(await stored(bot.id)).toEqual(["Publish it on Friday morning."]);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("goes out again by itself after a lost answer, and is stored once", async () => {
    const bot = await f.bot("Lossy");
    const ctx = await browser.newContext();
    const [name, value] = f.cookie().split("=");
    await ctx.addCookies([{ name, value, url: f.app.url }]);
    const page = await ctx.newPage();
    try {
      // The live socket is slow: what the server says on it arrives only when the test lets it.
      const late: (() => void)[] = [];
      let slow = false;
      await page.routeWebSocket(/\/api\/ws$/, (ws) => {
        const server = ws.connectToServer();
        server.onMessage((message) => {
          if (slow) late.push(() => ws.send(message));
          else ws.send(message);
        });
      });
      await page.goto(`${f.app.url}/#/bots/${bot.id}`);
      await page.locator(".composer textarea").waitFor();
      await page.waitForTimeout(300);
      // The server gets the message; its answer is lost on the way, twice.
      let lost = 0;
      let through = 0;
      await page.route(`**/api/bots/${bot.id}/inbox`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        if (lost >= 2) {
          through++;
          return route.continue();
        }
        lost++;
        await route.fetch();
        await route.abort("failed");
      });
      slow = true;
      await type(page, "only once, please");
      const mine = page.locator(".transcript .bubble.me");
      // Sent three times; the third answer arrives. The server has it: full colour.
      await waitFor(() => through === 1, 15_000);
      await page.waitForTimeout(ARRIVED);
      expect(await mine.evaluate((el) => [el.classList.contains("on-its-way"), getComputedStyle(el).opacity])).toEqual([false, "1"]);
      expect(await page.locator(".under-line").count()).toBe(0);
      expect(await stored(bot.id)).toEqual(["only once, please"]);

      // The socket catches up: an ordinary message with its answer, once.
      slow = false;
      for (const send of late) send();
      await page.locator(".transcript").getByText("Echo: only once, please").waitFor();
      await page.waitForTimeout(500);
      expect(await mine.count()).toBe(1);
      expect(await stored(bot.id)).toEqual(["only once, please"]);
      expect(await page.locator(".under-line").count()).toBe(0);
      expect(await page.locator(".toast").count()).toBe(0);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("is shown once when it became a message of the chat while the app was closed", async () => {
    const bot = await f.bot("Meanwhile");
    const ctx = await browser.newContext();
    const [name, value] = f.cookie().split("=");
    await ctx.addCookies([{ name, value, url: f.app.url }]);
    const page = await ctx.newPage();
    try {
      // The server's answer to the request arrives; what it says on the live socket does not.
      let silent = false;
      await page.routeWebSocket(/\/api\/ws$/, (ws) => {
        const server = ws.connectToServer();
        server.onMessage((message) => {
          if (!silent) ws.send(message);
        });
      });
      await page.goto(`${f.app.url}/#/bots/${bot.id}`);
      await page.locator(".composer textarea").waitFor();
      await page.waitForTimeout(900); // its copy and its number are saved
      silent = true;
      await type(page, "kept once");
      const mine = page.locator(".transcript .bubble.me");
      await mine.getByText("kept once").waitFor();
      await f.app.runner.idle(bot.id);
      await waitFor(async () => (await stored(bot.id)).length === 1);
      await page.waitForTimeout(600);
      expect(await page.locator(".transcript").getByText("Echo: kept once").count()).toBe(0);

      // Quit and opened again: it goes on from its number, and the message is in the chat once.
      silent = false;
      await page.reload();
      await page.locator(".transcript").getByText("Echo: kept once").waitFor({ timeout: 10_000 });
      await page.waitForTimeout(600);
      expect(await mine.allTextContents()).toEqual(["kept once"]);
      expect(await page.locator(".under-line").count()).toBe(0);
      expect(await stored(bot.id)).toEqual(["kept once"]);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("waits on the device without a network, also when the app is quit and opened again", async () => {
    const bot = await f.bot("Patient");
    // Through the relay, which can cut every connection (the browser's own "offline" leaves
    // sockets and the service worker connected).
    const { ctx, page } = await open(bot.id, link.url);
    try {
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await page.waitForTimeout(500);
      link.down();
      await type(page, "first");
      await type(page, "second");
      const mine = page.locator(".transcript .bubble.me");
      await mine.getByText("second").waitFor();
      await page.locator(".under-line").getByText("Sending…").first().waitFor({ timeout: 5000 });
      // Not reaching the server is never a failure.
      expect(await page.locator(".under-line.bad").count()).toBe(0);
      expect(await page.getByText("Not sent").count()).toBe(0);

      // Quit and opened again, still without a network: both are still there, in order.
      await page.reload();
      await mine.getByText("second").waitFor({ timeout: 10_000 });
      expect(await mine.allTextContents()).toEqual(["first", "second"]);
      expect(await stored(bot.id)).toEqual([]);

      // The network is back: they go out by themselves, in the order they were written.
      link.up();
      await page.locator(".transcript").getByText("Echo: second").waitFor({ timeout: 30_000 });
      expect(await stored(bot.id)).toEqual(["first", "second"]);
      await page.waitForTimeout(500);
      expect(await page.locator(".under-line").count()).toBe(0);
      expect(await mine.count()).toBe(2);
    } finally {
      link.up();
      await ctx.close();
    }
  }, 90_000);

  test("stays at the end while the bot is busy, and can be taken back", async () => {
    const bot = await f.bot("Counter");
    const { ctx, page } = await open(bot.id);
    try {
      await type(page, `/say ${"word ".repeat(1500)}`);
      await page.getByRole("button", { name: "Stop Counter" }).waitFor();
      await type(page, "Publish it on Friday morning.");
      // Full colour, at the end, with what happens next and a way back. No line under the box.
      const line = page.locator(".under-line");
      await line.getByText("Counter reads it next").waitFor();
      const waiting = page.locator(".transcript .bubble.me").last();
      expect(await waiting.textContent()).toBe("Publish it on Friday morning.");
      await page.waitForTimeout(ARRIVED);
      expect(await waiting.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
      expect(await page.getByText("Waiting to send").count()).toBe(0);
      expect(await page.locator(".waiting-tray").count()).toBe(0);
      // It is the last thing in the chat, under what the bot is doing.
      const order = await page.evaluate(() => {
        const y = (sel: string) => [...document.querySelectorAll(sel)].at(-1)?.getBoundingClientRect().top ?? -1;
        return y(".live-row") < y(".under-line");
      });
      expect(order).toBe(true);

      // (The bot's words grow above it while it writes: the button moves, and is pressed as it is.)
      await line.getByRole("button", { name: "Remove" }).click({ force: true });
      await line.waitFor({ state: "detached" });
      expect(await page.locator(".transcript").getByText("Publish it on Friday morning.").count()).toBe(0);
      expect((await f.api("GET", `/api/bots/${bot.id}/inbox`)).body).toEqual([]);
      f.app.runner.stop(bot.id);
      await f.app.runner.idle(bot.id);
      expect((await stored(bot.id)).length).toBe(1);
    } finally {
      f.app.runner.stop(bot.id);
      await ctx.close();
    }
  }, 60_000);

  test("says so only when the server says no, and holds the messages after it", async () => {
    const bot = await f.bot("Strict");
    const { ctx, page } = await open(bot.id);
    try {
      // The server refuses one message, in its words.
      await page.route(`**/api/bots/${bot.id}/inbox`, async (route) => {
        const body = route.request().postDataJSON() as { text?: string } | null;
        if (route.request().method() === "POST" && body?.text === "not this one")
          return route.fulfill({
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({ error: "Strict cannot take this." }),
          });
        await route.continue();
      });
      await type(page, "not this one");
      await type(page, "and then this");
      const bad = page.locator(".under-line.bad");
      await bad.getByText("Not sent: Strict cannot take this.").waitFor();
      expect(await bad.getByRole("button").allTextContents()).toEqual(["Try again", "Edit", "Remove"]);
      // The one after it waits, and says why; nothing was stored.
      await page.locator(".under-line").getByText("Waits for the message above").waitFor();
      expect(await stored(bot.id)).toEqual([]);

      // Try again: the server says no again.
      await bad.getByRole("button", { name: "Try again" }).click();
      await bad.getByText("Not sent: Strict cannot take this.").waitFor();
      // Edit: its words go back into the box, and the message leaves the chat.
      await bad.getByRole("button", { name: "Edit" }).click();
      expect(await page.locator(".composer textarea").inputValue()).toBe("not this one");
      await bad.waitFor({ state: "detached" });
      // The one that waited goes out now.
      await page.locator(".transcript").getByText("Echo: and then this").waitFor();
      expect(await stored(bot.id)).toEqual(["and then this"]);
      expect(await page.locator(".under-line").count()).toBe(0);
    } finally {
      await ctx.close();
    }
  }, 60_000);

  test("on the slow link it shows at once and arrives in seconds", async () => {
    const bot = await f.bot("Far");
    const { ctx, page } = await open(bot.id, link.url);
    try {
      await page.locator(".transcript-empty, .transcript-inner").first().waitFor();
      await page.waitForTimeout(500);
      link.set(RELAYED);
      link.reset();
      const start = performance.now();
      await type(page, "over the slow link");
      await page.locator(".transcript .bubble.me").getByText("over the slow link").waitFor({ timeout: 1000 });
      const shown = performance.now() - start;
      await page.locator(".transcript").getByText("Echo: over the slow link").waitFor({ timeout: 20_000 });
      const answered = (performance.now() - start) / 1000;
      // In the chat at once, whatever the link; the answer after a couple of round trips.
      expect(shown).toBeLessThan(500);
      expect(answered).toBeLessThan(8);
      expect(link.bytes.up).toBeLessThan(3000);
      if (process.env.OPENBOT_TEST_NUMBERS)
        console.log(
          `slow link: shown after ${Math.round(shown)} ms, answered after ${answered.toFixed(1)} s, ${link.bytes.up} B up, ${link.bytes.down} B down`,
        );
    } finally {
      link.set({ bytesPerSecond: Number.POSITIVE_INFINITY, delayMs: 0 });
      await ctx.close();
    }
  }, 60_000);
});

describe.skipIf(!chrome)("Stop and Allow on their way", () => {
  test("Stop is taken at once: the button turns, the line says Stopping…, a second press does nothing", async () => {
    const bot = await f.bot("Runner");
    const { ctx, page } = await open(bot.id);
    try {
      const stopping = await hold(page, `**/api/bots/${bot.id}/run*`, "DELETE");
      await type(page, `/say ${"word ".repeat(2500)}`);
      const stop = page.getByRole("button", { name: "Stop Runner" });
      await stop.waitFor();
      expect(await stop.isEnabled()).toBe(true);
      await stop.click();
      // At once, before the server has answered.
      await page.locator(".live-label").getByText("Stopping…").waitFor({ timeout: 1000 });
      expect(await stop.isDisabled()).toBe(true);
      expect(
        await stop.evaluate((el) => [el.classList.contains("stopping"), getComputedStyle(el).opacity, !!el.querySelector(".turning")]),
      ).toEqual([true, "0.45", true]);
      await stop.click({ force: true }).catch(() => {});
      await page.waitForTimeout(300);
      expect(stopping.seen).toBe(1);
      expect(f.app.runner.state(bot.id)).toBe("running");

      stopping.release();
      // The server stopped it: "Stopped.", and the button is the usual one again.
      await page.locator(".transcript").getByText("Stopped.").waitFor();
      await stop.waitFor({ state: "detached" });
      expect(await page.locator(".live-label").count()).toBe(0);
    } finally {
      f.app.runner.stop(bot.id);
      await ctx.close();
    }
  }, 60_000);

  test("a Stop whose answer is lost is sent again, and stops once; one that comes too late stops nothing", async () => {
    const bot = await f.bot("Twice");
    const { ctx, page } = await open(bot.id);
    try {
      let lost = 0;
      await page.route(`**/api/bots/${bot.id}/run*`, async (route) => {
        if (route.request().method() !== "DELETE" || lost >= 1) return route.continue();
        lost++;
        await route.fetch();
        await route.abort("failed");
      });
      await type(page, `/say ${"word ".repeat(2500)}`);
      const stop = page.getByRole("button", { name: "Stop Twice" });
      await stop.click();
      await page.locator(".transcript").getByText("Stopped.").waitFor({ timeout: 15_000 });
      await page.waitForTimeout(2500);
      expect(await page.locator(".transcript").getByText("Stopped.").count()).toBe(1);
      expect(await page.locator(".toast").count()).toBe(0);
      await page.unroute(`**/api/bots/${bot.id}/run*`);

      // It finished first: the Stop arrives when the bot is done, and nothing says "Stopped".
      const late = await hold(page, `**/api/bots/${bot.id}/run*`, "DELETE");
      await type(page, `/say ${"word ".repeat(300)}`);
      await stop.click();
      await page.locator(".live-label").getByText("Stopping…").waitFor();
      await f.app.runner.idle(bot.id);
      await stop.waitFor({ state: "detached" });
      late.release();
      // The bot begins something new; the late Stop does not touch it.
      await type(page, "still here?");
      await page.locator(".transcript").getByText("Echo: still here?").waitFor();
      expect(await page.locator(".transcript").getByText("Stopped.").count()).toBe(1);
      expect(await page.locator(".toast").count()).toBe(0);
      // And the button is an ordinary Stop again for what the bot does next.
      await type(page, `/say ${"word ".repeat(2500)}`);
      await stop.waitFor();
      expect(await stop.evaluate((el) => [(el as HTMLButtonElement).disabled, el.classList.contains("stopping")])).toEqual([false, false]);
      expect(await page.locator(".live-label").getByText("Stopping…").count()).toBe(0);
    } finally {
      f.app.runner.stop(bot.id);
      await ctx.close();
    }
  }, 90_000);

  test("an answer to a card is taken at once: your button turns, the others dim", async () => {
    const bot = await f.bot("Careful");
    const { ctx, page } = await open(bot.id);
    try {
      const answering = await hold(page, "**/api/approvals/*", "PATCH");
      await type(page, "/sh ls");
      const bar = page.locator(".approval-bar");
      const allow = bar.getByRole("button", { name: "Allow", exact: true });
      await allow.waitFor({ timeout: 6000 }).catch(async (err) => {
        await page.screenshot({ path: `${process.env.SHOTS ?? "/tmp"}/approval-missing.png` });
        console.log(
          "TRANSCRIPT",
          (await page.locator(".transcript").textContent())?.slice(0, 400),
          "APPROVALS",
          JSON.stringify((await f.api("GET", "/api/approvals")).body).slice(0, 300),
          "STATE",
          f.app.runner.state(bot.id),
        );
        throw err;
      });
      await allow.click();
      // At once: Allow turns; Deny and Always allow dim; nothing can be pressed twice.
      await bar.locator(".turning").waitFor({ timeout: 1000 });
      expect(await allow.evaluate((el) => !!el.querySelector(".turning"))).toBe(true);
      for (const name of ["Deny", "Always allow"]) {
        const other = bar.getByRole("button", { name });
        expect(await other.evaluate((el) => [(el as HTMLButtonElement).disabled, getComputedStyle(el).opacity])).toEqual([true, "0.45"]);
      }
      expect(await allow.isDisabled()).toBe(true);
      expect(answering.seen).toBe(1);
      expect(f.got.filter((m) => m.t === "tool.call" && m.botId === bot.id).length).toBe(0);

      answering.release();
      // The server has the answer: the card closes, and the bot goes on.
      await bar.waitFor({ state: "detached" });
      await f.app.runner.idle(bot.id);
      await page.locator(".transcript").getByText("shell done").waitFor();
    } finally {
      f.app.runner.stop(bot.id);
      await ctx.close();
    }
  }, 60_000);

  test("the server decides: another device's answer stands, and a refusal speaks", async () => {
    const bot = await f.bot("Asked");
    const { ctx, page } = await open(bot.id);
    try {
      const answering = await hold(page, "**/api/approvals/*", "PATCH");
      await type(page, "/sh ls");
      const bar = page.locator(".approval-bar");
      await bar.getByRole("button", { name: "Allow", exact: true }).click();
      await bar.locator(".turning").waitFor();
      // Another of your devices says no first.
      const card = (await f.api("GET", "/api/approvals")).body.find((a: any) => a.botId === bot.id);
      expect((await f.api("PATCH", `/api/approvals/${card.id}`, { decision: "deny" })).body.status).toBe("denied");
      await bar.waitFor({ state: "detached" });
      answering.release();
      await f.app.runner.idle(bot.id);
      await page.waitForTimeout(300);
      // The command never ran, and nothing complains: your late answer counted for nothing.
      expect(f.got.filter((m) => m.t === "tool.call" && m.botId === bot.id).length).toBe(0);
      expect(await page.locator(".toast").count()).toBe(0);
      await page.unroute("**/api/approvals/*");

      // A refusal: the server says the question is gone, in its words, and the buttons come back.
      await page.route("**/api/approvals/*", (route) =>
        route.request().method() === "PATCH"
          ? route.fulfill({
              status: 409,
              contentType: "application/json",
              body: JSON.stringify({ error: "This approval is no longer waiting." }),
            })
          : route.continue(),
      );
      await type(page, "/sh pwd");
      const again = page.locator(".approval-bar");
      const deny = again.getByRole("button", { name: "Deny" });
      await deny.click();
      await page.locator(".toast").getByText("This approval is no longer waiting.").waitFor();
      expect(await again.locator(".turning").count()).toBe(0);
      expect(await deny.isEnabled()).toBe(true);
      expect(await again.getByRole("button", { name: "Allow", exact: true }).evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    } finally {
      f.app.runner.stop(bot.id);
      await ctx.close();
    }
  }, 60_000);
});
