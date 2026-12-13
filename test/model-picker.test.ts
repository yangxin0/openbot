// The model in a chat's top row (the canvas's "The model in a chat's top row" board): the top row names who makes
// the bot's model, the menu names the models by their own names, and with more than one provider each one's models
// stand under its name. The server says both for every model (`provider`, `name`); the page says the one or the other.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { createProviderEntry, Models } from "../src/server/agent/models.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";

const chrome = detectBrowser(null, realEnv());

/** A model list as a provider answers it: Anthropic's Models API (with its names), or an OpenAI-style /models. */
const lists = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/v1/models" && req.headers.get("x-api-key")) {
      return Response.json({ data: [{ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }], has_more: false });
    }
    return Response.json({ data: [{ id: "deepseek-v4-pro" }, { id: "deepseek-flash" }] });
  },
});
afterAll(() => lists.stop(true));

describe("whose a model is, and its own name", () => {
  test("its provider's name, and the name the provider gives it (or its id); and one named by hand", async () => {
    const models = new Models({
      ...loadConfig({}),
      providers: [],
      mockModel: false,
      extraModels: ["deepseek/deepseek-chat", "elsewhere/thing"],
    });
    models.add(
      createProviderEntry({
        id: "anthropic",
        type: "anthropic",
        label: "Anthropic",
        apiKey: "k",
        baseUrl: `http://127.0.0.1:${lists.port}`,
      }),
    );
    models.add(
      createProviderEntry({
        id: "deepseek",
        type: "openai-chat",
        label: "DeepSeek",
        apiKey: "k",
        baseUrl: `http://127.0.0.1:${lists.port}/v1`,
      }),
    );
    await models.refresh();
    expect(models.list()).toEqual([
      { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", provider: "Anthropic", name: "Claude Opus 5.5" },
      // An OpenAI-style list names no models: their ids are their names.
      { id: "deepseek/deepseek-flash", label: "DeepSeek deepseek-flash", provider: "DeepSeek", name: "deepseek-flash" },
      { id: "deepseek/deepseek-v4-pro", label: "DeepSeek deepseek-v4-pro", provider: "DeepSeek", name: "deepseek-v4-pro" },
      // Named by an admin: its provider where the server has it, else what its id says.
      { id: "deepseek/deepseek-chat", label: "deepseek/deepseek-chat", provider: "DeepSeek", name: "deepseek-chat" },
      { id: "elsewhere/thing", label: "elsewhere/thing", provider: "elsewhere", name: "thing" },
    ]);
    models.close();
  });
});

describe.skipIf(!chrome)("the model in a chat's top row", () => {
  let app: App;
  let browser: Browser;
  let cookie = "";
  let bot: BotDTO;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(app.url + path, {
      method,
      headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };

  beforeAll(async () => {
    // A server with one provider, whose models an admin wrote down (nothing is asked of it).
    app = await startApp(
      {
        ...loadConfig({}),
        port: 0,
        host: "127.0.0.1",
        dbPath: ":memory:",
        mockModel: false,
        providers: [
          {
            id: "deepseek",
            type: "openai-chat",
            label: "DeepSeek",
            baseUrl: "http://127.0.0.1:9/v1",
            models: ["deepseek-flash", "deepseek-v4-pro"],
          },
        ],
        defaultModel: "deepseek/deepseek-flash",
      },
      { routes: await webRoutes() },
    );
    const signup = await fetch(`${app.url}/api/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner", password: "password123" }),
    });
    cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0] as string;
    bot = await call("POST", "/api/bots", { name: "Writer" });
    browser = await chromium.launch({ executablePath: chrome?.executable, headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await app?.stop();
  }, 15_000);

  const open = async (): Promise<Page> => {
    const ctx = await browser.newContext({ viewport: { width: 1040, height: 760 } });
    await ctx.addCookies([{ name: cookie.split("=")[0] as string, value: cookie.split("=")[1] as string, url: app.url }]);
    const page = await ctx.newPage();
    await page.goto(`${app.url}/#/bots/${bot.id}`);
    await page.locator(".nameplate").waitFor();
    return page;
  };
  const menu = (page: Page) =>
    page
      .locator(".model-menu")
      .evaluate((m) =>
        [...m.children].map((el) =>
          el.classList.contains("model-heading")
            ? `## ${el.textContent}`
            : `${el.querySelector(".menu-label")?.childNodes[0]?.textContent ?? ""}${el.getAttribute("aria-checked") === "true" ? " (chosen)" : ""}`,
        ),
      );

  test("one provider: its name in the top row, its models by their own names in the menu, and no heading", async () => {
    const page = await open();
    const pill = page.locator(".chat-head .pill-label");
    expect(await pill.textContent()).toBe("DeepSeek");
    await pill.click();
    await page.locator(".model-menu").waitFor();
    expect(await menu(page)).toEqual(["deepseek-flash (chosen)", "deepseek-v4-pro"]);
    // The few words under a model stay.
    expect(await page.locator(".model-item small").allTextContents()).toEqual(["No images"]);
    // Choosing another: still the provider's name in the top row.
    await page.locator(".model-item", { hasText: "deepseek-v4-pro" }).click();
    await page.waitForFunction(() => document.querySelector(".model-menu") === null);
    await page.waitForFunction(async () => document.querySelector(".chat-head .pill-label")?.textContent === "DeepSeek");
    expect(await pill.textContent()).toBe("DeepSeek");
    await page.context().close();
  }, 60_000);

  test("more than one provider: each one's models under its name, in the server's order; the top row names the bot's", async () => {
    await call("POST", "/api/server/providers", {
      id: "anthropic",
      label: "Anthropic",
      type: "anthropic",
      apiKey: "sk-ant-test",
      models: ["claude-opus-5-5"],
    });
    const page = await open();
    const pill = page.locator(".chat-head .pill-label");
    expect(await pill.textContent()).toBe("DeepSeek");
    await pill.click();
    await page.locator(".model-menu").waitFor();
    expect(await menu(page)).toEqual(["## DeepSeek", "deepseek-flash", "deepseek-v4-pro (chosen)", "## Anthropic", "claude-opus-5-5"]);
    // An Anthropic model chosen: the top row says so.
    await page.locator(".model-item", { hasText: "claude-opus-5-5" }).click();
    // (The bot changes when the server has it: its word comes back on the live connection.)
    await page
      .locator(".chat-head .pill-label", { hasText: "Anthropic" })
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    const toasts = await page.locator(".toast").allTextContents();
    expect({ pill: await pill.textContent(), toasts }).toEqual({ pill: "Anthropic", toasts: [] });
    await page.context().close();
  }, 60_000);

  test("a model the server no longer offers: the top row says that model's own name", async () => {
    await call("DELETE", "/api/server/providers/anthropic");
    const page = await open();
    expect(await page.locator(".chat-head .pill-label").textContent()).toBe("claude-opus-5-5");
    await page.context().close();
  }, 60_000);
});
