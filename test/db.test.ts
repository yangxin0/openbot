import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAIN_THREAD, MIGRATIONS, SCHEMA_VERSION, Store } from "../src/server/db.ts";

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
    const [m] = store.messages("bot_1");
    expect(m.thread_id).toBe(MAIN_THREAD);
    expect(JSON.parse(m.content_json)[0].text).toBe("hi");
    store.close();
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
    store.addMessage(bot.id, "user", [{ type: "text", text: "main" }]);
    store.addMessage(bot.id, "user", [{ type: "text", text: "group" }], undefined, "chat:c1");
    expect(store.messages(bot.id).map((m) => JSON.parse(m.content_json)[0].text)).toEqual(["main"]);
    expect(store.conversation(bot.id, "chat:c1")).toHaveLength(1);
    expect(store.lastConversationMessage(bot.id, "chat:c1")?.thread_id).toBe("chat:c1");

    store.addInbox(bot.id, "a", {}, "chat:c1");
    store.addInbox(bot.id, "b", {});
    expect(store.inbox(bot.id).map((i) => i.thread_id)).toEqual(["chat:c1", MAIN_THREAD]);
    expect(store.inbox(bot.id, MAIN_THREAD).map((i) => i.text)).toEqual(["b"]);

    store.clearMessages(bot.id);
    expect(store.messages(bot.id)).toHaveLength(0);
    expect(store.messages(bot.id, { threadId: "chat:c1" })).toHaveLength(1);
    store.close();
  });
});
