// The web app's copy of your chats, in IndexedDB (src/client/history.ts says what it holds). Each
// server's app has its own storage: its origin; the desktop app gives each server its own profile.

import { type CopyStore, type CopyWrite, chatKeys, KEEP, messageKey, type PictureStore, type SavedPicture } from "../client/history.ts";

const DB_NAME = "openbot-history";
const STORE = "lists";
const MESSAGES = "messages";
const PICTURES = "pictures";

const chatRange = (list: string, beforeId?: number) => {
  const { from, to } = chatKeys(list, beforeId);
  return IDBKeyRange.bound(from, to, false, true);
};

let opening: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    // Private windows and old WebViews may have no IndexedDB: the app then works without a copy.
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      // Version 4: messages are pi's (PLAN 157). A copy kept in the old format goes whole, and the app
      // gets everything fresh from the server; nothing of it is read again.
      const req = indexedDB.open(DB_NAME, 4);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const name of [...d.objectStoreNames]) d.deleteObjectStore(name);
        for (const name of [STORE, MESSAGES, PICTURES]) d.createObjectStore(name);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>, name = STORE): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise<T | undefined>((resolve) => {
        if (!d) return resolve(undefined);
        try {
          const req = fn(d.transaction(name, mode).objectStore(name));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

export const idbCopy: CopyStore = {
  get: <T>(key: string) => run<T>("readonly", (s) => s.get(key) as IDBRequest<T>),
  keys: async () => ((await run("readonly", (s) => s.getAllKeys())) ?? []).map(String),

  async all(): Promise<Map<string, unknown>> {
    const d = await db();
    return new Promise((resolve) => {
      const out = new Map<string, unknown>();
      if (!d) return resolve(out);
      try {
        const walk = d.transaction(STORE).objectStore(STORE).openCursor();
        walk.onsuccess = () => {
          const at = walk.result;
          if (!at) return resolve(out);
          out.set(String(at.key), at.value);
          at.continue();
        };
        walk.onerror = () => resolve(out);
      } catch {
        resolve(out);
      }
    });
  },

  async messages<T extends { id: number }>(list: string): Promise<{ messages: T[]; more: boolean }> {
    const d = await db();
    return new Promise((resolve) => {
      const found: T[] = [];
      if (!d) return resolve({ messages: found, more: false });
      const done = (more: boolean) => resolve({ messages: found.reverse(), more });
      try {
        const walk = d.transaction(MESSAGES).objectStore(MESSAGES).openCursor(chatRange(list), "prev");
        walk.onsuccess = () => {
          const at = walk.result;
          if (!at) return done(false);
          if (found.length === KEEP) return done(true);
          found.push(at.value as T);
          at.continue();
        };
        walk.onerror = () => done(false);
      } catch {
        done(false);
      }
    });
  },

  async write(w: CopyWrite): Promise<boolean> {
    const d = await db();
    return new Promise((resolve) => {
      if (!d) return resolve(false);
      try {
        const tx = d.transaction([STORE, MESSAGES], "readwrite");
        const lists = tx.objectStore(STORE);
        const messages = tx.objectStore(MESSAGES);
        for (const list of w.emptied ?? []) messages.delete(chatRange(list));
        for (const [list, beforeId] of w.trimmed ?? []) messages.delete(chatRange(list, beforeId));
        for (const [list, m] of w.messages ?? []) messages.put(m, messageKey(list, m.id));
        for (const [key, value] of w.lists ?? []) lists.put(value, key);
        for (const key of w.gone ?? []) lists.delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  },

  clear: () =>
    Promise.all([
      run("readwrite", (s) => s.clear()),
      run("readwrite", (s) => s.clear(), MESSAGES),
      run("readwrite", (s) => s.clear(), PICTURES),
    ]),
};

export const idbPictures: PictureStore = {
  get: (key: string) => run<SavedPicture>("readonly", (s) => s.get(key) as IDBRequest<SavedPicture>, PICTURES),
  put: (key: string, value: SavedPicture) => run("readwrite", (s) => s.put(value, key), PICTURES),
  deleteBefore: (list: string, messageId?: number) => run("readwrite", (s) => s.delete(chatRange(list, messageId)), PICTURES),
  keys: async () => ((await run("readonly", (s) => s.getAllKeys(), PICTURES)) ?? []).map(String),
  delete: (key: string) => run("readwrite", (s) => s.delete(key), PICTURES),
};
