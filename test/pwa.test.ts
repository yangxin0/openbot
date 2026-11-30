// The installable web app: manifest, icons, service worker (shell only, never
// API data), the phone drawer, and opening without a network.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";

const chrome = detectBrowser(null, realEnv(), false);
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
    expect(m).toMatchObject({ name: "OpenBot", start_url: "/", display: "standalone", theme_color: "#3047d1" });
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
});
