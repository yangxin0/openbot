// End to end: two accounts, each with a real computer agent, in one group
// chat. Each bot works on its owner's computer; bob can ask alice's bot to
// act only with alice's approval; bob never sees alice's bot's tool work.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ApprovalDTO, BotDTO, ChatDTO, ChatMessageDTO, ComputerDTO, InvitationDTO } from "../src/shared/api.ts";

let app: App;
let dir: string;
const sessions: Record<string, string> = {};
const agents: Subprocess[] = [];
const events: { userId: string; event: any }[] = [];

async function as(name: string, method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie: `openbot_session=${sessions[name]}` },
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

/** Pairs a real computer agent for an account; its environment names the machine. */
async function computer(owner: string, name: string): Promise<ComputerDTO> {
  const { body } = await as(owner, "POST", "/api/pairing-codes", {});
  agents.push(
    Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", name, "--home", join(dir, `agent-${name}`)], {
      env: { ...process.env, OPENBOT_TEST_MARKER: name, SHELL: "/bin/sh" },
      stdout: "ignore",
      stderr: "ignore",
    }),
  );
  return waitFor(`${name} online`, async () => ((await as(owner, "GET", "/api/computers")).body as ComputerDTO[]).find((c) => c.online));
}

const replies = async (chatId: string) =>
  ((await as("alice", "GET", `/api/chats/${chatId}/messages`)).body.messages as ChatMessageDTO[]).filter((m) => m.author.kind === "bot");

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-shared-")));
  app = await startApp({
    ...loadConfig({}),
    host: "127.0.0.1",
    port: 0,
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
});

afterAll(async () => {
  for (const a of agents) a.kill("SIGTERM");
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("two accounts, two computers, one chat", async () => {
  const mac = await computer("alice", "alice-mac");
  const vps = await computer("bob", "bob-vps");
  const mk = async (owner: string, name: string, c: ComputerDTO) =>
    (await as(owner, "POST", "/api/bots", { name, computerId: c.id, workspace: join(dir, `ws-${name}`), permissions: { shell: "allow" } }))
      .body as BotDTO;
  const planner = await mk("alice", "Planner", mac);
  const helper = await mk("alice", "Helper", mac);
  const builder = await mk("bob", "Builder", vps);

  const chat = (await as("alice", "POST", "/api/chats", { title: "Release", botIds: [planner.id, helper.id] })).body as ChatDTO;
  const inv = (await as("alice", "POST", `/api/chats/${chat.id}/people`, { username: "bob" })).body as InvitationDTO;
  expect((await as("bob", "PATCH", `/api/invitations/${inv.id}`, { status: "accepted" })).status).toBe(200);
  expect((await as("bob", "POST", `/api/chats/${chat.id}/members`, { botId: builder.id })).status).toBe(201);

  // Bob directs his own bot: it runs on bob's computer, no one is asked.
  await as("bob", "POST", `/api/chats/${chat.id}/messages`, { text: '@Builder /sh echo "built on $OPENBOT_TEST_MARKER"' });
  await waitFor("Builder's reply", async () => (await replies(chat.id)).find((m) => m.author.botId === builder.id));
  const builderThread = app.store
    .messages(builder.id, { threadId: `chat:${chat.id}` })
    .map((m) => m.content_json)
    .join("");
  expect(builderThread).toContain("built on bob-vps");

  // Bob asks alice's bot: alice approves, and it runs on alice's computer.
  await as("bob", "POST", `/api/chats/${chat.id}/messages`, { text: '@Planner /sh echo "planned on $OPENBOT_TEST_MARKER"' });
  const card = await waitFor("alice's card", async () => ((await as("alice", "GET", "/api/approvals")).body as ApprovalDTO[])[0]);
  expect(card).toMatchObject({ group: "others", botId: planner.id });
  expect(card.title).toContain("bob asks Planner to use shell");
  expect((await as("bob", "GET", "/api/approvals")).body).toEqual([]);
  const bobView = (await as("bob", "GET", `/api/chats/${chat.id}`)).body as ChatDTO;
  expect(bobView.bots.find((b) => b.id === planner.id)).toMatchObject({ waitingFor: "alice", mine: false, ownerName: "alice" });
  await as("alice", "PATCH", `/api/approvals/${card.id}`, { decision: "allow" });
  await waitFor("Planner's reply", async () => (await replies(chat.id)).find((m) => m.author.botId === planner.id));
  const plannerThread = app.store
    .messages(planner.id, { threadId: `chat:${chat.id}` })
    .map((m) => m.content_json)
    .join("");
  expect(plannerThread).toContain("planned on alice-mac");

  // Bob saw the replies, but none of Planner's tool work.
  const bobId = app.store.userByName("bob")!.id;
  const toBob = events.filter((e) => e.userId === bobId);
  expect(toBob.some((e) => e.event.type === "chat.message" && e.event.message.author.botId === planner.id)).toBe(true);
  expect(
    toBob.some(
      (e) => e.event.botId === planner.id && ["tool.output", "delta", "approval", "message", "inbox", "bot.state"].includes(e.event.type),
    ),
  ).toBe(false);
  expect((await as("bob", "GET", `/api/bots/${planner.id}/threads`)).status).toBe(404);
}, 60_000);
