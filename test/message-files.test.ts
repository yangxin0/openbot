// Text files do not travel inside messages: a message says that a file is there (its name and
// size), and an app gets the file when its owner opens it (the canvas's "A file in a message"
// board). Measured on 5 Dec 2026 with files still pasted into the words: a 90 KB file added
// 92 KB to every page of its chat, a 4 KB file made its bubble 1,250 px tall, and a file over
// 100 KB never went through (the composer took 200 KB, the server refused the message).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { createProviderEntry, Models } from "../src/server/agent/models.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { botFileOf } from "../src/server/db.ts";
import { webRoutes } from "../src/server/web.ts";
import type { ServerEvent } from "../src/shared/api.ts";
import {
  fileBlocks,
  fileMarks,
  filePart,
  fileText,
  inputParts,
  linkedFiles,
  linkFiles,
  markFiles,
  nameParts,
  sizeLabel,
} from "../src/shared/message-files.ts";
import { imageBlocks } from "../src/shared/message-pictures.ts";
import { botMessage, storeChat, toolCall, toolResult, userMessage } from "./fixtures/messages.ts";
import { noisePng } from "./png.ts";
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

const WORDS =
  "the launch plan needs review before friday and numbers from ops must match what finance reported last quarter while marketing drafts copy for every region".split(
    " ",
  );

/** Text that compresses about as a real document does: lines of words, never the same twice. */
function prose(bytes: number, seed = 7): string {
  let s = seed;
  const next = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s;
  };
  const lines: string[] = [];
  for (let n = 0; n < bytes; ) {
    const line = `${Array.from({ length: 6 + (next() % 9) }, () => WORDS[next() % WORDS.length]).join(" ")} (${next() % 100_000}).`;
    lines.push(line);
    n += line.length + 1;
  }
  return lines.join("\n").slice(0, bytes);
}

/** A message with files, sent as the composer sends it; resolves when the bot has answered. */
async function send(botId: string, text: string, files: { name: string; text: string }[]) {
  const res = await ask("POST", `/api/bots/${botId}/inbox`, { text, files });
  expect(res.status).toBe(202);
  await app.runner.idle(botId);
}

describe("a message's files", () => {
  test("an app is told where a file is, its name and its size; the stored message keeps the file", () => {
    // As the runner stores it: pi keeps one text, and the meta says how long each part was and which are files.
    const parts = [
      { type: "text" as const, text: "Can you tighten these?" },
      filePart({ name: "notes.md", text: "# Notes\n" }),
      filePart({ name: "café.txt", text: "é" }),
    ];
    const stored = [{ type: "text", text: parts.map((p) => p.text).join("\n") }];
    const meta = {
      texts: parts.map((p) => p.text.length),
      files: fileMarks(
        [
          { name: "notes.md", text: "# Notes\n" },
          { name: "café.txt", text: "é" },
        ],
        1,
      ),
    };
    const content = markFiles(inputParts(stored, meta), meta);
    expect(fileBlocks(stored, meta).map((b) => b.file.name)).toEqual(["notes.md", "café.txt"]);
    const linked = linkFiles(content, (n) => `/f/${n}`) as any[];
    expect(linked[0]).toEqual({ type: "text", text: "Can you tighten these?" });
    expect(linked[1]).toEqual({
      type: "document",
      title: "notes.md",
      source: { type: "url", url: "/f/0", media_type: "text/plain", bytes: 8 },
    });
    // Bytes, not characters.
    expect(linked[2].source).toEqual({ type: "url", url: "/f/1", media_type: "text/plain", bytes: 2 });
    expect(linkedFiles(linked)).toEqual([
      { type: "url", url: "/f/0", media_type: "text/plain", bytes: 8, name: "notes.md" },
      { type: "url", url: "/f/1", media_type: "text/plain", bytes: 2, name: "café.txt" },
    ]);
    expect(fileText(fileBlocks(stored, meta)[0])).toBe("# Notes\n");
    // A meta that does not fit the text (not the runner's) leaves the text as it is.
    expect(inputParts(stored, { texts: [3] })).toEqual(stored);
  });

  test("a file cannot leave its fence: the fence is longer than any run of backticks inside", () => {
    const text = "Before\n```\nnot the end\n```\nand a longer one ````` here";
    const part = filePart({ name: "tricky.md", text });
    // Six backticks: one more than the longest run inside.
    expect(part.text).toStartWith('File "tricky.md":\n``````\n');
    expect(part.text).toEndWith("\n``````");
    expect(fileText(part)).toBe(text);
    // A plain file keeps the usual three.
    expect(filePart({ name: "a.txt", text: "hi" }).text).toBe('File "a.txt":\n```\nhi\n```');
  });

  test("a card's size and its name in two parts", () => {
    expect(sizeLabel(0)).toBe("1 KB");
    expect(sizeLabel(4200)).toBe("4 KB");
    expect(sizeLabel(180_400)).toBe("180 KB");
    expect(sizeLabel(1_240_000)).toBe("1.2 MB");
    expect(nameParts("notes.md")).toEqual(["notes.md", ""]);
    expect(nameParts("spring-launch-plan-and-notes-for-the-whole-team-final.md")).toEqual([
      "spring-launch-plan-and-notes-for-the-whole-team-",
      "final.md",
    ]);
  });
});

describe("the model still reads the whole file", () => {
  // The file is a text part (pi has no file block): its name and its whole text, marked for the apps only.
  const history = [
    {
      role: "user" as const,
      content: [{ type: "text" as const, text: "Tighten these." }, filePart({ name: "notes.md", text: "# Notes\nOne." })],
      timestamp: 0,
    },
  ];
  const types = [
    ["anthropic", "/v1/messages"],
    ["openai-chat", "/v1/chat/completions"],
    ["openai-responses", "/v1/responses"],
  ] as const;

  for (const [type, path] of types)
    test(`${type}: its name and its text, and nothing of the mark`, async () => {
      let body = "";
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
          if (new URL(req.url).pathname === path) body = await req.text();
          return new Response("no", { status: 500 });
        },
      });
      const models = new Models({ ...loadConfig({}), providers: [], mockModel: false, extraModels: [] });
      try {
        const base = `http://127.0.0.1:${server.port}${type === "anthropic" ? "" : "/v1"}`;
        models.add(createProviderEntry({ id: "p", type, label: "P", apiKey: "k", baseUrl: base, models: ["m"] }));
        await models.refresh();
        const target = models.resolve("p/m");
        await models.pi.completeSimple(target.model, { messages: history }, { maxRetries: 0 });
        expect(body).toContain("Tighten these.");
        expect(body).toContain(JSON.stringify('File "notes.md":\n```\n# Notes\nOne.\n```').slice(1, -1));
        expect(JSON.parse(body).file).toBeUndefined();
        expect(body).not.toContain('"file":');
      } finally {
        models.close();
        server.stop(true);
      }
    });
});

describe("files of messages", () => {
  test("a page of messages says that a file is there, and carries none of it", async () => {
    const bot = await newBot("Page");
    const text = prose(150_000);
    await send(bot, "Can you tighten these?", [{ name: "launch-notes.md", text }]);

    // Stored whole, for the model: one text with the words, as pi keeps it; the meta marks the file in it.
    const stored = app.store.messages(bot, { limit: 50 }).find((m) => m.role === "user")!;
    expect(fileText(fileBlocks(JSON.parse(stored.content_json), JSON.parse(stored.meta_json!))[0])).toBe(text);

    const res = await ask("GET", `/api/bots/${bot}/messages?limit=50`);
    const page = await res.text();
    expect(page.length).toBeLessThan(2000);
    const { messages } = JSON.parse(page);
    const mine = messages.find((m: any) => m.role === "user");
    expect(mine.content.filter((b: any) => b.type === "text").map((b: any) => b.text)).toContain("Can you tighten these?");
    const file = mine.content.find((b: any) => b.type === "document");
    expect(file).toEqual({
      type: "document",
      title: "launch-notes.md",
      source: { type: "url", url: `/api/bots/${bot}/messages/${mine.id}/files/0`, media_type: "text/plain", bytes: 150_000 },
    });

    // The file itself, as it was sent.
    const got = await ask("GET", file.source.url);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(got.headers.get("cache-control")).toBe("private, no-store");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await got.text()).toBe(text);
  });

  test("a file goes alone, without words, and the sidebar's last message shows none of it", async () => {
    const bot = await newBot("Alone");
    await send(bot, "", [{ name: "secret-plan.txt", text: "The password is swordfish." }]);
    const { messages } = await call("GET", `/api/bots/${bot}/messages?limit=50`);
    const mine = messages.find((m: any) => m.role === "user");
    expect(linkedFiles(mine.content).map((f) => f.name)).toEqual(["secret-plan.txt"]);
    const bots = await call("GET", "/api/bots");
    expect(JSON.stringify(bots.find((b: any) => b.id === bot))).not.toContain("swordfish");
  });

  test("a file is its owner's only, and of its own message", async () => {
    const bot = await newBot("Mine");
    const other = await newBot("Other");
    await send(bot, "one", [{ name: "a.txt", text: "A" }]);
    await send(other, "nothing here", []);
    const { messages } = await call("GET", `/api/bots/${bot}/messages?limit=50`);
    const { messages: others } = await call("GET", `/api/bots/${other}/messages?limit=50`);
    const withFile = messages.find((m: any) => m.role === "user").id;
    const without = messages.find((m: any) => m.role === "assistant").id;
    const at = (b: string, m: number | string, n: number | string) => ask("GET", `/api/bots/${b}/messages/${m}/files/${n}`);

    expect((await at(bot, withFile, 0)).status).toBe(200);
    expect((await at(bot, withFile, 1)).status).toBe(404);
    expect((await at(bot, withFile, "x")).status).toBe(404);
    expect((await at(bot, without, 0)).status).toBe(404);
    expect((await at(bot, others[0].id, 0)).status).toBe(404);
    expect((await at(other, withFile, 0)).status).toBe(404);
    expect((await at(bot, 999_999, 0)).status).toBe(404);

    app.store.createUser("stranger", "x", false);
    const theirs = `openbot_session=${app.store.createSession(app.store.userByName("stranger")!.id, 60_000)}`;
    expect((await ask("GET", `/api/bots/${bot}/messages/${withFile}/files/0`, undefined, theirs)).status).toBe(404);
    expect((await fetch(`${app.url}/api/bots/${bot}/messages/${withFile}/files/0`)).status).toBe(401);
  });

  test("a file may be as big as the composer says (200 KB), and no bigger", async () => {
    const bot = await newBot("Big");
    // With the file pasted into the words, the server refused anything over 100,000 characters.
    const whole = await ask("POST", `/api/bots/${bot}/inbox`, {
      text: "read this",
      files: [{ name: "big.txt", text: "x".repeat(200_000) }],
    });
    expect(whole.status).toBe(202);
    await app.runner.idle(bot);

    const over = await ask("POST", `/api/bots/${bot}/inbox`, {
      text: "and this",
      files: [{ name: "bigger.txt", text: "x".repeat(200_001) }],
    });
    expect(over.status).toBe(400);
    expect((await over.json()).error).toBe("bigger.txt is too big to add (200 KB at most).");
    // Bytes count, not characters.
    const wide = await ask("POST", `/api/bots/${bot}/inbox`, { text: "", files: [{ name: "wide.txt", text: "é".repeat(100_001) }] });
    expect(wide.status).toBe(400);
    // Nothing at all is still nothing.
    expect((await ask("POST", `/api/bots/${bot}/inbox`, { text: "", files: [] })).status).toBe(400);
  });

  test("a live message carries no file either, and a waiting one says how many files it has", async () => {
    const bot = await newBot("Live");
    const heard: ServerEvent[] = [];
    const stop = app.events.listen((to, e) => {
      if (to === userId) heard.push(e);
    });
    try {
      await send(bot, "", [{ name: "notes.md", text: prose(150_000) }]);
    } finally {
      stop();
    }
    const messages = heard.filter((e) => e.type === "message");
    expect(messages.length).toBeGreaterThanOrEqual(2);
    for (const e of heard) expect(JSON.stringify(e).length).toBeLessThan(2000);
    const files = messages.flatMap((e) => (e.type === "message" ? linkedFiles(e.message.content) : []));
    expect(files.map((f) => [f.name, f.bytes])).toEqual([["notes.md", 150_000]]);
    // While it waited for the bot, the app was told of one file and of no text.
    const waiting = heard.flatMap((e) => (e.type === "inbox" ? e.inbox : []));
    expect(waiting.some((i) => i.files === 1 && i.text === "")).toBe(true);
  });
});

// ---------- in the app ----------

async function openApp(browser: Browser, hash: string) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 }, acceptDownloads: true });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value, url: link.url }]);
  const page = await ctx.newPage();
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/files/")) asked.push(new URL(r.url()).pathname);
  });
  link.set(FAST);
  await page.goto(`${link.url}/${hash}`);
  return { ctx, page, asked };
}

const go = (page: Page, botId: string) =>
  page.evaluate((id) => {
    location.hash = `#/bots/${id}`;
  }, botId);

const NOTES = "# Launch notes\n\n## Week 1\n- Draft the announcement\n- Check the numbers with Ops\n";

describe.skipIf(!chrome)("a file in a chat", () => {
  test("a chat with a big file opens in seconds on the developer's link, and fetches none of it", async () => {
    const empty = await newBot("Empty");
    const bot = await newBot("Heavy");
    await send(bot, "Read this, please.", [{ name: "report.md", text: prose(150_000) }]);

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, asked } = await openApp(browser, `#/bots/${empty}`);
      await page.locator(".composer").waitFor();
      link.set(RELAYED);
      link.reset();
      await go(page, bot);
      await page.locator(".transcript").getByText("Read this, please.", { exact: true }).waitFor({ timeout: 10_000 });
      await page.locator(".user-files .file-card").waitFor();
      // Pasted into the words, 150 KB of text were about 33 KB on the wire: four seconds here, for every page.
      expect(link.bytes.down).toBeLessThan(8000);
      expect(asked).toEqual([]);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 60_000);

  test("added, it is a card with its name and size; sent, the same card under your words and nothing of its text", async () => {
    const bot = await newBot("Card");
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, asked } = await openApp(browser, `#/bots/${bot}`);
      await page.locator(".composer").waitFor();
      const long = "spring-launch-plan-and-notes-for-the-whole-team-final.md";
      await page.locator('.composer input[type="file"]').setInputFiles([
        { name: "launch-notes.md", mimeType: "text/markdown", buffer: Buffer.from(NOTES.repeat(50)) },
        { name: long, mimeType: "text/markdown", buffer: Buffer.from(prose(180_000)) },
      ]);
      const added = page.locator(".attachment.file");
      await added.nth(1).waitFor();
      expect(await added.nth(0).locator(".file-name").textContent()).toBe("launch-notes.md");
      expect(await added.nth(0).locator(".file-size").textContent()).toBe("4 KB");
      expect(await added.nth(1).locator(".file-size").textContent()).toBe("180 KB");

      await page.locator(".composer textarea").fill("Can you tighten these?");
      await page.keyboard.press("Enter");
      // Looked at once it is a message in the chat, where its card can be opened (a button). On its way, and while it
      // waits for the bot, the same card is drawn by another part of the page, as another element, which leaves the page
      // the moment the message is stored: a place taken across that moment is no place.
      const cards = page.locator(".user-files button.file-card");
      await cards.nth(1).waitFor();
      expect(await page.locator(".bubble.me").allTextContents()).toEqual(["Can you tighten these?"]);
      expect(await cards.nth(0).locator(".file-name").textContent()).toBe("launch-notes.md");
      expect(await cards.nth(0).locator(".file-size").textContent()).toBe("4 KB");
      // Nothing of the files is in the chat, or in the sidebar.
      expect(await page.locator(".transcript").textContent()).not.toContain("Draft the announcement");
      expect(await page.locator(".sidebar").textContent()).not.toContain("Draft the announcement");
      // On your side, under your words.
      const bubble = (await page.locator(".bubble.me").boundingBox())!;
      const card = (await cards.nth(0).boundingBox())!;
      expect(card.y).toBeGreaterThanOrEqual(bubble.y + bubble.height);
      expect(Math.round(card.x + card.width)).toBeLessThanOrEqual(Math.round(bubble.x + bubble.width) + 1);
      expect(Math.round(card.height)).toBe(56);

      // A long name gives way in the middle: its end stays, whole.
      const name = cards.nth(1).locator(".file-name");
      expect(await name.textContent()).toBe(long);
      expect(await name.locator(".file-name-end").textContent()).toBe("final.md");
      const [start, end] = await Promise.all([
        name.locator(".file-name-start").evaluate((e) => ({ cut: e.scrollWidth > e.clientWidth, right: e.getBoundingClientRect().right })),
        name.locator(".file-name-end").evaluate((e) => ({ cut: e.scrollWidth > e.clientWidth, left: e.getBoundingClientRect().left })),
      ]);
      expect(start.cut).toBe(true);
      expect(end.cut).toBe(false);
      expect(end.left).toBeGreaterThanOrEqual(start.right - 0.5);
      expect((await cards.nth(1).boundingBox())!.width).toBeLessThanOrEqual(320);
      expect(asked).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("a picture goes as a JPEG, as the phone app sends it: well under the same screenshot as a PNG", async () => {
    // Measured on 15 Dec 2026: two screenshots went as PNGs, on a link of 14 KB a second; the phone sends JPEGs.
    // In Chrome 158 a JPEG of a screenshot is 45 to 60 % of its PNG.
    const bot = await newBot("Screenshots");
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      // A screenshot as a Mac takes it: an email of words and numbers, twice as many pixels as points.
      const shooter = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      const rows = Array.from(
        { length: 16 },
        (_, i) => `<tr><td>2026/12/${i + 1} 23:59:${10 + i}</td><td>SGD ${(514.83 + i / 7).toFixed(2)}</td></tr>`,
      );
      await shooter.setContent(
        `<body style="font:14px sans-serif;padding:30px"><h2>Your new plan</h2><p>${prose(600)}</p><table>${rows.join("")}</table></body>`,
      );
      const png = await shooter.screenshot();
      const { page } = await openApp(browser, `#/bots/${bot}`);
      await page.locator(".composer").waitFor();
      // The same picture as a PNG at the size the composer makes.
      const asPng = await page.evaluate(async (b64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const scale = 1568 / Math.max(bitmap.width, bitmap.height);
        const c = document.createElement("canvas");
        c.width = Math.round(bitmap.width * scale);
        c.height = Math.round(bitmap.height * scale);
        c.getContext("2d")!.drawImage(bitmap, 0, 0, c.width, c.height);
        const url = c.toDataURL("image/png");
        return url.length - url.indexOf(",") - 1;
      }, png.toString("base64"));
      await page.locator('.composer input[type="file"]').setInputFiles({ name: "Screenshot.png", mimeType: "image/png", buffer: png });
      await page.locator(".attachment").waitFor();
      await page.locator(".composer textarea").fill("Work out the rate again");
      await page.keyboard.press("Enter");
      let sent: { mimeType: string; data: string } | undefined;
      for (let i = 0; i < 100 && !sent; i++) {
        const mine = app.store.messages(bot, { limit: 50 }).find((m) => m.role === "user");
        sent = mine && imageBlocks(JSON.parse(mine.content_json))[0];
        if (!sent) await Bun.sleep(100);
      }
      expect(sent?.mimeType).toBe("image/jpeg");
      expect(sent!.data.length).toBeLessThan(asPng * 0.7);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("without words it is the card alone", async () => {
    const bot = await newBot("Alone here");
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page } = await openApp(browser, `#/bots/${bot}`);
      await page.locator(".composer").waitFor();
      await page
        .locator('.composer input[type="file"]')
        .setInputFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from(NOTES) });
      await page.locator(".attachment.file").waitFor();
      await page.getByRole("button", { name: "Send" }).click();
      await page.locator(".user-files .file-card").waitFor();
      expect(await page.locator(".bubble.me").count()).toBe(0);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("a click opens it over the chat as plain text; it is saved under its name, and kept on this device", async () => {
    const bot = await newBot("Open");
    const text = NOTES.repeat(40);
    await send(bot, "Here.", [{ name: "launch-notes.md", text }]);
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, asked } = await openApp(browser, `#/bots/${bot}`);
      const card = page.locator(".user-files .file-card");
      await card.waitFor();
      await page.waitForTimeout(300);
      expect(asked).toEqual([]);

      await card.click();
      const view = page.locator(".file-dialog");
      await view.locator(".file-sheet").waitFor();
      expect(await view.locator(".file-sheet").textContent()).toBe(text);
      expect(await view.locator(".picture-caption").textContent()).toMatch(/^launch-notes\.mdYou sent this, /);
      expect(asked).toEqual([
        `/api/bots/${bot}/messages/${(await call("GET", `/api/bots/${bot}/messages?limit=50`)).messages.find((m: any) => m.role === "user").id}/files/0`,
      ]);
      // Exactly as it is: a heading stays a line that starts with "#".
      expect(await view.locator(".file-sheet h1, .file-sheet h2, .file-sheet li").count()).toBe(0);

      const [download] = await Promise.all([page.waitForEvent("download"), view.getByRole("button", { name: "Save" }).click()]);
      expect(download.suggestedFilename()).toBe("launch-notes.md");
      expect(await Bun.file(await download.path()).text()).toBe(text);

      // Three ways out: Esc, the X, a click beside the sheet.
      await page.keyboard.press("Escape");
      await view.waitFor({ state: "detached" });
      await card.click();
      await view.getByRole("button", { name: "Close" }).click();
      await view.waitFor({ state: "detached" });
      await card.click();
      await view.locator(".file-sheet").waitFor();
      await view.locator(".file-area").click({ position: { x: 8, y: 200 } });
      await view.waitFor({ state: "detached" });
      // Opened three times, fetched once; and after a reload it comes from this device.
      expect(asked.length).toBe(1);
      await page.waitForTimeout(600);
      await page.reload();
      await card.click();
      await view.locator(".file-sheet").waitFor();
      expect(await view.locator(".file-sheet").textContent()).toBe(text);
      expect(asked.length).toBe(1);
    } finally {
      await browser.close();
    }
  }, 60_000);

  test("on a slow link: nothing for a second, then a word and a line; it says so when it could not load", async () => {
    const SLOW = { bytesPerSecond: 8000, delayMs: 100 };
    const bot = await newBot("Slow");
    // Noise does not compress: about 33 KB on the wire, four seconds of this link.
    let x = 123_456_789;
    const text = Array.from({ length: 40_000 }, () => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return String.fromCharCode(33 + ((x >>> 0) % 90));
    }).join("");
    expect(Bun.gzipSync(text).length).toBeGreaterThan(28_000);
    await send(bot, "Here.", [{ name: "data.txt", text }]);
    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page, asked } = await openApp(browser, `#/bots/${bot}`);
      const card = page.locator(".user-files .file-card");
      await card.waitFor();
      link.set(SLOW);
      await card.click();
      const view = page.locator(".file-dialog");
      const wait = view.locator(".file-wait");
      await wait.waitFor();
      // Quiet for the first second.
      expect(await wait.textContent()).toBe("");
      await view.getByText("Loading file…").waitFor({ timeout: 4000 });
      const line = wait.locator(".picture-wait-line");
      const width = async () => (await line.boundingBox())?.width ?? 0;
      const early = await width();
      await page.waitForTimeout(1200);
      expect(await width()).toBeGreaterThan(early);

      link.cut();
      await view.getByText("Couldn't load the file.").waitFor({ timeout: 5000 });
      link.set(FAST);
      await view.getByRole("button", { name: "Try again" }).click();
      await view.locator(".file-sheet").waitFor();
      expect(await view.locator(".file-sheet").textContent()).toBe(text);
      expect(asked.length).toBe(2);
    } finally {
      link.set(FAST);
      await browser.close();
    }
  }, 90_000);
});

describe.skipIf(!chrome)("a file a bot sent", () => {
  test("under its words: the picture 300 wide, which opens large; text opens as text; anything else is saved", async () => {
    const bot = await newBot("Sender");
    const png = noisePng(600, 400);
    const kept = (name: string, media_type: string, bytes: Uint8Array, size?: { width: number; height: number }) =>
      app.store.addBotFile(
        {
          bot_id: bot,
          computer_id: "c",
          call_id: "call_s1",
          name,
          media_type,
          size: bytes.length,
          width: size?.width ?? null,
          height: size?.height ?? null,
        },
        bytes,
      );
    const files = [
      kept("rates.png", "image/png", png, { width: 600, height: 400 }),
      kept("rates.csv", "text/csv", new TextEncoder().encode("currency,rate\nSGD,518.71\n")),
      kept("report.pdf", "application/pdf", new TextEncoder().encode("%PDF-1.4 x")),
    ];
    app.store.claimBotFiles(
      bot,
      files.map((f) => f.id),
      "main",
    );
    const sent = {
      ...toolResult("s1", "send_files", [{ type: "text", text: "Sent your user 3 files." }]),
      details: { input: { paths: ["rates.png", "rates.csv", "report.pdf"] }, files: files.map(botFileOf) },
    };
    storeChat(app.store, bot, [
      userMessage("Send me the rates."),
      toolCall("s1", "send_files", { paths: ["rates.png", "rates.csv", "report.pdf"] }),
      sent as never,
      botMessage("Here they are."),
    ]);

    const browser = await chromium.launch({ executablePath: chrome!.executable, headless: true });
    try {
      const { page } = await openApp(browser, `#/bots/${bot}`);
      const picture = page.locator(".bot-pictures .chat-picture.bot");
      await picture.waitFor({ timeout: 10_000 });
      // Under the bot's words, the pictures first, then the files.
      const [words, pictures, cards] = await Promise.all(
        [page.locator(".bubble.bot", { hasText: "Here they are." }), page.locator(".bot-pictures"), page.locator(".bot-files")].map((l) =>
          l.boundingBox(),
        ),
      );
      expect(words!.y + words!.height).toBeLessThanOrEqual(pictures!.y);
      expect(pictures!.y + pictures!.height).toBeLessThanOrEqual(cards!.y);
      expect(Math.round((await picture.boundingBox())!.width)).toBe(300);
      expect(await page.locator(".steps-group").textContent()).toContain("1 step");

      // The picture opens large, saying who sent it.
      await picture.locator("button").click();
      await page.getByText("Sender sent this", { exact: false }).waitFor();
      await page.keyboard.press("Escape");
      // Text opens as text.
      await page.locator(".bot-files button.file-card", { hasText: "rates.csv" }).click();
      await page.getByText("SGD,518.71").waitFor();
      await page.keyboard.press("Escape");
      // Anything else is saved, with its name.
      const saved = page.waitForEvent("download");
      await page.locator(".bot-files a.file-card", { hasText: "report.pdf" }).click();
      expect((await saved).suggestedFilename()).toBe("report.pdf");
    } finally {
      await browser.close();
    }
  }, 60_000);
});
