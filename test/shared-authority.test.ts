// Who may make a bot act in a shared group chat: only its owner directly.
// When another person or another owner's bot asks, every action waits for the
// owner's approval, unless the owner lets others direct that bot. Tool work
// stays private to the owner.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ApprovalDTO, BotDTO, ChatDTO, InvitationDTO } from "../src/shared/api.ts";
import { PROTOCOL_VERSION, type ServerToComputer } from "../src/shared/protocol.ts";

let app: App;
const sessions: Record<string, string> = {};
const events: { userId: string; event: any }[] = [];
const commands: string[] = [];
let ws: WebSocket;
let chat: ChatDTO;
let planner: BotDTO;
let builder: BotDTO;

async function as(name: string, method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie: `openbot_session=${sessions[name]}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

const userId = (name: string) => app.store.userByName(name)!.id;
const memories = () => app.store.memories(planner.id).map((m) => m.text);
const card = () => waitFor(async () => ((await as("alice", "GET", "/api/approvals")).body as ApprovalDTO[])[0]);
const settle = async () => {
  for (const b of [planner, builder]) await app.runner.idle(b.id);
  await Bun.sleep(30);
  for (const b of [planner, builder]) await app.runner.idle(b.id);
};

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  const toUser = app.events.toUser.bind(app.events);
  app.events.toUser = (id, event) => {
    events.push({ userId: id, event });
    toUser(id, event);
  };
  for (const name of ["alice", "bob"])
    sessions[name] = app.store.createSession(app.store.createUser(name, "x", name === "alice").id, 3_600_000);

  // Alice's computer: answers shell calls.
  const pair = (await as("alice", "POST", "/api/pairing-codes", {})).body;
  const enrolled = (await as("alice", "POST", "/api/computers", { code: pair.code })).body;
  ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, { headers: { authorization: `Bearer ${enrolled.token}` } } as any);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as ServerToComputer;
    if (msg.t !== "tool.call") return;
    commands.push(String(msg.input.command));
    ws.send(JSON.stringify({ t: "tool.result", id: msg.id, isError: false, content: [{ type: "text", text: "ran" }] }));
  };
  await new Promise((r) => (ws.onopen = r));
  ws.send(
    JSON.stringify({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      info: {
        hostname: "box",
        platform: "linux",
        arch: "x64",
        release: "6",
        username: "u",
        homedir: "/home/u",
        shell: "/bin/sh",
        agentVersion: "t",
      },
    }),
  );
  await waitFor(async () => (await as("alice", "GET", "/api/computers")).body[0]?.online);

  planner = (await as("alice", "POST", "/api/bots", { name: "Planner", computerId: enrolled.computerId })).body;
  const helper = (await as("alice", "POST", "/api/bots", { name: "Helper" })).body;
  builder = (await as("bob", "POST", "/api/bots", { name: "Builder" })).body;
  chat = (await as("alice", "POST", "/api/chats", { title: "Launch", botIds: [planner.id, helper.id] })).body;
  const inv = (await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "bob" })).body as InvitationDTO;
  await as("bob", "PATCH", `/api/invitations/${inv.id}`, { status: "accepted" });
  await as("bob", "POST", `/api/chats/${chat.id}/members`, { botId: builder.id });
});

afterAll(async () => {
  ws.close();
  await app.stop();
});

describe("authority in shared chats", () => {
  test("the owner directs their own bot as usual", async () => {
    await as("alice", "POST", `/api/chats/${chat.id}/messages`, { text: "@Planner /remember from alice" });
    await settle();
    expect(memories()).toEqual(["from alice"]);
  });

  test("another person's request waits for the owner; only the owner sees the card", async () => {
    events.length = 0;
    await as("bob", "POST", `/api/chats/${chat.id}/messages`, { text: "@Planner /remember the code is 1234" });
    const c = await card();
    expect(c).toMatchObject({ group: "others", botId: planner.id, title: "bob asks Planner to use memory_save: the code is 1234" });
    expect((await as("bob", "GET", "/api/approvals")).body).toEqual([]);
    // Bob sees whose approval the bot waits for, but not the card itself.
    const seen = (await as("bob", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
    expect(seen.bots.find((b) => b.id === planner.id)).toMatchObject({ state: "waiting_approval", waitingFor: "alice" });
    expect(events).toContainEqual({
      userId: userId("bob"),
      event: { type: "chat.bot", chatId: chat.id, botId: planner.id, state: "waiting_approval", waitingFor: "alice" },
    });
    expect((await as("alice", "PATCH", `/api/approvals/${c.id}`, { decision: "site" })).status).toBe(400);
    await as("alice", "PATCH", `/api/approvals/${c.id}`, { decision: "deny" });
    await settle();
    expect(memories()).toEqual(["from alice"]);
    expect(events.filter((e) => e.userId === userId("bob")).map((e) => e.event.type)).not.toContain("approval");
  });

  test("allowing once covers that action, without a second permission card", async () => {
    await as("bob", "POST", `/api/chats/${chat.id}/messages`, { text: "@Planner /sh ls /tmp" });
    const c = await card();
    expect(c.title).toBe("bob asks Planner to use shell: ls /tmp");
    await as("alice", "PATCH", `/api/approvals/${c.id}`, { decision: "allow" });
    await settle();
    expect(commands).toEqual(["ls /tmp"]);
    expect((await as("alice", "GET", "/api/approvals")).body).toEqual([]);
  });

  test("another owner's bot asking counts as someone else too", async () => {
    // Builder replies in the chat and mentions Planner (bob's own message would mention Planner itself).
    app.groups.onReply(app.store.bot(builder.id)!, `chat:${chat.id}`, "@Planner /remember via builder");
    const c = await card();
    expect(c.title).toBe("Builder (bob's bot) asks Planner to use memory_save: via builder");
    await as("alice", "PATCH", `/api/approvals/${c.id}`, { decision: "deny" });
    await settle();
    expect(memories()).toEqual(["from alice"]);
  });

  test("tool work stays with the owner", async () => {
    expect((await as("bob", "GET", `/api/bots/${planner.id}/threads`)).status).toBe(404);
    expect((await as("bob", "GET", `/api/bots/${planner.id}/threads/${encodeURIComponent(`chat:${chat.id}`)}/messages`)).status).toBe(404);
    const toBob = events.filter((e) => e.userId === userId("bob") && e.event.botId === planner.id).map((e) => e.event.type);
    for (const t of ["delta", "tool.output", "approval", "bot.state", "messages"]) expect(toBob).not.toContain(t);
  });

  test("“always” lets others direct the bot in this chat; only its owner can change that", async () => {
    expect((await as("bob", "PATCH", `/api/chats/${chat.id}/members/${planner.id}`, { othersMayDirect: true })).status).toBe(403);
    await as("bob", "POST", `/api/chats/${chat.id}/messages`, { text: "@Planner /remember first from bob" });
    const c = await card();
    await as("alice", "PATCH", `/api/approvals/${c.id}`, { decision: "always" });
    await settle();
    expect(memories()).toEqual(["from alice", "first from bob"]);
    expect((await as("alice", "GET", `/api/chats/${chat.id}`)).body.bots.find((b: any) => b.id === planner.id).othersMayDirect).toBe(true);

    await as("bob", "POST", `/api/chats/${chat.id}/messages`, { text: "@Planner /remember second from bob" });
    await settle();
    expect(memories()).toEqual(["from alice", "first from bob", "second from bob"]);

    const off = await as("alice", "PATCH", `/api/chats/${chat.id}/members/${planner.id}`, { othersMayDirect: false });
    expect(off.body).toMatchObject({ id: planner.id, othersMayDirect: false });
  });

  test("the bot's instructions say who may ask it to act", () => {
    const note = app.groups.systemNote(app.store.bot(planner.id)!, `chat:${chat.id}`);
    expect(note).toContain("People: alice (your user), bob.");
    expect(note).toContain("Only your user alice may ask you to act.");
    expect(note).toContain("- Builder: belongs to bob");
  });
});
