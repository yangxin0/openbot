// Pictures do not travel inside messages: a message says where its pictures are, and an app
// gets one when its owner looks at it (the canvas's "A picture that is still loading" board).
// Measured on 4 Dec 2026: 95% and more of a chat's newest page was screenshots, about 3 MB,
// six minutes on the developer's link; one screenshot held the live socket for minutes.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { webRoutes } from "../src/server/web.ts";
import type { ServerEvent } from "../src/shared/api.ts";
import { imageBlocks, linkPictures, pictureLinks, pictureSize } from "../src/shared/message-pictures.ts";
import { base64, noisePng } from "./png.ts";
import { FAST, RELAYED, type SlowLink, slowLink } from "./slow-link.ts";

const chrome = detectBrowser(null, realEnv());
let app: App;
let link: SlowLink;
let cookie = "";
let userId = "";

beforeAll(async () => {
  app = await startApp(
    { ...loadConfig({}), port: 0, host: "127.0.0.1", dbPath: ":memory:", mockModel: true, defaultModel: "mock/scripted" },
    { routes: await webRoutes() },
  );
  link = await slowLink(app.url);
  const signup = await fetch(`${app.url}/api/users`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "password123" }),
  });
  cookie = (signup.headers.get("set-cookie") ?? "").split(";")[0];
  userId = app.store.userByName("owner")!.id;
});

afterAll(async () => {
  link.stop();
  await app.stop();
});

const ask = (method: string, path: string, body?: unknown, as = cookie) =>
  fetch(app.url + path, {
    method,
    headers: { cookie: as, "content-type": "application/json", origin: app.url },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const call = (method: string, path: string, body?: unknown) => ask(method, path, body).then((r) => (r.status === 204 ? null : r.json()));

const newBot = async (name: string) => (await call("POST", "/api/bots", { name })).id as string;

/** A step with a screenshot, stored and told as the bot's loop does. */
function screenshotStep(botId: string, id: string, png: Uint8Array) {
  const tell = (row: ReturnType<App["store"]["addMessage"]>) => app.runner.tell(row);
  tell(app.store.addMessage(botId, "assistant", [{ type: "tool_use", id, name: "screenshot", toolset_name: "browser", input: {} }]));
  tell(
    app.store.addMessage(botId, "user", [
      {
        type: "tool_result",
        tool_use_id: id,
        toolset_name: "browser",
        content: [
          { type: "text", text: "Screenshot of tab 1" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: base64(png) } },
        ],
      },
    ]),
  );
}
const reply = (botId: string, text: string) => app.runner.tell(app.store.addMessage(botId, "assistant", [{ type: "text", text }]));

describe("what a picture's first bytes say", () => {
  test("its size in pixels: PNG, JPEG, GIF, WebP", () => {
    expect(pictureSize(noisePng(240, 140))).toEqual({ width: 240, height: 140 });
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xc8, 0x00, 0, 0, 0]);
    expect(pictureSize(gif)).toEqual({ width: 320, height: 200 });
    // A JPEG: start, an APP0 part of 16 bytes, then the frame header with 200 rows of 320.
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, 0xc0, 0, 17, 8, 0, 200, 0x01, 0x40, 3]);
    expect(pictureSize(jpeg)).toEqual({ width: 320, height: 200 });
    const riff = (kind: string, rest: number[]) =>
      new Uint8Array([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode(`WEBP${kind}`), 0, 0, 0, 0, ...rest]);
    expect(pictureSize(riff("VP8X", [0, 0, 0, 0, 0x3f, 0x01, 0x00, 0xc7, 0x00, 0x00]))).toEqual({ width: 320, height: 200 });
    expect(pictureSize(riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x40, 0x01, 0xc8, 0x00]))).toEqual({ width: 320, height: 200 });
    expect(pictureSize(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  test("a message's pictures are counted through it, also inside results", () => {
    const img = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
    const content = [
      { type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "one" }, img("AAAA")] },
      { type: "text", text: "two" },
      img("BBBBBBBB"),
    ];
    expect(imageBlocks(content).map((b) => b.source.data)).toEqual(["AAAA", "BBBBBBBB"]);
    const linked = linkPictures(content, (n) => `/p/${n}`) as any[];
    expect(linked[0].content[1].source).toEqual({ type: "url", url: "/p/0", media_type: "image/png", bytes: 3 });
    expect(linked[2].source).toEqual({ type: "url", url: "/p/1", media_type: "image/png", bytes: 6 });
    // The stored message is not touched.
    expect((content[2] as any).source.data).toBe("BBBBBBBB");
  });
});

describe("pictures of messages", () => {
  test("a page of messages says where its pictures are, and carries none", async () => {
    const bot = await newBot("Page");
    const png = noisePng(240, 140);
    screenshotStep(bot, "shot1", png);
    reply(bot, "Done.");

    const res = await ask("GET", `/api/bots/${bot}/messages?limit=50`);
    const text = await res.text();
    expect(text.length).toBeLessThan(2000);
    const { messages } = JSON.parse(text);
    const result = messages.find((m: any) => m.content[0]?.type === "tool_result");
    const picture = result.content[0].content[1];
    expect(picture).toEqual({
      type: "image",
      source: {
        type: "url",
        url: `/api/bots/${bot}/messages/${result.id}/pictures/0`,
        media_type: "image/png",
        bytes: png.length,
        width: 240,
        height: 140,
      },
    });

    // The picture itself, as it was stored.
    const got = await ask("GET", picture.source.url);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("cache-control")).toBe("private, no-store");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(new Uint8Array(png));
  });

  test("a picture is its owner's only, and of its own message", async () => {
    const bot = await newBot("Mine");
    const other = await newBot("Other");
    screenshotStep(bot, "shot2", noisePng(20, 10));
    reply(other, "Nothing here.");
    const { messages } = await call("GET", `/api/bots/${bot}/messages?limit=50`);
    const { messages: others } = await call("GET", `/api/bots/${other}/messages?limit=50`);
    const withPicture = messages.find((m: any) => m.content[0]?.type === "tool_result").id;
    const without = messages.find((m: any) => m.content[0]?.type === "tool_use").id;
    const at = (b: string, m: number | string, n: number | string) => ask("GET", `/api/bots/${b}/messages/${m}/pictures/${n}`);

    expect((await at(bot, withPicture, 0)).status).toBe(200);
    expect((await at(bot, withPicture, 1)).status).toBe(404);
    expect((await at(bot, withPicture, "x")).status).toBe(404);
    expect((await at(bot, without, 0)).status).toBe(404);
    expect((await at(bot, others[0].id, 0)).status).toBe(404);
    // The message is this bot's, not the other's.
    expect((await at(other, withPicture, 0)).status).toBe(404);
    expect((await at(bot, 999_999, 0)).status).toBe(404);

    // Somebody else on this server.
    app.store.createUser("stranger", "x", false);
    const theirs = `openbot_session=${app.store.createSession(app.store.userByName("stranger")!.id, 60_000)}`;
    expect((await ask("GET", `/api/bots/${bot}/messages/${withPicture}/pictures/0`, undefined, theirs)).status).toBe(404);
    expect((await fetch(`${app.url}/api/bots/${bot}/messages/${withPicture}/pictures/0`)).status).toBe(401);
  });

  test("a live message carries no picture either: one you send, and a bot's screenshot", async () => {
    const bot = await newBot("Live");
    const png = noisePng(240, 140);
    const heard: ServerEvent[] = [];
    const stop = app.events.listen((to, e) => {
      if (to === userId) heard.push(e);
    });
    try {
      const sent = await ask("POST", `/api/bots/${bot}/inbox`, { text: "look", images: [{ mediaType: "image/png", data: base64(png) }] });
      expect(sent.status).toBe(202);
      await app.runner.idle(bot);
      screenshotStep(bot, "shot3", png);
    } finally {
      stop();
    }
    const messages = heard.filter((e) => e.type === "message");
    expect(messages.length).toBeGreaterThanOrEqual(4);
    for (const e of messages) expect(JSON.stringify(e).length).toBeLessThan(2000);
    const pictures = messages.flatMap((e) => (e.type === "message" ? pictureLinks(e.message.content) : []));
    expect(pictures.map((p) => p.bytes)).toEqual([png.length, png.length]);
    expect(pictures.every((p) => p.width === 240 && p.height === 140)).toBe(true);
  });
});

// ---------- in the app ----------

async function openApp(browser: Browser, hash: string) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: link.url }]);
  const page = await ctx.newPage();
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/pictures/")) asked.push(new URL(r.url()).pathname);
  });
  link.set(FAST);
  await page.goto(`${link.url}/${hash}`);
  return { ctx, page, asked };
}

const go = (page: Page, botId: string) =>
  page.evaluate((id) => {
    location.hash = `#/bots/${id}`;
  }, botId);

describe.skipIf(!chrome)("pictures in a chat, on the developer's link", () => {
  test("a chat full of screenshots opens in seconds, and fetches none while its steps are folded", async () => {
    const empty = await newBot("Empty");
    const bot = await newBot("Shots");
    for (let i = 0; i < 6; i++) screenshotStep(bot, `s${i}`, noisePng(240, 140));
    reply(bot, "Done: six screenshots.");

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, asked } = await openApp(browser, `#/bots/${empty}`);
      await page.locator(".composer").waitFor();
      link.set(RELAYED);
      link.reset();
      await go(page, bot);
      // 600 KB of screenshots would take 75 seconds on this link.
      await page.locator(".transcript").getByText("Done: six screenshots.").waitFor({ timeout: 10_000 });
      await page.locator(".steps-toggle").waitFor();
      expect(link.bytes.down).toBeLessThan(20_000);
      expect(asked).toEqual([]);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 60_000);
});

describe.skipIf(!chrome)("a picture that is still loading", () => {
  /** About 40 KB: five seconds of the developer's link. */
  const small = () => noisePng(160, 85);
  const SLOW = { bytesPerSecond: 8000, delayMs: 100 };

  /** A chat with one screenshot step, open in the app, its steps unfolded; the step is still closed. */
  async function chatWithScreenshot(browser: Browser, name: string, before?: (page: Page) => Promise<void>) {
    const empty = await newBot(`${name} empty`);
    const bot = await newBot(name);
    const png = small();
    screenshotStep(bot, `${name}-shot`, png);
    reply(bot, `${name}: done.`);
    const opened = await openApp(browser, `#/bots/${empty}`);
    const { page } = opened;
    await page.locator(".composer").waitFor();
    await before?.(page);
    await go(page, bot);
    await page.locator(".transcript").getByText(`${name}: done.`).waitFor();
    await page.locator(".steps-toggle").click();
    const openStep = () => page.locator(".step summary", { hasText: "screenshot" }).click();
    return { ...opened, bot, png, openStep, place: page.locator(".chat-picture.step") };
  }

  test("its place is there at once in its shape, then a word and a line, then the picture; kept on this device", async () => {
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, asked, bot, png, openStep, place } = await chatWithScreenshot(browser, "Shape");
      // Unfolded, but the step is closed: nothing is fetched.
      await page.waitForTimeout(300);
      expect(asked).toEqual([]);

      link.set(SLOW);
      await openStep();
      await place.waitFor();
      const first = await place.boundingBox();
      expect(Math.round(first!.width)).toBe(160);
      expect(Math.round(first!.height)).toBe(85);
      // Quiet for the first second.
      expect(await place.locator(".picture-wait").textContent()).toBe("");
      await place.getByText("Loading picture…").waitFor({ timeout: 4000 });
      const line = place.locator(".picture-wait-line");
      const width = async () => (await line.boundingBox())?.width ?? 0;
      const early = await width();
      await page.waitForTimeout(1200);
      expect(await width()).toBeGreaterThan(early);
      // Without the option, no numbers.
      expect(await place.locator(".picture-wait-size").count()).toBe(0);

      await place.locator("img.tool-image").waitFor({ timeout: 20_000 });
      expect(await place.boundingBox()).toEqual(first);
      expect(asked.length).toBe(1);
      expect(asked[0]).toMatch(new RegExp(`^/api/bots/${bot}/messages/\\d+/pictures/0$`));
      expect(await place.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(160);
      expect(png.length).toBeGreaterThan(35_000);

      // Looked at again after a reload, it comes from this device.
      link.set(FAST);
      await page.waitForTimeout(600);
      await page.reload();
      await page.locator(".steps-toggle").click();
      await openStep();
      await place.locator("img.tool-image").waitFor();
      expect(asked.length).toBe(1);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);

  test("it says so when it could not load, and Try again gets it", async () => {
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { asked, openStep, place } = await chatWithScreenshot(browser, "Cut");
      link.set(SLOW);
      await openStep();
      await place.getByText("Loading picture…").waitFor({ timeout: 4000 });
      link.cut();
      await place.getByText("Couldn't load the picture.").waitFor({ timeout: 5000 });
      link.set(FAST);
      await place.getByRole("button", { name: "Try again" }).click();
      await place.locator("img.tool-image").waitFor();
      expect(asked.length).toBe(2);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);

  test("with the option in Settings it says its size too", async () => {
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, openStep, place } = await chatWithScreenshot(browser, "Sizes", async (page) => {
        await page.evaluate(() => {
          location.hash = "#/settings/general";
        });
        const option = page.getByRole("switch", { name: "Show sizes while pictures load" });
        expect(await option.getAttribute("aria-checked")).toBe("false");
        await option.click();
        expect(await option.getAttribute("aria-checked")).toBe("true");
      });
      link.set(SLOW);
      await openStep();
      await place.getByText("Loading picture…").waitFor({ timeout: 4000 });
      expect(await place.locator(".picture-wait-size").textContent()).toMatch(/^\d+ of 4\d KB$/);
      // Kept on this device, like the theme.
      expect(await page.evaluate(() => localStorage.getItem("openbot.pictureSizes"))).toBe("1");
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);

  test("opened large while it comes, it shows the same line, then the picture", async () => {
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, asked, openStep, place } = await chatWithScreenshot(browser, "Large");
      link.set(SLOW);
      await openStep();
      await place.locator(".picture-button").click();
      const view = page.locator(".picture-dialog");
      await view.locator(".picture-coming").waitFor();
      await view.getByText("Loading picture…").waitFor({ timeout: 4000 });
      await view.locator("img").waitFor({ timeout: 20_000 });
      // The same picture: fetched once.
      expect(asked.length).toBe(1);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);

  test("a chat copy from before, with pictures inside its messages, keeps them: nothing is fetched again", async () => {
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, asked, bot, png, openStep, place } = await chatWithScreenshot(browser, "Before");
      await page.waitForTimeout(800); // the copy is written a moment after the messages arrive

      // The copy as a version before saved it: the picture inside the message, and no picture kept apart.
      const rewritten = await page.evaluate(
        async ({ id, data }) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const r = indexedDB.open("openbot-history");
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
          const done = <T>(req: IDBRequest<T>) =>
            new Promise<T>((resolve, reject) => {
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
          const records = () => db.transaction("messages", "readwrite").objectStore("messages");
          const keys = (await done(records().getAllKeys())).filter((k) => String(k).includes(`|bot|${id}|main|`));
          let n = 0;
          for (const key of keys) {
            const m = await done(records().get(key));
            for (const b of m.content)
              if (b.type === "tool_result")
                for (const c of b.content)
                  if (c.type === "image") {
                    c.source = { type: "base64", media_type: "image/png", data };
                    n++;
                  }
            await done(records().put(m, key));
          }
          await done(db.transaction("pictures", "readwrite").objectStore("pictures").clear());
          db.close();
          return n;
        },
        { id: bot, data: base64(png) },
      );
      expect(rewritten).toBe(1);

      await page.reload();
      await page.locator(".transcript").getByText("Before: done.").waitFor();
      await page.locator(".steps-toggle").click();
      await openStep();
      await place.locator("img.tool-image").waitFor();
      expect(asked).toEqual([]);

      // The copy is saved again as it is kept now: the message points to its picture.
      await page.waitForTimeout(800);
      const inside = await page.evaluate(async (id) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const r = indexedDB.open("openbot-history");
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        const done = <T>(req: IDBRequest<T>) =>
          new Promise<T>((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
        const records = db.transaction("messages").objectStore("messages");
        const keys = (await done(records.getAllKeys())).filter((k) => String(k).includes(`|bot|${id}|main|`));
        const saved = await Promise.all(keys.map((k) => done(records.get(k))));
        return saved.length === 0 || JSON.stringify(saved).includes('"base64"');
      }, bot);
      expect(inside).toBe(false);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);
});
