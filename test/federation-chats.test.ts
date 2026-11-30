// Chats across servers: Alice's chat lives on her server ("home"); Bob, on
// another server ("guest"), joins by an invitation link, writes, adds his
// bot, and leaves. Bots stay on their own servers; who may make a bot act is
// decided on its server. Two servers in one process.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { hostOf } from "../src/server/federation/identity.ts";
import type { ApprovalDTO, BotDTO, ChatDTO, ChatMessageDTO, InvitationDTO, RemoteInvitationDTO } from "../src/shared/api.ts";

let home: App;
let guest: App;
const sessions = new Map<string, string>();
let homeHost: string;
let guestHost: string;
let chat: ChatDTO;
let copyId: string;
let planner: BotDTO;
let builder: BotDTO;

async function start(name: string): Promise<App> {
  const app = await startApp(
    {
      ...loadConfig({}),
      port: 0,
      host: "127.0.0.1",
      dbPath: ":memory:",
      mockModel: true,
      defaultModel: "mock/scripted",
      federation: "open",
      federationInsecure: true,
      serverName: name,
    },
    { federationTiming: { hub: { silenceMs: 2000 }, links: { pingMs: 300, firstRetryMs: 50 } } },
  );
  app.config.publicUrl = app.url;
  return app;
}

async function as(app: App, user: string, method: string, path: string, body?: unknown) {
  const key = `${app.url}|${user}`;
  if (!sessions.has(key))
    sessions.set(key, app.store.createSession((app.store.userByName(user) ?? app.store.createUser(user, "x", true)).id, 3_600_000));
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie: `openbot_session=${sessions.get(key)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(25);
  }
}

const messages = async (app: App, user: string, id: string) =>
  ((await as(app, user, "GET", `/api/chats/${id}/messages`)).body.messages as ChatMessageDTO[]).map((m) =>
    m.author.kind === "notice" ? `(${m.text})` : `${m.author.name}: ${m.text}`,
  );
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await home.runner.idle(planner.id);
    if (builder) await guest.runner.idle(builder.id);
    await Bun.sleep(60);
  }
};

/** Alice invites Bob; Bob opens the link on his server and accepts. Returns the copy's id. */
async function join(chatId: string): Promise<string> {
  const inv = (await as(home, "alice", "POST", `/api/chats/${chatId}/people`, { username: `bob@${guestHost}` }))
    .body as RemoteInvitationDTO;
  const opened = (await as(guest, "bob", "POST", "/api/invitations", { link: inv.joinUrl })).body as InvitationDTO;
  const accepted = await as(guest, "bob", "PATCH", `/api/invitations/${opened.id}`, { status: "accepted" });
  expect(accepted.status).toBe(200);
  return accepted.body.chatId;
}

beforeAll(async () => {
  home = await start("Home");
  guest = await start("Guest");
  homeHost = hostOf(home.url);
  guestHost = hostOf(guest.url);
  planner = (await as(home, "alice", "POST", "/api/bots", { name: "Planner" })).body;
  const helper = (await as(home, "alice", "POST", "/api/bots", { name: "Helper" })).body;
  chat = (await as(home, "alice", "POST", "/api/chats", { title: "Launch", botIds: [planner.id, helper.id] })).body;
  builder = (await as(guest, "bob", "POST", "/api/bots", { name: "Builder" })).body;
  await as(guest, "carol", "GET", "/api/me");
});

afterAll(async () => {
  await guest.stop();
  await home.stop();
});

describe("chats across servers", () => {
  test("invitations by address: a link Bob opens on his own server", async () => {
    expect((await as(home, "alice", "POST", `/api/chats/${chat.id}/people`, { username: "bob@" })).status).toBe(400);
    const res = await as(home, "alice", "POST", `/api/chats/${chat.id}/people`, { username: `bob@${guestHost}` });
    expect(res.status).toBe(201);
    const inv = res.body as RemoteInvitationDTO;
    expect(inv.address).toBe(`bob@${guestHost}`);
    expect(inv.joinUrl.startsWith(`${guest.url}/#/join?home=`)).toBe(true);
    expect((await as(home, "alice", "POST", `/api/chats/${chat.id}/people`, { username: `bob@${guestHost}` })).status).toBe(409);
    const owner = (await as(home, "alice", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
    expect(owner.invitations).toMatchObject([{ username: `bob@${guestHost}`, server: guestHost }]);

    // Someone else on Bob's server cannot use Bob's invitation.
    const carol = await as(guest, "carol", "POST", "/api/invitations", { link: inv.joinUrl });
    expect(carol).toEqual({ status: 403, body: { error: `This invitation is for bob@${guestHost}, not for you.` } });
    expect((await as(guest, "bob", "POST", "/api/invitations", { link: "https://nope.example/#/join" })).status).toBe(400);

    const opened = await as(guest, "bob", "POST", "/api/invitations", { link: inv.joinUrl });
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({ chatId: "", chatTitle: "Launch", invitedBy: `alice@${homeHost}`, server: homeHost });
    expect((await as(guest, "bob", "GET", "/api/invitations")).body).toMatchObject([{ id: opened.body.id, server: homeHost }]);

    const accepted = await as(guest, "bob", "PATCH", `/api/invitations/${opened.body.id}`, { status: "accepted" });
    expect(accepted.status).toBe(200);
    copyId = accepted.body.chatId;
    expect((await as(guest, "bob", "GET", "/api/invitations")).body).toEqual([]);

    const copy = (await as(guest, "bob", "GET", `/api/chats/${copyId}`)).body as ChatDTO;
    expect(copy).toMatchObject({ title: "Launch", home: homeHost, myRole: "member", ownerId: `alice@${homeHost}` });
    expect(copy.people.map((p) => [p.username, p.server])).toEqual([
      [`alice@${homeHost}`, homeHost],
      ["bob", null],
    ]);
    expect(copy.bots.map((b) => [b.name, b.server, b.ownerName])).toEqual([
      ["Planner", homeHost, `alice@${homeHost}`],
      ["Helper", homeHost, `alice@${homeHost}`],
    ]);
    const atHome = (await as(home, "alice", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
    expect(atHome.people.map((p) => [p.username, p.server])).toEqual([
      ["alice", null],
      [`bob@${guestHost}`, guestHost],
    ]);
    expect(atHome.invitations).toEqual([]);
    expect(await messages(home, "alice", chat.id)).toEqual([`(bob@${guestHost} joined.)`]);
    expect(await messages(guest, "bob", copyId)).toEqual([`(bob@${guestHost} joined.)`]);
  });

  test("messages flow both ways; a bot on the home server answers a person from the other server", async () => {
    await as(home, "alice", "POST", `/api/chats/${chat.id}/messages`, { text: "@Helper /say welcome" });
    await waitFor(async () => (await messages(guest, "bob", copyId)).includes("Helper: welcome"));
    const posted = await as(guest, "bob", "POST", `/api/chats/${copyId}/messages`, { text: "@Planner /say hi from planner" });
    expect(posted.status).toBe(202);
    expect(posted.body.author).toMatchObject({ kind: "user", name: "bob", server: null });
    await settle();
    const expected = [
      `(bob@${guestHost} joined.)`,
      "alice: @Helper /say welcome",
      "Helper: welcome",
      `bob@${guestHost}: @Planner /say hi from planner`,
      "Planner: hi from planner",
    ];
    await waitFor(async () => (await messages(home, "alice", chat.id)).length === 5);
    expect(await messages(home, "alice", chat.id)).toEqual(expected);
    await waitFor(async () => (await messages(guest, "bob", copyId)).length === 5);
    expect(await messages(guest, "bob", copyId)).toEqual([
      `(bob@${guestHost} joined.)`,
      `alice@${homeHost}: @Helper /say welcome`,
      "Helper: welcome",
      "bob: @Planner /say hi from planner",
      "Planner: hi from planner",
    ]);
    // Planner saw who asked: a person from the other server.
    const input = home.store.messages(planner.id, { threadId: `chat:${chat.id}` }).find((m) => m.role === "user");
    expect(input?.content_json).toContain(`bob@${guestHost} (person): @Planner /say hi from planner`);
  });

  test("Bob adds his bot; it runs on his server and only its reply travels", async () => {
    const added = await as(guest, "bob", "POST", `/api/chats/${copyId}/members`, { botId: builder.id });
    expect(added.status).toBe(201);
    const atHome = (await as(home, "alice", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
    expect(atHome.bots.find((b) => b.name === "Builder")).toMatchObject({
      id: `${guest.url}#${builder.id}`,
      server: guestHost,
      ownerName: `bob@${guestHost}`,
      mine: false,
    });
    await waitFor(async () =>
      ((await as(guest, "bob", "GET", `/api/chats/${copyId}`)).body as ChatDTO).bots.some((b) => b.id === builder.id && b.mine),
    );

    await as(home, "alice", "POST", `/api/chats/${chat.id}/messages`, { text: "@Builder /say built it" });
    await waitFor(async () => (await messages(home, "alice", chat.id)).includes("Builder: built it"));
    await waitFor(async () => (await messages(guest, "bob", copyId)).includes("Builder: built it"));
    // Builder's work stays on Bob's server; Alice's server has no thread for it.
    expect(guest.store.messages(builder.id, { threadId: `chat:${copyId}` }).length).toBeGreaterThan(0);
  });

  test("a person from another server needs the owner's approval for every tool (on the bot's server)", async () => {
    await as(home, "alice", "POST", `/api/chats/${chat.id}/messages`, { text: "@Builder /remember from alice" });
    const card = await waitFor(async () => ((await as(guest, "bob", "GET", "/api/approvals")).body as ApprovalDTO[])[0]);
    expect(card).toMatchObject({
      group: "others",
      botId: builder.id,
      title: `alice@${homeHost} asks Builder to use memory_save: from alice`,
    });
    expect((await as(home, "alice", "GET", "/api/approvals")).body).toEqual([]);
    // Alice sees whose approval it waits for.
    await waitFor(async () =>
      ((await as(home, "alice", "GET", `/api/chats/${chat.id}`)).body as ChatDTO).bots.find(
        (b) => b.name === "Builder" && b.state === "waiting_approval" && b.waitingFor === `bob@${guestHost}`,
      ),
    );
    await as(guest, "bob", "PATCH", `/api/approvals/${card.id}`, { decision: "deny" });
    await settle();
    expect(guest.store.memories(builder.id)).toEqual([]);
  });

  test("bots hand work to each other across servers, labeled with whose bot asks", async () => {
    await as(guest, "bob", "POST", `/api/chats/${copyId}/messages`, { text: "@Builder /say @Planner /say over to you" });
    await waitFor(async () => (await messages(home, "alice", chat.id)).includes("Planner: over to you"), 8000);
    const inputs = home.store.messages(planner.id, { threadId: `chat:${chat.id}` }).filter((m) => m.role === "user");
    expect(inputs.at(-1)?.content_json).toContain("Builder: @Planner /say over to you");
    await waitFor(async () => (await messages(guest, "bob", copyId)).includes("Planner: over to you"));
    await settle();
  });

  test("a guest server that was away catches up when it reconnects", async () => {
    guest.federation.links.drop(home.url);
    await waitFor(() => !home.federation.hub.connected(guest.url));
    await as(home, "alice", "POST", `/api/chats/${chat.id}/messages`, { text: "while you were away" });
    await as(home, "alice", "PATCH", `/api/chats/${chat.id}`, { title: "Launch v2" });
    // Writing from the copy fails at once while the home server is not connected.
    expect((await as(guest, "bob", "POST", `/api/chats/${copyId}/messages`, { text: "hello?" })).status).toBe(502);
    expect(await messages(guest, "bob", copyId)).not.toContain(`alice@${homeHost}: while you were away`);

    guest.fedChats.start();
    await waitFor(async () => (await messages(guest, "bob", copyId)).includes(`alice@${homeHost}: while you were away`));
    expect(((await as(guest, "bob", "GET", `/api/chats/${copyId}`)).body as ChatDTO).title).toBe("Launch v2");
  });

  test("requests for chats a server is not in, or as someone else, are refused", async () => {
    const other = (
      await as(home, "alice", "POST", "/api/chats", {
        title: "Private",
        botIds: [planner.id, (await as(home, "alice", "GET", "/api/bots")).body[1].id],
      })
    ).body as ChatDTO;
    await expect(
      guest.federation.links.request(home.url, { t: "chat.post", chatId: other.id, username: "bob", text: "hi" }),
    ).rejects.toThrow("You are not in that chat.");
    await expect(
      guest.federation.links.request(home.url, { t: "chat.post", chatId: chat.id, username: "alice", text: "hi" }),
    ).rejects.toThrow("You are not in that chat.");
    await expect(
      guest.federation.links.request(home.url, { t: "chat.reply", chatId: chat.id, botId: "bot_nope", text: "hi" }),
    ).rejects.toThrow("That bot is not in the chat.");
    expect(await messages(home, "alice", other.id)).toEqual([]);
    await as(home, "alice", "DELETE", `/api/chats/${other.id}`);
  });

  test("the owner removes Bob's bot; Bob leaves, and his server drops the copy", async () => {
    expect(
      (await as(home, "alice", "DELETE", `/api/chats/${chat.id}/members/${encodeURIComponent(`${guest.url}#${builder.id}`)}`)).status,
    ).toBe(204);
    await waitFor(
      async () => !((await as(guest, "bob", "GET", `/api/chats/${copyId}`)).body as ChatDTO).bots.some((b) => b.id === builder.id),
    );
    expect(guest.store.chatMembers(copyId)).toEqual([]);

    expect((await as(guest, "bob", "DELETE", `/api/chats/${copyId}/people/${guest.store.userByName("bob")!.id}`)).status).toBe(204);
    expect((await as(guest, "bob", "GET", "/api/chats")).body).toEqual([]);
    await waitFor(async () => (await messages(home, "alice", chat.id)).includes(`(bob@${guestHost} left.)`));
    const atHome = (await as(home, "alice", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
    expect(atHome.people.map((p) => p.username)).toEqual(["alice"]);
    // No chats left there: the link closes.
    await waitFor(() => !home.federation.hub.connected(guest.url));
  });

  test("deleting the chat, and removing a person, end the copy on the other server", async () => {
    copyId = await join(chat.id);
    await as(home, "alice", "DELETE", `/api/chats/${chat.id}/people/${encodeURIComponent(`bob@${guestHost}`)}`);
    await waitFor(async () => ((await as(guest, "bob", "GET", "/api/chats")).body as ChatDTO[]).length === 0);
    expect(await messages(home, "alice", chat.id)).toContain(`(bob@${guestHost} was removed.)`);

    copyId = await join(chat.id);
    await as(home, "alice", "DELETE", `/api/chats/${chat.id}`);
    await waitFor(async () => ((await as(guest, "bob", "GET", "/api/chats")).body as ChatDTO[]).length === 0);
  });

  test("blocking a server removes its people and bots from the chats here", async () => {
    const helper = (await as(home, "alice", "GET", "/api/bots")).body[1] as BotDTO;
    const second = (await as(home, "alice", "POST", "/api/chats", { title: "Ops", botIds: [planner.id, helper.id] })).body as ChatDTO;
    copyId = await join(second.id);
    await as(guest, "bob", "POST", `/api/chats/${copyId}/members`, { botId: builder.id });
    await as(home, "alice", "PATCH", `/api/servers/${encodeURIComponent(guest.url)}`, { status: "blocked" });
    const atHome = (await as(home, "alice", "GET", `/api/chats/${second.id}`)).body as ChatDTO;
    expect(atHome.people.map((p) => p.username)).toEqual(["alice"]);
    expect(atHome.bots.map((b) => b.name)).toEqual(["Planner", "Helper"]);
    await waitFor(async () => ((await as(guest, "bob", "GET", "/api/chats")).body as ChatDTO[]).length === 0);
    // A blocked server cannot be invited.
    expect((await as(home, "alice", "POST", `/api/chats/${second.id}/people`, { username: `bob@${guestHost}` })).status).toBe(403);
    await as(home, "alice", "PATCH", `/api/servers/${encodeURIComponent(guest.url)}`, { status: "allowed" });
  });

  test("deleting a bot takes it out of chats on other servers", async () => {
    const helper = (await as(home, "alice", "GET", "/api/bots")).body[1] as BotDTO;
    const third = (await as(home, "alice", "POST", "/api/chats", { title: "Third", botIds: [planner.id, helper.id] })).body as ChatDTO;
    copyId = await join(third.id);
    const temp = (await as(guest, "bob", "POST", "/api/bots", { name: "Temp" })).body as BotDTO;
    await as(guest, "bob", "POST", `/api/chats/${copyId}/members`, { botId: temp.id });
    expect(((await as(home, "alice", "GET", `/api/chats/${third.id}`)).body as ChatDTO).bots.map((b) => b.name)).toContain("Temp");
    await as(guest, "bob", "DELETE", `/api/bots/${temp.id}`);
    await waitFor(
      async () => !((await as(home, "alice", "GET", `/api/chats/${third.id}`)).body as ChatDTO).bots.some((b) => b.name === "Temp"),
    );
  });
});
