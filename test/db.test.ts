import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAIN_THREAD, MIGRATIONS, SCHEMA_VERSION, Store } from "../src/server/db.ts";
import { userMessage } from "./fixtures/messages.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "openbot-db-"));
  dirs.push(dir);
  return join(dir, "openbot.db");
}

describe("migrations", () => {
  test("a new database gets the latest schema version", () => {
    const path = tempDb();
    new Store(path).close();
    const db = new Database(path);
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    db.close();
  });

  test("a database from before versioning keeps its data and gains threads", () => {
    const path = tempDb();
    // The first release created its tables without setting user_version.
    const old = new Database(path);
    old.exec(MIGRATIONS[0].sql);
    old.exec("INSERT INTO users (id, username, password_hash, is_admin, timezone, created_at) VALUES ('usr_1', 'old', 'x', 1, NULL, 1)");
    old.exec(
      "INSERT INTO bots (id, user_id, name, color, instructions, model, effort, workspace, created_at, updated_at) VALUES ('bot_1', 'usr_1', 'B', '#000', '', 'mock/scripted', 'high', '~/w', 1, 1)",
    );
    old.exec(`INSERT INTO messages (bot_id, role, content_json, created_at) VALUES ('bot_1', 'user', '[{"type":"text","text":"hi"}]', 1)`);
    old.close();

    const store = new Store(path);
    expect(store.bot("bot_1")?.name).toBe("B");
    // Its chat went with the move to pi's messages (version 30); a new one is in the main thread.
    expect(store.messages("bot_1")).toEqual([]);
    store.addMessage("bot_1", "user", userMessage("hi"));
    expect(store.messages("bot_1")[0]?.thread_id).toBe(MAIN_THREAD);
    store.close();
  });

  test("the move to pi's messages drops the old chats and keeps the rest", () => {
    const path = tempDb();
    const old = new Database(path);
    for (const m of MIGRATIONS.filter((m) => m.version < 30)) old.exec(m.sql);
    // Written by the version before: a chat in Anthropic's format and a memory.
    old.exec("INSERT INTO users (id, username, password_hash, is_admin, timezone, created_at) VALUES ('usr_1', 'old', 'x', 1, NULL, 1)");
    old.exec(
      "INSERT INTO bots (id, user_id, name, color, instructions, model, effort, workspace, created_at, updated_at) VALUES ('bot_1', 'usr_1', 'B', '#000', '', 'mock/scripted', 'high', '~/w', 1, 1)",
    );
    old.exec(
      `INSERT INTO messages (bot_id, role, content_json, created_at) VALUES ('bot_1', 'user', '[{"type":"tool_result","tool_use_id":"t"}]', 1)`,
    );
    old.exec("INSERT INTO memories (id, bot_id, text, created_at) VALUES ('mem_1', 'bot_1', 'likes tea', 1)");
    old.exec("PRAGMA user_version = 29");
    old.close();

    const store = new Store(path);
    expect(store.messages("bot_1")).toEqual([]);
    expect(store.memories("bot_1").map((m) => m.text)).toEqual(["likes tea"]);
    // Ids go on counting: a read mark never points past a new message.
    const row = store.addMessage("bot_1", "user", userMessage("new"));
    expect(row.id).toBeGreaterThan(1);
    store.close();
  });

  test("group chats and chats across servers are dropped with their threads", () => {
    const path = tempDb();
    const old = new Database(path);
    for (const m of MIGRATIONS.filter((m) => m.version <= 20)) old.exec(m.sql);
    old.exec("PRAGMA user_version = 20");
    old.exec("INSERT INTO users (id, username, password_hash, is_admin, timezone, created_at) VALUES ('usr_1', 'old', 'x', 1, NULL, 1)");
    old.exec(
      "INSERT INTO bots (id, user_id, name, color, instructions, model, effort, workspace, created_at, updated_at) VALUES ('bot_1', 'usr_1', 'B', '#000', '', 'mock/scripted', 'high', '~/w', 1, 1)",
    );
    old.exec(
      "INSERT INTO chats (id, user_id, title, lead_bot_id, created_at, updated_at) VALUES ('chat_1', 'usr_1', 'Plans', 'bot_1', 1, 1)",
    );
    old.exec("INSERT INTO chat_members (chat_id, bot_id, added_at) VALUES ('chat_1', 'bot_1', 1)");
    const text = `'[{"type":"text","text":"hi"}]'`;
    old.exec(`INSERT INTO messages (bot_id, role, content_json, created_at, thread_id) VALUES ('bot_1', 'user', ${text}, 1, 'main')`);
    old.exec(
      `INSERT INTO messages (bot_id, role, content_json, created_at, thread_id) VALUES ('bot_1', 'user', ${text}, 1, 'chat:chat_1')`,
    );
    old.exec("INSERT INTO settings (key, value, updated_at) VALUES ('federation', 'open', 1)");
    old.close();

    new Store(path).close();
    const db = new Database(path);
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables.filter((t) => /^chat|federated|invitation/.test(t))).toEqual([]);
    // The chats themselves went later, with the move to pi's messages (version 30).
    expect(db.query("SELECT thread_id FROM messages").all()).toEqual([]);
    expect(db.query("SELECT * FROM settings WHERE key = 'federation'").get()).toBeNull();
    db.close();
  });

  test("a database from a newer OpenBot is refused", () => {
    const path = tempDb();
    const db = new Database(path);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    expect(() => new Store(path)).toThrow("newer than this OpenBot");
  });
});

describe("threads", () => {
  test("messages and inbox items are kept per thread", () => {
    const store = new Store(":memory:");
    const user = store.createUser("u", "x", true);
    const bot = store.createBot({
      user_id: user.id,
      name: "B",
      color: "#000",
      instructions: "",
      model: "mock/scripted",
      effort: "high",
      computer_id: null,
      workspace: "~/w",
      perm_shell: "ask",
      perm_write: "ask",
    });
    store.addMessage(bot.id, "user", userMessage("main"));
    store.addMessage(bot.id, "user", userMessage("call"), undefined, "call:b1");
    expect(store.messages(bot.id).map((m) => JSON.parse(m.content_json).content[0].text)).toEqual(["main"]);
    expect(store.conversation(bot.id, "call:b1")).toHaveLength(1);
    expect(store.lastConversationMessage(bot.id, "call:b1")?.thread_id).toBe("call:b1");

    store.addInbox(bot.id, "a", {}, "call:b1");
    store.addInbox(bot.id, "b", {});
    expect(store.inbox(bot.id).map((i) => i.thread_id)).toEqual(["call:b1", MAIN_THREAD]);
    expect(store.inbox(bot.id, MAIN_THREAD).map((i) => i.text)).toEqual(["b"]);

    store.clearMessages(bot.id);
    expect(store.messages(bot.id)).toHaveLength(0);
    expect(store.messages(bot.id, { threadId: "call:b1" })).toHaveLength(1);
    store.close();
  });
});
