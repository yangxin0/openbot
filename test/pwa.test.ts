// The installable web app: manifest, icons, service worker (shell only, never
// API data), the phone drawer, and opening without a network.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;

beforeAll(async () => {
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
  );
});

afterAll(() => app.stop());

describe("installable web app", () => {
  test("the manifest names the app and its icons", async () => {
    const res = await fetch(`${app.url}/manifest.webmanifest`);
    expect(res.headers.get("content-type")).toBe("application/manifest+json");
    const m = await res.json();
    expect(m).toMatchObject({ name: "OpenBot", start_url: "/", display: "standalone", theme_color: "#1e1e1e" });
    for (const icon of m.icons) {
      const img = await fetch(app.url + icon.src);
      expect(img.status).toBe(200);
      const bytes = new Uint8Array(await img.arrayBuffer());
      expect([...bytes.slice(1, 4)].map((b) => String.fromCharCode(b)).join("")).toBe("PNG");
    }
    expect(m.icons.some((i: any) => i.purpose === "maskable")).toBe(true);
    expect((await fetch(`${app.url}/icons/../secret`)).status).toBe(404);
  });

  test("the service worker is served fresh and never caches API data", async () => {
    const res = await fetch(`${app.url}/sw.js`);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const code = await res.text();
    for (const path of ["/api/", "/hooks/", "/t/", "/download/"]) expect(code).toContain(path.replace(/\//g, "\\/"));
  });
});

describe.skipIf(!chrome)("in a browser", () => {
  test("phones get a drawer; the app opens offline from the kept shell", async () => {
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const page = await ctx.newPage();
      await page.goto(app.url);
      // First visit: no account yet, so the sign-up form shows.
      await page.getByText("Bots that work on your own computers.").waitFor();
      expect(await page.locator('link[rel="manifest"]').getAttribute("href")).toBe("/manifest.webmanifest");
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));

      // Sign up, then the drawer.
      await page.getByLabel("Username").fill("owner");
      await page.getByLabel("Password").fill("password123");
      await page.getByRole("button", { name: /Create account|Sign in/ }).click();
      await page.getByRole("button", { name: "Open the menu" }).waitFor();
      const sidebar = page.locator(".sidebar");
      expect(await sidebar.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
      await page.getByRole("button", { name: "Open the menu" }).click();
      await page.waitForTimeout(300);
      expect(await sidebar.evaluate((el) => el.getBoundingClientRect().left)).toBe(0);
      await page.getByRole("link", { name: "Settings" }).click();
      await page.waitForTimeout(300);
      expect(await sidebar.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
      await page.getByText("Install OpenBot").first().waitFor();

      // Offline: the page still opens from the service worker's copy.
      await page.reload();
      await ctx.setOffline(true);
      await page.reload();
      await page
        .getByRole("button", { name: "Open the menu" })
        .waitFor({ timeout: 5000 })
        .catch(async () => {
          // Signed-in data cannot load offline; the shell (or its boot screen) must still render.
          expect(await page.locator("#root").count()).toBe(1);
        });
      expect(await page.title()).toBe("OpenBot");
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("chat history stays on the device: a reopened chat asks for no messages, and shows offline", async () => {
    // The owner signed up in the test above.
    const owner = app.store.userByName("owner")!;
    const session = app.store.createSession(owner.id, 3_600_000);
    const call = (method: string, path: string, body?: unknown) =>
      fetch(app.url + path, {
        method,
        headers: { cookie: `openbot_session=${session}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }).then((r) => (r.status === 204 ? null : r.json()));
    const bot = await call("POST", "/api/bots", { name: "Diary" });
    const say = async (text: string) => {
      await call("POST", `/api/bots/${bot.id}/inbox`, { text });
      await app.runner.idle(bot.id);
    };
    for (const text of ["one", "two", "three"]) await say(text);

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext();
      await ctx.addCookies([{ name: "openbot_session", value: session, url: app.url }]);
      const asked: string[] = [];
      ctx.on("request", (r) => {
        if (r.url().includes("/messages")) asked.push(r.url().replace(app.url, ""));
      });
      let page = await ctx.newPage();
      await page.goto(`${app.url}/#/bots/${bot.id}`);
      await page.locator(".transcript").getByText("Echo: three").waitFor();
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await page.waitForTimeout(800); // the copy is written a moment after the messages arrive
      expect(asked).toEqual([`/api/bots/${bot.id}/messages?limit=150`]);
      await page.close();

      // A new message while the app was closed: opening again shows the copy, and the message
      // comes on the live socket with the other changes it missed. No page is asked for.
      await say("four");
      asked.length = 0;
      page = await ctx.newPage();
      await page.goto(`${app.url}/#/bots/${bot.id}`);
      await page.locator(".transcript").getByText("Echo: four").waitFor();
      expect(asked).toEqual([]);

      // Bot pictures are alive: the eyes blink, and stay still for people who ask for less motion.
      const eyes = page.locator(".nav-row .pic .pic-eyes").first();
      expect(await eyes.evaluate((el) => getComputedStyle(el).animationName)).toBe("pic-blink");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForTimeout(100);
      expect(await eyes.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.waitForTimeout(100);
      // Pointed at (its row), a picture makes a face and drops it when the pointer leaves;
      // with reduced motion it does not react.
      const row = page.locator(".nav-row").first();
      await row.hover();
      expect(await row.locator(".pic").getAttribute("class")).toMatch(/has-face face-(wink|surprised|happy|curious|attentive)/);
      await page.mouse.move(900, 700);
      expect(await row.locator(".pic").getAttribute("class")).not.toContain("has-face");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForTimeout(100);
      await row.hover();
      expect(await row.locator(".pic").getAttribute("class")).not.toContain("has-face");
      await page.mouse.move(900, 700);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.waitForTimeout(800);

      // Offline: the saved bots and messages still show.
      await ctx.setOffline(true);
      await page.reload();
      await page.locator(".transcript").getByText("Echo: four").waitFor({ timeout: 10_000 });
      // After a while without the server, one line says what you are looking at; no label, no mode.
      await page.getByText("Showing saved messages. Newer ones will show by themselves.").waitFor({ timeout: 15_000 });
      expect(await page.getByText(/^(Offline|Connecting)$/).count()).toBe(0);
      expect(await page.locator(".sidebar .nav-name").getByText("Diary").count()).toBe(1);
      // The sidebar shows each bot's last message.
      expect(await page.locator(".sidebar .nav-preview").first().textContent()).toBe("Echo: four");

      // Signing out deletes the copy.
      await ctx.setOffline(false);
      await page.goto(`${app.url}/#/settings`);
      await page.locator(".account-card").getByRole("button", { name: "Sign out" }).click();
      await page.getByLabel("Username").waitFor();
      await page.waitForTimeout(600);
      const left = await page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const req = indexedDB.open("openbot-history");
            req.onsuccess = () => {
              const count = req.result.transaction("lists").objectStore("lists").count();
              count.onsuccess = () => resolve(count.result);
            };
          }),
      );
      expect(left).toBe(0);
    } finally {
      await browser.close();
    }
  }, 60_000);
});
