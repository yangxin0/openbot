// Slack against a fake Web API and Socket Mode server: acknowledgements,
// linking in a DM, mrkdwn replies, threads for channel mentions, Block Kit
// approval buttons only the owner may press, and reconnecting.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { type App, startApp } from "../src/server/app.ts";
import { slackMrkdwn } from "../src/server/channels/format.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ChannelDTO } from "../src/shared/api.ts";

const BOT_TOKEN = "xoxb-test-bot";
const APP_TOKEN = "xapp-test-app";
let app: App;
let cookie = "";
let bot: BotDTO;
let channel: ChannelDTO;

// ---------- a fake Slack ----------

const calls: { method: string; body: any; auth: string | null }[] = [];
const acks: string[] = [];
let socket: ServerWebSocket<unknown> | null = null;
let opens = 0;
let envelope = 0;
let ts = 1000;

let slackPort = 0;
const slack = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req, srv): Promise<Response | undefined> {
    const url = new URL(req.url);
    if (url.pathname === "/socket") return srv.upgrade(req) ? undefined : new Response("upgrade", { status: 400 });
    const method = url.pathname.replace(/^\/api\//, "");
    const auth = req.headers.get("authorization");
    const body = await req.json().catch(() => ({}));
    calls.push({ method, body, auth });
    if (method === "apps.connections.open") {
      if (auth !== `Bearer ${APP_TOKEN}`) return Response.json({ ok: false, error: "invalid_auth" });
      opens++;
      return Response.json({ ok: true, url: `ws://127.0.0.1:${slackPort}/socket` });
    }
    if (auth !== `Bearer ${BOT_TOKEN}`) return Response.json({ ok: false, error: "invalid_auth" });
    switch (method) {
      case "auth.test":
        return Response.json({ ok: true, user_id: "UBOT", team: "Acme" });
      case "users.info":
        return Response.json({
          ok: true,
          user: { name: body.user.toLowerCase(), profile: { display_name: body.user === "UALICE" ? "Alice" : "Gus" } },
        });
      case "conversations.info":
        return Response.json({ ok: true, channel: { name: "release" } });
      case "chat.postMessage":
        return Response.json({ ok: true, channel: body.channel, ts: String(++ts) });
      default:
        return Response.json({ ok: true });
    }
  },
  websocket: {
    open(ws) {
      socket = ws;
      ws.send(JSON.stringify({ type: "hello" }));
    },
    message(_ws, msg) {
      const m = JSON.parse(String(msg));
      if (m.envelope_id) acks.push(m.envelope_id);
    },
  },
});

slackPort = slack.port as number;
afterAll(() => slack.stop(true));

/** Sends one Socket Mode envelope, as Slack would. */
function deliver(type: "events_api" | "interactive", payload: unknown): string {
  const id = `env-${++envelope}`;
  socket?.send(JSON.stringify({ type, envelope_id: id, payload }));
  return id;
}
const event = (e: object) => deliver("events_api", { type: "event_callback", event: e });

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

const posts = (channelId: string) => calls.filter((c) => c.method === "chat.postMessage" && c.body.channel === channelId);
const next = (n: number, channelId: string) => waitFor(() => posts(channelId).length > n && posts(channelId).slice(n));

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
    slackApiBase: `http://127.0.0.1:${slack.port}/api`,
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  bot = (await api("POST", "/api/bots", { name: "Pal" })).body;
});

afterAll(() => app.stop());

describe("Slack", () => {
  test("tokens are checked; a rejected app token shows an error", async () => {
    expect(
      (
        await api("POST", `/api/bots/${bot.id}/channels`, {
          kind: "slack",
          name: "x",
          credentials: { botToken: "nope", appToken: APP_TOKEN },
        })
      ).status,
    ).toBe(400);
    const wrong = (
      await api("POST", `/api/bots/${bot.id}/channels`, {
        kind: "slack",
        name: "x",
        credentials: { botToken: BOT_TOKEN, appToken: "xapp-wrong" },
      })
    ).body as ChannelDTO;
    const c = await waitFor(async () => {
      const x = (await api("GET", `/api/channels/${wrong.id}`)).body as ChannelDTO;
      return x.status === "error" && x;
    });
    expect(c.statusDetail).toBe("Slack rejected the app token (invalid_auth).");
    await api("DELETE", `/api/channels/${wrong.id}`);
  });

  test("connects with Socket Mode", async () => {
    channel = (
      await api("POST", `/api/bots/${bot.id}/channels`, {
        kind: "slack",
        name: "Slack",
        credentials: { botToken: BOT_TOKEN, appToken: APP_TOKEN },
      })
    ).body;
    const c = await waitFor(async () => {
      const x = (await api("GET", `/api/channels/${channel.id}`)).body as ChannelDTO;
      return x.status === "connected" && x;
    });
    expect(c.statusDetail).toBe("Acme");
  });

  test("a code in a DM links the owner; every envelope is acknowledged", async () => {
    const { code } = (await api("POST", `/api/channels/${channel.id}/link-codes`, { role: "owner" })).body;
    const id = event({ type: "message", channel_type: "im", channel: "D1", user: "UALICE", text: code, ts: "1.1" });
    const [reply] = await next(0, "D1");
    expect(reply.body.text).toBe("Linked. You can talk to Pal here.");
    expect(reply.body.thread_ts).toBeUndefined();
    expect(acks).toContain(id);
  });

  test("the owner's DMs get mrkdwn replies; the bot's own messages are ignored", async () => {
    const n = posts("D1").length;
    event({
      type: "message",
      channel_type: "im",
      channel: "D1",
      user: "UALICE",
      text: "/say **Done**, see [docs](https://x.dev)",
      ts: "1.2",
    });
    const [reply] = await next(n, "D1");
    expect(reply.body.text).toBe("*Done*, see <https://x.dev|docs>");
    event({ type: "message", channel_type: "im", channel: "D1", user: "UBOT", bot_id: "B1", text: "echo", ts: "1.3" });
    event({ type: "message", subtype: "message_changed", channel_type: "im", channel: "D1", user: "UALICE", text: "edited", ts: "1.4" });
    await Bun.sleep(200);
    expect(posts("D1").length).toBe(n + 1);
  });

  test("a mention in a channel is a thread; a guest's request waits for the owner's button", async () => {
    const { code } = (await api("POST", `/api/channels/${channel.id}/link-codes`, { role: "guest" })).body;
    event({ type: "app_mention", channel: "C1", user: "UGUS", text: `<@UBOT> ${code}`, ts: "2.0" });
    const [linked] = await next(0, "C1");
    expect(linked.body.text).toContain("Pal will answer you here");

    event({ type: "app_mention", channel: "C1", user: "UGUS", text: "<@UBOT> /remember guest wish", ts: "3.0" });
    const prompt = await waitFor(() => posts("C1").find((p) => p.body.blocks));
    expect(prompt.body.thread_ts).toBe("3.0");
    expect(prompt.body.text).toBe("Allow: Gus on Slack asks Pal to use memory_save: guest wish?");
    const buttons = prompt.body.blocks[1].elements;
    expect(buttons.map((b: any) => b.text.text)).toEqual(["Allow once", "For this task", "Always", "Deny"]);
    const deny = buttons.find((b: any) => b.text.text === "Deny");

    deliver("interactive", { type: "block_actions", user: { id: "UGUS" }, channel: { id: "C1" }, actions: [deny] });
    await waitFor(() => calls.find((c) => c.method === "chat.postEphemeral"));
    expect(calls.find((c) => c.method === "chat.postEphemeral")!.body).toMatchObject({
      channel: "C1",
      user: "UGUS",
      text: "Only the bot's owner can answer this.",
    });

    deliver("interactive", { type: "block_actions", user: { id: "UALICE" }, channel: { id: "C1" }, actions: [deny] });
    const update = await waitFor(() => calls.find((c) => c.method === "chat.update"));
    expect(update.body.text).toBe("Gus on Slack asks Pal to use memory_save: guest wish: Denied.");
    await app.runner.idle(bot.id);
    expect(app.store.memories(bot.id).map((m) => m.text)).not.toContain("guest wish");
  });

  test("reconnects when Slack asks", async () => {
    const before = opens;
    deliver("events_api", undefined);
    socket?.send(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
    await waitFor(() => opens > before);
    await waitFor(async () => (await api("GET", `/api/channels/${channel.id}`)).body.status === "connected");
  });
});

describe("Slack mrkdwn", () => {
  test("escapes and converts", () => {
    expect(slackMrkdwn("a < b & **c**")).toBe("a &lt; b &amp; *c*");
    expect(slackMrkdwn("```\nx < 1\n```")).toBe("```x &lt; 1\n```");
  });
});
