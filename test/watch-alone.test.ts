// The phone app's live view (PLAN 160g2, the canvas's "Watching on a phone"): its web view opens a page ticket,
// which signs that web view in with a cookie no script reads and goes to `?window=watch`, where the web app draws
// the live view alone and tells the app when it is closed. The app's own side is in apps/mobile (WatchTests);
// here the app is a stand-in that writes down what the page posts to it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let browser: Browser;
/** The phone app's session: it has no page, so it gets its token and sends it as the cookie. */
let token = "";
let ops: BotDTO;

const call = (method: string, path: string, body?: unknown) =>
  fetch(app.url + path, {
    method,
    headers: { cookie: `openbot_session=${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => (r.status === 204 ? null : r.json()));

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
  token = ((await signup.json()) as { token: string }).token;
  ops = (await call("POST", "/api/bots", { name: "Ops" })) as BotDTO;
  if (chrome) browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await app.stop();
}, 15_000);

/** A web view that has nothing of the app's (no cookie), with a stand-in for the app's message bridge. */
async function webView() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    const posted: string[] = [];
    const w = window as unknown as Record<string, unknown>;
    w.posted = posted;
    w.ReactNativeWebView = { postMessage: (m: string) => posted.push(m) };
  });
  return { ctx, page, posted: () => page.evaluate(() => (window as unknown as { posted: string[] }).posted) };
}

describe.skipIf(!chrome)("the phone app's live view", () => {
  test("a ticket signs the web view in and shows the live view alone; closing it tells the app", async () => {
    const made = (await call("POST", "/api/page-tickets", { to: `/?window=watch&part=desktop#/bots/${ops.id}` })) as {
      url: string;
      ticket: string;
    };
    const v = await webView();
    try {
      // The app's web view sends the ticket in the header of its first request.
      await v.page.route("**/page-tickets", (r) =>
        r.continue({ headers: { ...r.request().headers(), "x-openbot-page-ticket": made.ticket } }),
      );
      await v.page.goto(app.url + made.url);
      const view = v.page.getByRole("dialog", { name: "Watch Ops" });
      await view.waitFor();
      expect(new URL(v.page.url()).search).toBe("?window=watch&part=desktop");
      // The part the app asked for, and nothing of the rest of the app.
      expect(await view.getByRole("button", { name: "Desktop" }).getAttribute("aria-pressed")).toBe("true");
      expect(await v.page.locator(".nav-row, .composer").count()).toBe(0);
      // Signed in by a cookie no script of the page can read.
      expect(await v.page.evaluate(() => document.cookie)).not.toContain("openbot_session");
      expect((await v.ctx.cookies()).find((c) => c.name === "openbot_session")?.httpOnly).toBe(true);
      await view.getByRole("button", { name: "Close" }).click();
      await v.page.waitForFunction(() => (window as unknown as { posted: string[] }).posted.length > 0, null, { timeout: 5000 });
      expect(await v.posted()).toEqual(["close"]);
    } finally {
      await v.ctx.close();
    }
  }, 60_000);

  test("without its ticket the page never offers to sign in, and the app hears it cannot be shown", async () => {
    const v = await webView();
    try {
      await v.page.goto(`${app.url}/?window=watch#/bots/${ops.id}`);
      await v.page.getByText("Open it again from the app.").waitFor();
      expect(await v.page.getByLabel("Password").count()).toBe(0);
      await v.page.waitForFunction(() => (window as unknown as { posted: string[] }).posted.length > 0, null, { timeout: 5000 });
      expect(await v.posted()).toEqual(["failed"]);
      // A link to the ticket page (no header) opens nothing, nor does a used ticket.
      const made = (await call("POST", "/api/page-tickets", { to: `/?window=watch#/bots/${ops.id}` })) as { url: string; ticket: string };
      expect((await v.page.goto(app.url + made.url))?.status()).toBe(410);
      const used = await fetch(app.url + made.url, { redirect: "manual", headers: { "x-openbot-page-ticket": made.ticket } });
      expect(used.status).toBe(303);
      const again = await fetch(app.url + made.url, { redirect: "manual", headers: { "x-openbot-page-ticket": made.ticket } });
      expect(again.status).toBe(410);
    } finally {
      await v.ctx.close();
    }
  }, 60_000);
});
