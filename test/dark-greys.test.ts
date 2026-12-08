// In the dark the four greys a chat is made of are Grok Bot's own (the developer, 8 Dec 2026, measured in Grok Bot:
// 14, 18, 29 and 31 of 255; the canvas's "Foundations" board): the sidebar, the chat, a bot's reply and the message
// box. Light stays as it was.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let cookie = "";
let bot: BotDTO;

beforeAll(async () => {
  if (!chrome) return;
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
  );
  const signup = await fetch(`${app.url}/api/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "password123" }),
  });
  cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0] as string;
  const call = (method: string, path: string, body?: unknown) =>
    fetch(app.url + path, { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) =>
      r.json(),
    );
  bot = await call("POST", "/api/bots", { name: "Writer" });
  // The stand-in model answers: a bot's reply is on the page.
  await call("POST", `/api/bots/${bot.id}/inbox`, { text: "hello" });
  await app.runner.idle(bot.id);
  browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  await app.stop();
}, 15_000);

async function open(theme: "dark" | "light"): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1040, height: 760 }, colorScheme: theme });
  await ctx.addCookies([{ name: cookie.split("=")[0] as string, value: cookie.split("=")[1] as string, url: app.url }]);
  const page = await ctx.newPage();
  await page.goto(`${app.url}/#/bots/${bot.id}`);
  await page.locator(".bubble.bot").first().waitFor();
  return page;
}

/** The colour each of the four places is painted in. */
const greys = (page: Page) =>
  page.evaluate(() => {
    const bg = (selector: string) => getComputedStyle(document.querySelector(selector) as Element).backgroundColor;
    return { sidebar: bg(".sidebar"), chat: bg(".main"), reply: bg(".bubble.bot"), box: bg(".composer-box") };
  });

describe.skipIf(!chrome)("the four greys of a chat", () => {
  test("in the dark they are Grok Bot's: 14, 18, 29 and 31", async () => {
    const page = await open("dark");
    expect(await greys(page)).toEqual({
      sidebar: "rgb(14, 14, 14)",
      chat: "rgb(18, 18, 18)",
      reply: "rgb(29, 29, 29)",
      box: "rgb(31, 31, 31)",
    });
    // The same when the dark is chosen in the app rather than by the system.
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.emulateMedia({ colorScheme: "light" });
    expect((await greys(page)).sidebar).toBe("rgb(14, 14, 14)");
    expect((await greys(page)).reply).toBe("rgb(29, 29, 29)");
    await page.context().close();
  }, 60_000);

  test("light stays as it was", async () => {
    const page = await open("light");
    expect(await greys(page)).toEqual({
      sidebar: "rgb(246, 246, 246)",
      chat: "rgb(255, 255, 255)",
      reply: "rgb(241, 241, 241)",
      box: "rgb(255, 255, 255)",
    });
    await page.context().close();
  }, 60_000);
});
