// Notifications go where you are: while a desktop app is in use, phones get
// no replies, and approvals only if still unanswered after the hold.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createECDH, randomBytes } from "node:crypto";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ServerEvent } from "../src/shared/api.ts";

const HOLD = 300;
const pushes: string[] = [];
const service = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    pushes.push(new URL(req.url).pathname);
    await req.arrayBuffer();
    return new Response(null, { status: 201 });
  },
});

let app: App;
let cookie = "";
let ownerId = "";
let botId = "";
let desktop: WebSocket;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie, origin: app.url },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const b64url = (b: Buffer) => b.toString("base64url");

/** A pending approval in the store, and its live event. */
function approval(): { id: string; event: ServerEvent } {
  const row = app.store.createApproval({
    bot_id: botId,
    thread_id: "main",
    perm_group: "shell",
    title: "shell: ls",
    site: null,
    tool_use_id: `t-${Math.random()}`,
    tool: "shell",
    input_json: "{}",
    expires_at: Date.now() + 60_000,
  });
  return {
    id: row.id,
    event: {
      type: "approval",
      approval: {
        id: row.id,
        botId,
        threadId: "main",
        group: "shell",
        title: "shell: ls",
        tool: "shell",
        input: {},
        site: null,
        toolUseId: row.tool_use_id,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      },
    } as unknown as ServerEvent,
  };
}

const presence = async (active: boolean) => {
  desktop.send(JSON.stringify({ type: "presence", active }));
  await Bun.sleep(50);
};

beforeAll(async () => {
  app = await startApp(
    {
      ...loadConfig({}),
      port: 0,
      host: "127.0.0.1",
      dbPath: ":memory:",
      mockModel: true,
      defaultModel: "mock/scripted",
      pushAnyEndpoint: true,
    },
    { notifyHoldMs: HOLD },
  );
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  ownerId = app.store.userByName("owner")!.id;
  botId = (await api("POST", "/api/bots", { name: "Pal" })).body.id;
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const keys = { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(randomBytes(16)) };
  expect((await api("POST", "/api/push-subscriptions", { endpoint: `http://127.0.0.1:${service.port}/phone`, keys })).status).toBe(201);
  desktop = new WebSocket(`${app.url.replace("http", "ws")}/api/ws`, { headers: { cookie, origin: app.url } } as any);
  await new Promise((r) => (desktop.onopen = r));
});

afterAll(async () => {
  desktop.close();
  await app.stop();
  service.stop(true);
});

describe("notifications go where you are", () => {
  test("while the desktop app is in use, an unanswered approval reaches the phone after the hold", async () => {
    await presence(true);
    expect(app.events.desktopInUse(ownerId)).toBe(true);
    pushes.length = 0;
    app.events.toUser(ownerId, approval().event);
    await Bun.sleep(HOLD / 2);
    expect(pushes).toEqual([]);
    await Bun.sleep(HOLD);
    expect(pushes).toEqual(["/phone"]);
  });

  test("one answered on the desktop never reaches the phone", async () => {
    pushes.length = 0;
    const a = approval();
    app.events.toUser(ownerId, a.event);
    app.store.resolveApproval(a.id, "approved");
    await Bun.sleep(HOLD * 2);
    expect(pushes).toEqual([]);
  });

  test("replies do not reach the phone while the desktop app is in use", async () => {
    pushes.length = 0;
    desktop.close();
    await Bun.sleep(50);
    // Without any open window, a reply would go to the phone; a desktop app in use keeps it there.
    desktop = new WebSocket(`${app.url.replace("http", "ws")}/api/ws`, { headers: { cookie, origin: app.url } } as any);
    await new Promise((r) => (desktop.onopen = r));
    await presence(true);
    await api("POST", `/api/bots/${botId}/inbox`, { text: "hello" });
    await app.runner.idle(botId);
    await Bun.sleep(HOLD * 2);
    expect(pushes).toEqual([]);
  });

  test("away from the computer (or the app closed), the phone gets it at once", async () => {
    await presence(false);
    pushes.length = 0;
    app.events.toUser(ownerId, approval().event);
    await Bun.sleep(100);
    expect(pushes).toEqual(["/phone"]);

    await presence(true);
    desktop.close();
    await Bun.sleep(50);
    expect(app.events.desktopInUse(ownerId)).toBe(false);
  });

  test("other messages on the event socket are ignored", async () => {
    const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/ws`, { headers: { cookie, origin: app.url } } as any);
    await new Promise((r) => (ws.onopen = r));
    ws.send("not json");
    ws.send(JSON.stringify({ type: "presence", active: "yes" }));
    ws.send(JSON.stringify({ type: "something" }));
    await Bun.sleep(50);
    expect(app.events.desktopInUse(ownerId)).toBe(false);
    ws.close();
  });
});
