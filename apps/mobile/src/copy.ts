// The phone app's copy of your chats (src/client/history.ts says what it holds), in SQLite: one database
// per server, so two servers' chats never mix. Its keys sort as text, as IndexedDB's do; a write is one
// transaction, all of it or nothing. A copy that cannot be opened reads as empty and keeps nothing.

import * as SQLite from "expo-sqlite";
import {
  type CopyStore,
  type CopyWrite,
  chatKeys,
  KEEP,
  messageKey,
  type PictureStore,
  type SavedPicture,
} from "../../../src/client/history.ts";
import { currentServer } from "./servers.ts";

/** Version 1: the first. A copy of another version is emptied and filled again from the server. */
const VERSION = 1;
const opened = new Map<string, Promise<SQLite.SQLiteDatabase | null>>();

async function open(origin: string): Promise<SQLite.SQLiteDatabase | null> {
  try {
    const db = await SQLite.openDatabaseAsync(`copy-${origin.replace(/[^A-Za-z0-9]/g, "_")}.db`);
    const at = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
    if (at?.user_version !== VERSION)
      await db.execAsync(`
        DROP TABLE IF EXISTS lists; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS pictures;
        CREATE TABLE lists (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
        CREATE TABLE messages (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
        CREATE TABLE pictures (key TEXT PRIMARY KEY NOT NULL, type TEXT NOT NULL, bytes BLOB NOT NULL);
        PRAGMA user_version = ${VERSION};
      `);
    return db;
  } catch {
    return null;
  }
}

/** The current server's copy. */
function db(): Promise<SQLite.SQLiteDatabase | null> {
  const server = currentServer();
  if (!server) return Promise.resolve(null);
  let d = opened.get(server.origin);
  if (!d) {
    d = open(server.origin);
    opened.set(server.origin, d);
  }
  return d;
}

/** Runs `fn` on the copy; what fails or finds no copy gives `none`. */
async function use<T>(none: T, fn: (d: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  const d = await db();
  if (!d) return none;
  try {
    return await fn(d);
  } catch {
    return none;
  }
}

const IN_CHAT = "key >= ? AND key < ?";
const range = (list: string, beforeId?: number) => {
  const { from, to } = chatKeys(list, beforeId);
  return [from, to];
};

export const sqliteCopy: CopyStore = {
  get: <T>(key: string) =>
    use(undefined as T | undefined, async (d) => {
      const row = await d.getFirstAsync<{ value: string }>("SELECT value FROM lists WHERE key = ?", key);
      return row ? (JSON.parse(row.value) as T) : undefined;
    }),
  keys: () =>
    use([] as string[], async (d) => (await d.getAllAsync<{ key: string }>("SELECT key FROM lists ORDER BY key")).map((r) => r.key)),
  all: () =>
    use(new Map<string, unknown>(), async (d) => {
      const rows = await d.getAllAsync<{ key: string; value: string }>("SELECT key, value FROM lists ORDER BY key");
      return new Map(rows.map((r) => [r.key, JSON.parse(r.value)]));
    }),
  messages: <T extends { id: number }>(list: string) =>
    use({ messages: [] as T[], more: false }, async (d) => {
      const rows = await d.getAllAsync<{ value: string }>(
        `SELECT value FROM messages WHERE ${IN_CHAT} ORDER BY key DESC LIMIT ?`,
        ...range(list),
        KEEP + 1,
      );
      return {
        messages: rows
          .slice(0, KEEP)
          .reverse()
          .map((r) => JSON.parse(r.value) as T),
        more: rows.length > KEEP,
      };
    }),
  write: (w: CopyWrite) =>
    use(false, async (d) => {
      await d.withExclusiveTransactionAsync(async (tx) => {
        for (const list of w.emptied ?? []) await tx.runAsync(`DELETE FROM messages WHERE ${IN_CHAT}`, ...range(list));
        for (const [list, beforeId] of w.trimmed ?? [])
          await tx.runAsync(`DELETE FROM messages WHERE ${IN_CHAT}`, ...range(list, beforeId));
        for (const [list, m] of w.messages ?? [])
          await tx.runAsync("INSERT OR REPLACE INTO messages (key, value) VALUES (?, ?)", messageKey(list, m.id), JSON.stringify(m));
        for (const [key, value] of w.lists ?? [])
          await tx.runAsync("INSERT OR REPLACE INTO lists (key, value) VALUES (?, ?)", key, JSON.stringify(value));
        for (const key of w.gone ?? []) await tx.runAsync("DELETE FROM lists WHERE key = ?", key);
      });
      return true;
    }),
  clear: () =>
    use(undefined, async (d) => {
      await d.execAsync("DELETE FROM lists; DELETE FROM messages; DELETE FROM pictures;");
    }),
};

export const sqlitePictures: PictureStore = {
  get: (key: string) =>
    use(undefined as SavedPicture | undefined, async (d) => {
      const row = await d.getFirstAsync<{ type: string; bytes: Uint8Array }>("SELECT type, bytes FROM pictures WHERE key = ?", key);
      if (!row) return undefined;
      const bytes = row.bytes.buffer.slice(row.bytes.byteOffset, row.bytes.byteOffset + row.bytes.byteLength) as ArrayBuffer;
      return { type: row.type, bytes };
    }),
  put: (key: string, value: SavedPicture) =>
    use(undefined, async (d) => {
      await d.runAsync("INSERT OR REPLACE INTO pictures (key, type, bytes) VALUES (?, ?, ?)", key, value.type, new Uint8Array(value.bytes));
    }),
  deleteBefore: (list: string, messageId?: number) =>
    use(undefined, async (d) => {
      await d.runAsync(`DELETE FROM pictures WHERE ${IN_CHAT}`, ...range(list, messageId));
    }),
  keys: () => use([] as string[], async (d) => (await d.getAllAsync<{ key: string }>("SELECT key FROM pictures")).map((r) => r.key)),
  delete: (key: string) =>
    use(undefined, async (d) => {
      await d.runAsync("DELETE FROM pictures WHERE key = ?", key);
    }),
};
