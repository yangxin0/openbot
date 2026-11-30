// End to end: two OpenBot servers, each with a real computer agent. Alice's
// chat lives on her server; Bob joins from his own server with his bot. Each
// bot works on its owner's computer; Bob can make Alice's bot act only with
// her approval, given on her server; tool work never leaves a bot's server.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import { hostOf } from "../src/server/federation/identity.ts";
import type { ApprovalDTO, BotDTO, ChatDTO, ChatMessageDTO, ComputerDTO, InvitationDTO, RemoteInvitationDTO } from "../src/shared/api.ts";

let home: App;
let guest: App;
let dir: string;
const sessions = new Map<string, string>();
const agents: Subprocess[] = [];
const guestEvents: { userId: string; event: any }[] = [];

async function start(name: string): Promise<App> {
  const app = await startApp({
    ...loadConfig({}),
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
    federation: "open",
    federationInsecure: true,
    serverName: name,
  });
  app.config.publicUrl = app.url;
  return app;
}

async function as(app: App, user: string, method: string, path: string, body?: unknown) {
  const key = `${app.url}|${user}`;
  if (!sessions.has(key)) sessions.set(key, app.store.createSession(app.store.createUser(user, "x", true).id, 3_600_000));
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie: `openbot_session=${sessions.get(key)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Pairs a real computer agent with an account on a server; its environment names the machine. */
async function computer(app: App, owner: string, name: string): Promise<ComputerDTO> {
  const { body } = await as(app, owner, "POST", "/api/pairing-codes", {});
  agents.push(
    Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", name, "--home", join(dir, `agent-${name}`)], {
      env: { ...process.env, OPENBOT_TEST_MARKER: name, SHELL: "/bin/sh" },
      stdout: "ignore",
      stderr: "ignore",
    }),
  );
  return waitFor(`${name} online`, async () =>
    ((await as(app, owner, "GET", "/api/computers")).body as ComputerDTO[]).find((c) => c.online),
  );
}

const replies = async (app: App, user: string, chatId: string) =>
  ((await as(app, user, "GET", `/api/chats/${chatId}/messages`)).body.messages as ChatMessageDTO[]).filter((m) => m.author.kind === "bot");

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-fed-")));
  home = await start("Alice's server");
  guest = await start("Bob's server");
  const toUser = guest.events.toUser.bind(guest.events);
  guest.events.toUser = (id, event) => {
    guestEvents.push({ userId: id, event });
    toUser(id, event);
  };
});

afterAll(async () => {
  for (const a of agents) a.kill("SIGTERM");
  await guest.stop();
  await home.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("two servers, two computers, one chat", async () => {
  const mac = await computer(home, "alice", "alice-mac");
  const vps = await computer(guest, "bob", "bob-vps");
  const mk = async (app: App, owner: string, name: string, c: ComputerDTO) =>
    (
      await as(app, owner, "POST", "/api/bots", {
        name,
        computerId: c.id,
        workspace: join(dir, `ws-${name}`),
        permissions: { shell: "allow" },
      })
    ).body as BotDTO;
  const planner = await mk(home, "alice", "Planner", mac);
  const helper = await mk(home, "alice", "Helper", mac);
  const builder = await mk(guest, "bob", "Builder", vps);

  // Alice invites bob@<his server>; Bob opens the link on his server and joins with his bot.
  const chat = (await as(home, "alice", "POST", "/api/chats", { title: "Release", botIds: [planner.id, helper.id] })).body as ChatDTO;
  const link = (await as(home, "alice", "POST", `/api/chats/${chat.id}/people`, { username: `bob@${hostOf(guest.url)}` }))
    .body as RemoteInvitationDTO;
  const opened = (await as(guest, "bob", "POST", "/api/invitations", { link: link.joinUrl })).body as InvitationDTO;
  const joined = await as(guest, "bob", "PATCH", `/api/invitations/${opened.id}`, { status: "accepted" });
  expect(joined.status).toBe(200);
  const copyId = joined.body.chatId as string;
  expect((await as(guest, "bob", "POST", `/api/chats/${copyId}/members`, { botId: builder.id })).status).toBe(201);

  // Bob directs his own bot: it runs on Bob's computer, no one is asked; only the reply travels.
  await as(guest, "bob", "POST", `/api/chats/${copyId}/messages`, { text: '@Builder /sh echo "built on $OPENBOT_TEST_MARKER"' });
  await waitFor("Builder's reply at home", async () => (await replies(home, "alice", chat.id)).find((m) => m.author.name === "Builder"));
  const builderThread = guest.store
    .messages(builder.id, { threadId: `chat:${copyId}` })
    .map((m) => m.content_json)
    .join("");
  expect(builderThread).toContain("built on bob-vps");

  // Bob asks Alice's bot: Alice approves on her server, and it runs on her computer.
  await as(guest, "bob", "POST", `/api/chats/${copyId}/messages`, { text: '@Planner /sh echo "planned on $OPENBOT_TEST_MARKER"' });
  const card = await waitFor("Alice's card", async () => ((await as(home, "alice", "GET", "/api/approvals")).body as ApprovalDTO[])[0]);
  expect(card).toMatchObject({ group: "others", botId: planner.id });
  expect(card.title).toContain(`bob@${hostOf(guest.url)} asks Planner to use shell`);
  expect((await as(guest, "bob", "GET", "/api/approvals")).body).toEqual([]);
  await waitFor("Bob seeing whose approval Planner waits for", async () =>
    ((await as(guest, "bob", "GET", `/api/chats/${copyId}`)).body as ChatDTO).bots.find(
      (b) => b.name === "Planner" && b.state === "waiting_approval" && b.waitingFor === `alice@${hostOf(home.url)}`,
    ),
  );
  await as(home, "alice", "PATCH", `/api/approvals/${card.id}`, { decision: "allow" });
  await waitFor("Planner's reply on Bob's server", async () =>
    (await replies(guest, "bob", copyId)).find((m) => m.author.name === "Planner"),
  );
  const plannerThread = home.store
    .messages(planner.id, { threadId: `chat:${chat.id}` })
    .map((m) => m.content_json)
    .join("");
  expect(plannerThread).toContain("planned on alice-mac");

  // Bob's server got replies, but none of Planner's tool work, and Alice's server has no thread for Builder.
  const bobId = guest.store.userByName("bob")!.id;
  const toBob = guestEvents.filter((e) => e.userId === bobId);
  expect(toBob.some((e) => e.event.type === "chat.message" && e.event.message.author.name === "Planner")).toBe(true);
  expect(toBob.filter((e) => ["tool.output", "approval"].includes(e.event.type)).every((e) => e.event.botId === builder.id)).toBe(true);
  expect(home.store.messages(builder.id, { threadId: `chat:${chat.id}` })).toEqual([]);
}, 60_000);
