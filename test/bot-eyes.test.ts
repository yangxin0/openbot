// Bots' eyes in the web app (PLAN 184, the canvas's "Bots' eyes"): a choice in Settings, General, Appearance,
// kept on the device like the theme. A device that never chose shows every bot looking up; "Each its own look"
// gives each bot the look of its id, at once, and it is still so after the page is loaded again.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { LOOKS, lookOf } from "../src/client/picture-look.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
let cookie = "";
const bots: BotDTO[] = [];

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
  const call = (method: string, path: string, body: unknown) =>
    fetch(app.url + path, { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) =>
      r.json(),
    );
  // Round bots (a circle gives a look all its room), each read, so each rests: enough of them that two look differently.
  for (let i = 0; i < 6; i++) {
    const bot = (await call("POST", "/api/bots", { name: `Bot ${i}`, pictureStyle: "soft", shape: "circle", color: "#8b5cf6" })) as BotDTO;
    await call("POST", `/api/bots/${bot.id}/inbox`, { text: "/say Here." });
    await app.runner.idle(bot.id);
    await call("PATCH", `/api/bots/${bot.id}`, { readAt: Date.now() + 60_000 });
    bots.push(bot);
  }
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await app.stop();
}, 15_000);

async function open(): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 1040, height: 760 }, reducedMotion: "reduce" });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: app.url }]);
  const page = await ctx.newPage();
  await page.goto(`${app.url}/#/bots/${bots[0].id}`);
  await page.locator(".transcript").getByText("Here.").last().waitFor();
  return { ctx, page };
}

/** Where each bot's eyes rest in the list, by its name: what the picture was given, and where the eyes are drawn. */
const rests = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll(".nav-row")].map((row) => {
        const look = row.querySelector<SVGGElement>(".pic-look");
        const style = look ? getComputedStyle(look) : null;
        const name = row.textContent?.match(/Bot \d/)?.[0] ?? "";
        return [name, `${style?.getPropertyValue("--look-x").trim()} ${style?.getPropertyValue("--look-y").trim()} ${style?.transform}`];
      }),
    ),
  );
const rest = (look: { dx: number; dy: number }) => `${look.dx}px ${look.dy}px matrix(1, 0, 0, 1, ${look.dx}, ${look.dy})`;
/** The eyes glide to their place (160 ms): asked again until they rest as said, five seconds at most. */
async function restsAs(page: Page, want: Record<string, string>) {
  const end = Date.now() + 5_000;
  let got = await rests(page);
  while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < end) {
    await page.waitForTimeout(100);
    got = await rests(page);
  }
  expect(got).toEqual(want);
}
const saved = (page: Page) => page.evaluate(() => localStorage.getItem("openbot.botEyes"));

async function choose(page: Page, title: string) {
  await page.goto(`${app.url}/#/settings/general`);
  await page.getByLabel("Bots' eyes").selectOption({ label: title });
  await page.goto(`${app.url}/#/bots/${bots[0].id}`);
  await page.locator(".nav-row").first().waitFor();
}

describe.skipIf(!chrome)("bots' eyes in the web app", () => {
  test("a device that never chose shows every bot looking up; Each its own look gives each the look of its id, and it stays", async () => {
    const own = Object.fromEntries(bots.map((b) => [b.name, rest(lookOf(b.id, "own"))]));
    const up = Object.fromEntries(bots.map((b) => [b.name, rest(LOOKS[0])]));
    // Else the test would see no difference between the two choices.
    expect(new Set(Object.values(own)).size).toBeGreaterThan(1);
    const { ctx, page } = await open();
    try {
      expect(await saved(page)).toBeNull();
      expect(await rests(page)).toEqual(up);

      await page.goto(`${app.url}/#/settings/general`);
      const select = page.getByLabel("Bots' eyes");
      expect(await select.inputValue()).toBe("up");
      expect(await select.locator("option").allTextContents()).toEqual(["Looking up", "Each its own look"]);
      await choose(page, "Each its own look");
      expect(await saved(page)).toBe("own");
      await restsAs(page, own);

      await page.reload();
      await page.locator(".nav-row").first().waitFor();
      await restsAs(page, own);

      await choose(page, "Looking up");
      expect(await saved(page)).toBe("up");
      await restsAs(page, up);
    } finally {
      await ctx.close();
    }
  }, 60_000);
});
