// Channels: the framework with the fake (test) channel. Linking with codes,
// the sender allowlist, threads per conversation, replies, approval buttons
// that only the owner may press, photos, status, and write-only credentials.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import type { FakeAdapter } from "../src/server/channels/fake.ts";
import { loadConfig } from "../src/server/config.ts";
import { Store } from "../src/server/db.ts";
import { keyId, newKey, rotateKey, Vault, type VaultKeys } from "../src/server/vault.ts";
import type { BotDTO, ChannelDTO, ThreadDTO } from "../src/shared/api.ts";
import { chatOf } from "./fixtures/messages.ts";

/** A real picture (one pixel): pi omits one it cannot decode. */
const ONE_PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

let app: App;
let cookie = "";
let bot: BotDTO;
let channel: ChannelDTO;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return { status: res.status, text, body: text ? JSON.parse(text) : null };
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

const fake = () => app.channels.adapter(channel.id) as FakeAdapter;
const conv = { externalId: "chat-1", title: "Alice and the bot", reply: { chat: 1 } };
const alice = { externalId: "u-alice", label: "@alice" };
const guest = { externalId: "u-guest", label: "@guest" };
const memories = () => app.store.memories(bot.id).map((m) => m.text);

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  bot = (await api("POST", "/api/bots", { name: "Pal" })).body;
});

afterAll(() => app.stop());

describe("channels", () => {
  test("a channel is created with write-only credentials and connects", async () => {
    expect((await api("GET", "/api/channel-kinds")).body).toContainEqual({ kind: "fake", label: "Test channel" });
    expect((await api("POST", `/api/bots/${bot.id}/channels`, { kind: "carrier-pigeon", name: "x", credentials: {} })).status).toBe(400);
    const res = await api("POST", `/api/bots/${bot.id}/channels`, {
      kind: "fake",
      name: "Phone",
      credentials: { token: "secret-token-42" },
    });
    expect(res.status).toBe(201);
    channel = res.body;
    expect(res.text).not.toContain("secret-token-42");
    expect(Buffer.from(app.store.channel(channel.id)!.ciphertext).toString()).not.toContain("secret-token-42");
    await waitFor(async () => (await api("GET", `/api/channels/${channel.id}`)).body.status === "connected");
    expect(channel).toMatchObject({ kind: "fake", name: "Phone", enabled: true, senders: [] });
  });

  test("strangers are ignored without an answer", async () => {
    fake().inject({ conversation: conv, sender: alice, text: "hello?" });
    await Bun.sleep(50);
    expect(fake().sent).toEqual([]);
    expect(app.store.inbox(bot.id)).toEqual([]);
  });

  test("the owner links their account with a one-time code", async () => {
    const link = (await api("POST", `/api/channels/${channel.id}/link-codes`, { role: "owner" })).body;
    expect(link.code).toMatch(/^OB-[A-Z0-9]{8}$/);
    expect(link.hint).toBe(`Send ${link.code}`);
    fake().inject({ conversation: conv, sender: alice, text: `/start ${link.code.toLowerCase()}` });
    expect(fake().sent.at(-1)).toEqual({ conversation: "chat-1", text: "Linked. You can talk to Pal here." });
    expect((await api("GET", `/api/channels/${channel.id}/senders`)).body).toEqual([
      { externalId: "u-alice", label: "@alice", isOwner: true },
    ]);
    // A code works once.
    fake().inject({ conversation: conv, sender: guest, text: link.code });
    expect((await api("GET", `/api/channels/${channel.id}/senders`)).body).toHaveLength(1);
  });

  test("the owner's messages are a thread of the bot; replies go back", async () => {
    fake().inject({ conversation: conv, sender: alice, text: "/remember from the channel" });
    await waitFor(() => memories().includes("from the channel"));
    await app.runner.idle(bot.id);
    expect(fake().sent.at(-1)?.conversation).toBe("chat-1");
    const threads = (await api("GET", `/api/bots/${bot.id}/threads`)).body as ThreadDTO[];
    const t = threads.find((x) => x.kind === "channel")!;
    expect(t.title).toBe("Test channel: Alice and the bot");
    const input = chatOf(app.store, bot.id, t.id)[0]!.content;
    expect(input[1].text).toBe('[Test channel "Alice and the bot"]\n@alice (your user): /remember from the channel');
  });

  test("a guest's request waits for the owner, who answers with a button", async () => {
    const link = (await api("POST", `/api/channels/${channel.id}/link-codes`, { role: "guest" })).body;
    fake().inject({ conversation: conv, sender: guest, text: link.code });
    expect(fake().sent.at(-1)?.text).toBe("Linked. Pal will answer you here; owner approves anything it does for you.");
    fake().inject({ conversation: conv, sender: guest, text: "/remember guest wish" });
    const prompt = await waitFor(() => fake().prompts.at(-1));
    expect(prompt.conversation).toBe("chat-1");
    expect(prompt.prompt).toMatchObject({
      title: "@guest on Test channel asks Pal to use memory_save: guest wish",
      decisions: ["allow", "run", "always", "deny"],
    });
    // Only the owner's linked account may answer.
    expect(fake().press(prompt.prompt.id, "allow", guest)).toBe(false);
    expect(fake().press(prompt.prompt.id, "deny", alice)).toBe(true);
    await app.runner.idle(bot.id);
    expect(memories()).not.toContain("guest wish");
    expect(fake().resolved.at(-1)).toEqual({ approvalId: prompt.prompt.id, status: "denied" });
  });

  test("photos reach the model as images", async () => {
    fake().inject({ conversation: conv, sender: alice, text: "look", images: [{ mediaType: "image/png", data: ONE_PIXEL }] });
    const stored = () =>
      (app.store.db.query("SELECT content_json FROM messages WHERE thread_id LIKE 'ext:%'").all() as { content_json: string }[])
        .map((r) => r.content_json)
        .join("\n");
    await waitFor(() => stored().includes('"type":"image"') && stored().includes(ONE_PIXEL));
    await app.runner.idle(bot.id);
  });

  test("a disabled channel stops; others cannot see it; deleting removes it", async () => {
    await api("PATCH", `/api/channels/${channel.id}`, { enabled: false });
    expect(app.channels.adapter(channel.id)).toBeUndefined();
    expect((await api("GET", `/api/channels/${channel.id}`)).body.status).toBe("stopped");
    await api("PATCH", `/api/channels/${channel.id}`, { enabled: true });
    await waitFor(async () => (await api("GET", `/api/channels/${channel.id}`)).body.status === "connected");

    const saved = cookie;
    cookie = `openbot_session=${app.store.createSession(app.store.createUser("mallory", "x", false).id, 60_000)}`;
    expect((await api("GET", `/api/channels/${channel.id}`)).status).toBe(404);
    expect((await api("GET", `/api/bots/${bot.id}/channels`)).status).toBe(404);
    cookie = saved;

    expect((await api("DELETE", `/api/channels/${channel.id}/senders/u-guest`)).status).toBe(204);
    expect((await api("DELETE", `/api/channels/${channel.id}`)).status).toBe(204);
    expect(app.channels.adapter(channel.id)).toBeUndefined();
  });

  test("key rotation re-encrypts channel credentials", () => {
    const store = new Store(":memory:");
    const key = newKey();
    const keys: VaultKeys = { current: { key, id: keyId(key) }, next: null, source: "env", file: null };
    const user = store.createUser("u", "x", true);
    const b = store.createBot({
      user_id: user.id,
      name: "B",
      color: "#000",
      instructions: "",
      model: "m",
      effort: "high",
      computer_id: null,
      workspace: "~",
      perm_shell: "ask",
      perm_write: "ask",
    });
    store.createChannel({
      id: "chn_1",
      bot_id: b.id,
      kind: "fake",
      name: "x",
      settings_json: "{}",
      enabled: 1,
      ...new Vault(keys).seal("chn_1", { token: "t1" }),
    });
    const fresh = newKey();
    rotateKey(store, keys, { OPENBOT_VAULT_NEW_KEY: fresh.toString("base64") });
    const after: VaultKeys = { current: { key: fresh, id: keyId(fresh) }, next: null, source: "env", file: null };
    expect(new Vault(after).open(store.channel("chn_1")!)).toEqual({ token: "t1" });
    store.close();
  });
});
