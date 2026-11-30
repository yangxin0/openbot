// Group chats shared between accounts: owners, invitations, who may add and
// remove which bots, unique names, leaving, and events to every person.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ChatDTO, ChatMessageDTO, InvitationDTO } from "../src/shared/api.ts";

let app: App;
const sessions: Record<string, string> = {};
const events: { userId: string; type: string }[] = [];

/** Calls the API as one of the accounts. */
async function as(name: string, method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie: `openbot_session=${sessions[name]}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const userId = (name: string) => app.store.userByName(name)!.id;
let chat: ChatDTO;
const bots: Record<string, BotDTO> = {};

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
    events.push({ userId: id, type: event.type });
    toUser(id, event);
  };
  for (const name of ["alice", "bob", "carol", "Scout"]) {
    const u = app.store.createUser(name, "x", name === "alice");
    sessions[name] = app.store.createSession(u.id, 3_600_000);
  }
  for (const [owner, name] of [
    ["alice", "Planner"],
    ["alice", "Writer"],
    ["bob", "Builder"],
    ["bob", "Writer"],
  ]) {
    bots[`${owner}:${name}`] = (await as(owner, "POST", "/api/bots", { name })).body;
  }
  chat = (await as("alice", "POST", "/api/chats", { title: "Launch", botIds: [bots["alice:Planner"].id, bots["alice:Writer"].id] })).body;
});

afterAll(() => app.stop());

describe("people", () => {
  let invitation: InvitationDTO;

  test("the owner invites by exact username; others cannot see the chat", async () => {
    expect(chat).toMatchObject({ myRole: "owner", ownerId: userId("alice"), people: [{ username: "alice", role: "owner" }] });
    expect((await as("bob", "GET", `/api/chats/${chat.id}`)).status).toBe(404);
    expect((await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "nobody" })).status).toBe(404);
    expect((await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "alice" })).status).toBe(409);
    // A person named like a bot in the chat would make @mentions ambiguous.
    app.store.createUser("planner", "x", false);
    expect((await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "planner" })).status).toBe(409);
    expect((await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "Scout" })).status).toBe(201);
    const res = await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "bob" });
    expect(res.status).toBe(201);
    invitation = res.body;
    expect(res.headers.get("location")).toBe(`/api/invitations/${invitation.id}`);
    expect(invitation).toMatchObject({ chatId: chat.id, chatTitle: "Launch", invitedBy: "alice" });
    expect((await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "bob" })).status).toBe(409);
    expect((await as("bob", "GET", "/api/invitations")).body).toEqual([invitation]);
    expect(events).toContainEqual({ userId: userId("bob"), type: "invitations.changed" });
    expect((await as("alice", "GET", `/api/chats/${chat.id}`)).body.invitations.map((i: any) => i.username)).toEqual(["Scout", "bob"]);
  });

  test("only the invited person answers; accepting joins the chat", async () => {
    expect((await as("carol", "PATCH", `/api/invitations/${invitation.id}`, { status: "accepted" })).status).toBe(404);
    events.length = 0;
    expect((await as("bob", "PATCH", `/api/invitations/${invitation.id}`, { status: "accepted" })).status).toBe(200);
    expect((await as("bob", "PATCH", `/api/invitations/${invitation.id}`, { status: "declined" })).status).toBe(409);
    const seen = (await as("bob", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
    expect(seen).toMatchObject({ myRole: "member", invitations: [] });
    expect(seen.people.map((p) => [p.username, p.role])).toEqual([
      ["alice", "owner"],
      ["bob", "member"],
    ]);
    expect((await as("bob", "GET", "/api/chats")).body.map((c: ChatDTO) => c.id)).toEqual([chat.id]);
    // Everyone in the chat hears about it.
    for (const name of ["alice", "bob"]) expect(events).toContainEqual({ userId: userId(name), type: "chats.changed" });
    const msgs = (await as("bob", "GET", `/api/chats/${chat.id}/messages`)).body.messages as ChatMessageDTO[];
    expect(msgs.at(-1)?.text).toBe("bob joined.");
  });

  test("the owner can take back an invitation; declining leaves the chat as it was", async () => {
    const scout = (await as("Scout", "GET", "/api/invitations")).body[0] as InvitationDTO;
    expect((await as("bob", "DELETE", `/api/invitations/${scout.id}`)).status).toBe(404);
    expect((await as("alice", "DELETE", `/api/invitations/${scout.id}`)).status).toBe(204);
    expect((await as("Scout", "GET", "/api/invitations")).body).toEqual([]);
    const again = (await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "carol" })).body as InvitationDTO;
    await as("carol", "PATCH", `/api/invitations/${again.id}`, { status: "declined" });
    expect((await as("carol", "GET", `/api/chats/${chat.id}`)).status).toBe(404);
  });
});

describe("bots of several people", () => {
  test("everyone adds their own bots; names stay unique", async () => {
    expect((await as("bob", "POST", `/api/chats/${chat.id}/members`, { botId: bots["alice:Planner"].id })).status).toBe(404);
    // Alice already has a Writer here.
    expect((await as("bob", "POST", `/api/chats/${chat.id}/members`, { botId: bots["bob:Writer"].id })).status).toBe(409);
    expect((await as("bob", "POST", `/api/chats/${chat.id}/members`, { botId: bots["bob:Builder"].id })).status).toBe(201);
    const seen = (await as("bob", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
    expect(seen.bots.map((b) => [b.name, b.ownerName, b.mine])).toEqual([
      ["Planner", "alice", false],
      ["Writer", "alice", false],
      ["Builder", "bob", true],
    ]);
    // Renaming into a name the chat already uses is refused.
    expect((await as("bob", "PATCH", `/api/bots/${bots["bob:Builder"].id}`, { name: "planner" })).status).toBe(409);
    expect((await as("bob", "PATCH", `/api/bots/${bots["bob:Builder"].id}`, { name: "alice" })).status).toBe(409);
  });

  test("a person's message reaches the lead, labeled with who wrote it", async () => {
    const res = await as("bob", "POST", `/api/chats/${chat.id}/messages`, { text: "hello everyone" });
    expect(res.status).toBe(202);
    expect(res.body.author).toEqual({ kind: "user", botId: null, userId: userId("bob"), name: "bob", server: null });
    await app.runner.idle(bots["alice:Planner"].id);
    const input = JSON.parse(app.store.messages(bots["alice:Planner"].id, { threadId: `chat:${chat.id}` })[0].content_json);
    expect(input[1].text).toBe('[Group chat "Launch"]\n(bob joined.)\nbob (person): hello everyone');
  });

  test("only the owner changes the chat; bots are removed by their owner or the chat's owner", async () => {
    expect((await as("bob", "PATCH", `/api/chats/${chat.id}`, { title: "Mine" })).status).toBe(403);
    expect((await as("bob", "DELETE", `/api/chats/${chat.id}`)).status).toBe(403);
    expect((await as("bob", "DELETE", `/api/chats/${chat.id}/members/${bots["alice:Writer"].id}`)).status).toBe(403);
    expect((await as("bob", "DELETE", `/api/chats/${chat.id}/run`)).status).toBe(404);
    expect((await as("alice", "DELETE", `/api/chats/${chat.id}/members/${bots["bob:Builder"].id}`)).status).toBe(204);
    expect((await as("bob", "POST", `/api/chats/${chat.id}/members`, { botId: bots["bob:Builder"].id })).status).toBe(201);
  });

  test("leaving takes your bots along; the owner cannot leave", async () => {
    expect((await as("alice", "DELETE", `/api/chats/${chat.id}/people/${userId("alice")}`)).status).toBe(409);
    expect((await as("bob", "DELETE", `/api/chats/${chat.id}/people/${userId("alice")}`)).status).toBe(403);
    expect((await as("bob", "DELETE", `/api/chats/${chat.id}/people/${userId("bob")}`)).status).toBe(204);
    const after = (await as("alice", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
    expect(after.people.map((p) => p.username)).toEqual(["alice"]);
    expect(after.bots.map((b) => b.name)).toEqual(["Planner", "Writer"]);
    expect((await as("bob", "GET", `/api/chats/${chat.id}`)).status).toBe(404);
    expect((await as("alice", "GET", `/api/chats/${chat.id}/messages`)).body.messages.at(-1).text).toBe("bob left.");
  });

  test("at most 8 people, counting open invitations", async () => {
    for (let i = 0; i < 7; i++) {
      const u = app.store.createUser(`guest${i}`, "x", false);
      sessions[`guest${i}`] = app.store.createSession(u.id, 3_600_000);
      expect((await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: `guest${i}` })).status).toBe(201);
    }
    const res = await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "carol" });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("at most 8 people");
  });
});
