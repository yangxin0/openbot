// You on a phone (PLAN 159e, the canvas's Phone page): from your initial on your bots, your account and rows for
// Settings' sections, the theme, templates and this server; in the phone apps their lock and another server; and
// signing out. A row opens its section on its own, with a way back. A wide window keeps Settings' dialog.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import { type FakeComputer, fakeComputer } from "./fixtures/fake-computer.ts";

const chrome = detectBrowser(null, realEnv());

describe.skipIf(!chrome)("you on a phone", () => {
  let f: FakeComputer;
  let browser: Browser;

  /** A phone, signed in; `app` plays the phone apps' bridge (window.openbotApp) and keeps what it was told. */
  const open = async (width: number, hash: string, app = false) => {
    const ctx = await browser.newContext({ viewport: { width, height: 874 }, isMobile: width < 600, hasTouch: width < 600 });
    if (app)
      await ctx.addInitScript(() => {
        const told: unknown[] = [];
        (window as unknown as { told: unknown[] }).told = told;
        (window as unknown as { openbotApp: object }).openbotApp = {
          platform: "ios",
          requireBiometrics: false,
          setBots: () => {},
          setRequireBiometrics: (on: boolean) => told.push({ lock: on }),
          chooseServer: () => told.push("chooseServer"),
        };
      });
    const [name, value] = f.cookie().split("=");
    await ctx.addCookies([{ name, value, url: f.app.url }]);
    const page = await ctx.newPage();
    await page.goto(`${f.app.url}/${hash}`);
    return page;
  };
  const labels = (page: Awaited<ReturnType<typeof open>>) =>
    page
      .locator(".phone-you .row-line-label")
      .allTextContents()
      .then((all) => all.map((t) => t.trim()));

  beforeAll(async () => {
    f = await fakeComputer({ routes: await webRoutes() });
    browser = await chromium.launch({ executablePath: chrome?.executable, headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await f?.stop();
  });

  test("your initial opens you: your account, Settings' sections, the app's rows and signing out", async () => {
    const page = await open(402, "");
    try {
      await page.getByRole("link", { name: "You: settings" }).click();
      const you = page.getByRole("dialog", { name: "You" });
      await you.waitFor();
      expect(await labels(page)).toEqual([
        "ownerAdmin · change password",
        "Computers",
        "Vault",
        "Notifications",
        "Devices",
        "Theme",
        "Templates",
        "This server",
      ]);
      // Not in a browser: the phone apps' lock and server.
      expect(await page.getByText("Choose another server").count()).toBe(0);
      // A row opens its section on its own, with a way back to you.
      await you.getByRole("link", { name: /Vault/ }).click();
      const vault = page.getByRole("dialog", { name: "Vault" });
      await vault.getByRole("button", { name: "Add to the vault" }).waitFor();
      await vault.getByRole("link", { name: "Back to you" }).click();
      await page.getByRole("dialog", { name: "You" }).waitFor();
      // Close goes back to your bots.
      await page.getByRole("button", { name: "Close settings" }).click();
      await page.locator(".phone-list").waitFor();
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("in the phone apps, you holds their lock and another server", async () => {
    const page = await open(402, "#/settings", true);
    try {
      await page.getByRole("dialog", { name: "You" }).waitFor();
      await page.getByLabel("Lock with Face ID").check();
      await page.getByRole("button", { name: "Choose another server" }).click();
      expect(await page.evaluate(() => (window as unknown as { told: unknown[] }).told)).toEqual([{ lock: true }, "chooseServer"]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("signing out from you signs this device out", async () => {
    const page = await open(402, "#/settings");
    try {
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByLabel("Password").waitFor();
      // Signed out on the server too: a fresh sign-in is needed.
      expect((await f.api("GET", "/api/session")).body.user).toBeNull();
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("a wide window keeps Settings' dialog, with its sections beside", async () => {
    // The phone test above signed the cookie's session out: sign in again.
    await f.api("POST", "/api/session", { username: "owner", password: "password123" });
    const page = await open(1200, "#/settings");
    try {
      await page.getByRole("navigation", { name: "Settings sections" }).waitFor();
      expect(await page.locator(".phone-you").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
