// Telegram against a fake Bot API server: long polling, linking, replies
// (HTML, split, plain-text fallback), groups, photos, approval buttons.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { telegramHtml } from "../src/server/channels/format.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ChannelDTO } from "../src/shared/api.ts";

const TOKEN = `123456:${"A".repeat(35)}`;
/** A real picture (one pixel): pi omits one it cannot decode. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
let app: App;
let cookie = "";
let bot: BotDTO;
let channel: ChannelDTO;

// ---------- a fake Bot API ----------

const calls: { method: string; body: any }[] = [];
const updates: any[] = [];
let updateId = 100;
let messageId = 1;
const push = (u: object) => updates.push({ update_id: ++updateId, ...u });
const ok = (result: unknown) => Response.json({ ok: true, result });

const tg = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith(`/file/bot${TOKEN}/`)) return new Response(PNG);
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
    if (!m) return new Response("not found", { status: 404 });
    if (m[1] !== TOKEN) return Response.json({ ok: false, error_code: 401, description: "Unauthorized" }, { status: 401 });
    const body = await req.json();
    calls.push({ method: m[2], body });
    switch (m[2]) {
      case "getMe":
        return ok({ id: 999, is_bot: true, first_name: "Pal", username: "pal_bot" });
      case "getUpdates": {
        // Long polling, shortened for tests.
        const end = Date.now() + 200;
        while (Date.now() < end && !updates.some((u) => u.update_id >= body.offset)) await Bun.sleep(10);
        return ok(updates.filter((u) => u.update_id >= body.offset));
      }
      case "sendMessage":
        if (body.parse_mode === "HTML" && String(body.text).includes("FAILHTML")) {
          return Response.json({ ok: false, error_code: 400, description: "Bad Request: can't parse entities" }, { status: 400 });
        }
        return ok({ message_id: messageId++, chat: { id: body.chat_id } });
      case "getFile":
        return ok({ file_id: body.file_id, file_path: "photos/file_1.png" });
      default:
        return ok(true);
    }
  },
});

afterAll(() => tg.stop(true));

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

const sent = (chatId: number) => calls.filter((c) => c.method === "sendMessage" && c.body.chat_id === chatId);
const after = (n: number, chatId: number) => waitFor(() => sent(chatId).length > n && sent(chatId).slice(n));
const alice = { id: 111, username: "alice", first_name: "Alice" };
const dm = { id: 111, type: "private", first_name: "Alice" };
const team = { id: -500, type: "group", title: "Team" };
const guest = { id: 222, username: "gus", first_name: "Gus" };

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
    telegramApiBase: `http://127.0.0.1:${tg.port}`,
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  bot = (await api("POST", "/api/bots", { name: "Pal" })).body;
});

afterAll(() => app.stop());

describe("Telegram", () => {
  test("a bad token format is refused; a rejected token shows an error", async () => {
    expect(
      (await api("POST", `/api/bots/${bot.id}/channels`, { kind: "telegram", name: "x", credentials: { token: "nope" } })).status,
    ).toBe(400);
    const wrong = (
      await api("POST", `/api/bots/${bot.id}/channels`, {
        kind: "telegram",
        name: "Wrong",
        credentials: { token: `999999:${"B".repeat(35)}` },
      })
    ).body as ChannelDTO;
    const status = await waitFor(async () => {
      const c = (await api("GET", `/api/channels/${wrong.id}`)).body as ChannelDTO;
      return c.status === "error" && c;
    });
    expect(status.statusDetail).toContain("Unauthorized");
    await api("DELETE", `/api/channels/${wrong.id}`);
  });

  test("connects with long polling", async () => {
    channel = (await api("POST", `/api/bots/${bot.id}/channels`, { kind: "telegram", name: "Telegram", credentials: { token: TOKEN } }))
      .body;
    const c = await waitFor(async () => {
      const x = (await api("GET", `/api/channels/${channel.id}`)).body as ChannelDTO;
      return x.status === "connected" && x;
    });
    expect(c.statusDetail).toBe("@pal_bot");
    expect(calls.some((x) => x.method === "deleteWebhook")).toBe(true);
    await waitFor(() => calls.some((x) => x.method === "getUpdates"));
  });

  test("/start with the code links the owner", async () => {
    const { code, hint } = (await api("POST", `/api/channels/${channel.id}/link-codes`, { role: "owner" })).body;
    expect(hint).toContain(`/start ${code}`);
    push({ message: { message_id: 1, from: alice, chat: dm, text: `/start ${code}` } });
    const [reply] = await after(0, 111);
    expect(reply.body).toMatchObject({ chat_id: 111, text: "Linked. You can talk to Pal here.", parse_mode: "HTML" });
  });

  test("the owner talks to the bot; replies are Telegram HTML", async () => {
    const n = sent(111).length;
    push({ message: { message_id: 2, from: alice, chat: dm, text: "/say **Done** with `ls` <now>" } });
    const [reply] = await after(n, 111);
    expect(reply.body.text).toBe("<b>Done</b> with <code>ls</code> &lt;now&gt;");
  });

  test("long replies are split; text Telegram cannot parse goes out plain", async () => {
    let n = sent(111).length;
    push({ message: { message_id: 3, from: alice, chat: dm, text: `/say ${"word ".repeat(1200)}` } });
    const parts = await waitFor(() => sent(111).length >= n + 2 && sent(111).slice(n));
    expect(parts.every((p) => p.body.text.length <= 4096)).toBe(true);
    await app.runner.idle(bot.id);
    n = sent(111).length;
    push({ message: { message_id: 4, from: alice, chat: dm, text: "/say FAILHTML here" } });
    const [plain] = await waitFor(
      () => sent(111).find((s, i) => i >= n && !s.body.parse_mode) && [sent(111).find((s, i) => i >= n && !s.body.parse_mode)!],
    );
    expect(plain.body.text).toBe("FAILHTML here");
  });

  test("photos are fetched and reach the model", async () => {
    push({
      message: {
        message_id: 5,
        from: alice,
        chat: dm,
        caption: "what is this?",
        photo: [{ file_id: "f1", width: 90, height: 90, file_size: 100 }],
      },
    });
    await waitFor(() => calls.some((c) => c.method === "getFile" && c.body.file_id === "f1"));
    const stored = () =>
      (app.store.db.query("SELECT content_json FROM messages WHERE thread_id LIKE 'ext:%'").all() as { content_json: string }[])
        .map((r) => r.content_json)
        .join("");
    await waitFor(() => stored().includes(PNG.toString("base64")));
    await app.runner.idle(bot.id);
  });

  test("in groups only mentions count; a guest's request needs the owner's button", async () => {
    push({ message: { message_id: 6, from: guest, chat: team, text: "hello all" } });
    const { code } = (await api("POST", `/api/channels/${channel.id}/link-codes`, { role: "guest" })).body;
    push({ message: { message_id: 7, from: guest, chat: team, text: `@pal_bot ${code}` } });
    await after(0, -500);
    expect(sent(-500)[0].body.text).toContain("Pal will answer you here");

    push({ message: { message_id: 8, from: guest, chat: team, text: "@pal_bot /remember guest wish" } });
    const prompt = await waitFor(() => sent(-500).find((s) => s.body.reply_markup));
    const buttons = prompt.body.reply_markup.inline_keyboard[0];
    expect(buttons.map((b: any) => b.text)).toEqual(["Allow once", "For this task", "Always", "Deny"]);
    const deny = buttons.find((b: any) => b.text === "Deny").callback_data;

    push({ callback_query: { id: "q1", from: guest, data: deny, message: { message_id: 9, chat: team } } });
    await waitFor(() => calls.find((c) => c.method === "answerCallbackQuery" && c.body.callback_query_id === "q1"));
    expect(calls.find((c) => c.body.callback_query_id === "q1")!.body.text).toBe("Only the bot's owner can answer this.");

    push({ callback_query: { id: "q2", from: alice, data: deny, message: { message_id: 9, chat: team } } });
    await waitFor(() => calls.find((c) => c.method === "editMessageText"));
    expect(calls.find((c) => c.body.callback_query_id === "q2")!.body.text).toBe("Done.");
    expect(calls.find((c) => c.method === "editMessageText")!.body.text).toBe(
      "@gus on Telegram asks Pal to use memory_save: guest wish: Denied.",
    );
    await app.runner.idle(bot.id);
    expect(app.store.memories(bot.id).map((m) => m.text)).not.toContain("guest wish");
    // "hello all" (no mention) never reached the bot.
    const stored = (app.store.db.query("SELECT content_json FROM messages").all() as { content_json: string }[])
      .map((r) => r.content_json)
      .join("");
    expect(stored).not.toContain("hello all");
  });
});

describe("Telegram HTML", () => {
  test("code blocks, links and escaping", () => {
    expect(telegramHtml("```ts\nif (a < b) {}\n```")).toBe("<pre>if (a &lt; b) {}</pre>");
    expect(telegramHtml("see [docs](https://x.dev/a?b=1&c=2) & *this*")).toBe(
      'see <a href="https://x.dev/a?b=1&amp;c=2">docs</a> &amp; <i>this</i>',
    );
    expect(telegramHtml("# Title\nbody")).toBe("<b>Title</b>\nbody");
  });
});
