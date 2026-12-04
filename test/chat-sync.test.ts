// A chat on a device must end up with every message the server has, also when its live
// socket went away and messages arrived meanwhile (seen on a slow, relayed link: the
// developer's MacBook lacked five messages that the server and their other Mac had).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium, type WebSocketRoute } from "playwright-core";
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

async function waitFor(ok: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

describe.skipIf(!chrome)("a chat that lost its live socket", () => {
  test("gets every message back, also when a live one arrives before it has caught up", async () => {
    const signup = await fetch(`${app.url}/api/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner", password: "password123" }),
    });
    const cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0];
    const call = (method: string, path: string, body?: unknown) =>
      fetch(app.url + path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }).then((r) => (r.status === 204 ? null : r.json()));
    const bot = await call("POST", "/api/bots", { name: "Gap" });
    const say = async (text: string) => {
      await call("POST", `/api/bots/${bot.id}/inbox`, { text });
      await app.runner.idle(bot.id);
    };
    await say("one");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const ctx = await browser.newContext();
      const [name, value] = cookie.split("=");
      await ctx.addCookies([{ name, value, url: app.url }]);
      const page = await ctx.newPage();
      const sockets: { page: WebSocketRoute; server: WebSocketRoute }[] = [];
      await page.routeWebSocket(/\/api\/ws$/, (ws) => {
        sockets.push({ page: ws, server: ws.connectToServer() });
      });
      const asked: string[] = [];
      page.on("request", (r) => {
        if (r.url().includes("/messages")) asked.push(r.url().replace(app.url, ""));
      });
      // Over a slow link the page's lists answer late; here only once the socket came back.
      let slow = false;
      await page.route(/\/api\/bots$/, async (route) => {
        if (slow) await Bun.sleep(2500);
        await route.continue();
      });

      await page.goto(`${app.url}/#/bots/${bot.id}`);
      await page.locator(".transcript").getByText("Echo: one").waitFor();
      await waitFor(() => sockets.length === 1);

      // The live socket goes away; meanwhile the bot gets and answers "two".
      slow = true;
      await sockets[0].page.close();
      await sockets[0].server.close();
      await say("two");
      // The page connects again by itself; "three" arrives live before it has caught up.
      await waitFor(() => sockets.length === 2);
      await say("three");
      await page.locator(".transcript").getByText("Echo: three").waitFor();
      // It catches up from the last message it fetched, not from "three", which came live.
      const transcript = page.locator(".transcript");
      await transcript.getByText("Echo: two").waitFor({ timeout: 15_000 });
      const { messages } = (await call("GET", `/api/bots/${bot.id}/messages?limit=50`)) as {
        messages: { id: number; content: unknown }[];
      };
      const fetched = messages.find((m) => JSON.stringify(m.content).includes("Echo: one"))?.id;
      expect(asked.filter((a) => a.includes("after="))).toEqual([`/api/bots/${bot.id}/messages?after=${fetched}&limit=500`]);
      const text = (await transcript.textContent()) ?? "";
      const at = ["Echo: one", "Echo: two", "Echo: three"].map((t) => text.indexOf(t));
      expect(at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1]))).toBe(true);
    } finally {
      await browser.close();
    }
  }, 60_000);
});
