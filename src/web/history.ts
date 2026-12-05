// The copy this device keeps (IndexedDB), and what the screen shows: the app starts and opens
// chats from it without waiting for the network (the canvas's "Messages on every device"
// board). Each server's app has its own storage (its origin; the desktop app gives each server
// its own profile). The server keeps the conversations; signing out deletes the copy.
//
// Three stores:
// - `messages`: one record per message, added to and never written again whole. A chat with
//   500 messages used to be written in full for each new one.
// - `lists`: small things by name. "session" (who is signed in, their bots and computers, the
//   cards that wait), "have" (the number of the last change the copy stands for), and one
//   note per chat that has a copy (how far it is complete).
// - `pictures`: the pictures and files of messages that were looked at, which messages only
//   point to (shared/message-pictures.ts, shared/message-files.ts).
//
// What changes together is written together (`write`): the records and the number they stand
// for go in one transaction, so the copy never says it is further than it is.

const DB_NAME = "openbot-history";
const STORE = "lists";
const MESSAGES = "messages";
const PICTURES = "pictures";

/** Message ids as text that sorts like the numbers. */
const padded = (id: number) => String(id).padStart(15, "0");

/** A chat's messages are the records from `<list>|` on. */
const messageKey = (list: string, id: number) => `${list}|${padded(id)}`;
const chatRange = (list: string, beforeId?: number) =>
  IDBKeyRange.bound(`${list}|`, beforeId === undefined ? `${list}|￿` : messageKey(list, beforeId), false, true);

/** A chat as versions before the records kept it: every message in one value. */
interface OldList {
  messages: { id: number }[];
  hasMore: boolean;
  upTo?: number;
}

let opening: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    // Private windows and old WebViews may have no IndexedDB: the app then works without a copy.
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      const req = indexedDB.open(DB_NAME, 3);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const name of [STORE, MESSAGES, PICTURES]) if (!d.objectStoreNames.contains(name)) d.createObjectStore(name);
        // Chats saved whole become one record per message, once; nothing is asked for again.
        const tx = req.transaction;
        if (!tx) return;
        const lists = tx.objectStore(STORE);
        const messages = tx.objectStore(MESSAGES);
        const walk = lists.openCursor();
        walk.onsuccess = () => {
          const at = walk.result;
          if (!at) return;
          const old = at.value as Partial<OldList> | undefined;
          if (old && Array.isArray(old.messages)) {
            for (const m of old.messages) messages.put(m, messageKey(String(at.key), m.id));
            const note: ChatNote = { hasMore: old.hasMore === true, upTo: old.upTo };
            at.update(note);
          }
          at.continue();
        };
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

/** What this device knows of a chat it keeps: whether older messages exist, and how far the copy is complete. */
export interface ChatNote {
  /** Older messages exist on the server. */
  hasMore: boolean;
  /**
   * The newest message with nothing missing before it (sync.ts). None: a copy that does not
   * say (an older version's) may have holes.
   */
  upTo?: number;
}

/** At most this many of a chat's newest messages are read from the copy; older ones are dropped from it. */
export const KEEP = 500;

/** One write to the copy: everything in it is saved, or nothing. */
export interface CopyWrite {
  /** Chats whose messages are all deleted first (cleared, or replaced by the newest page). */
  emptied?: string[];
  /** Chats whose messages before this one are deleted. */
  trimmed?: [list: string, beforeId: number][];
  /** Messages added, each to its chat. */
  messages?: [list: string, message: { id: number }][];
  /** Small things by name: the session, the number, chats' notes. */
  lists?: [key: string, value: unknown][];
  /** Names deleted (a chat's note goes with its messages: put the chat in `emptied` too). */
  gone?: string[];
}

export const history = {
  get: <T>(key: string) => run<T>("readonly", (s) => s.get(key) as IDBRequest<T>),
  keys: async () => ((await run("readonly", (s) => s.getAllKeys())) ?? []).map(String),

  /** Every small thing saved, by name. */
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

  /**
   * A chat's newest messages from the copy, oldest first, at most `KEEP`; `more`: the copy
   * holds older ones too (they are to be trimmed).
   */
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

  /** Saves what changed together, together. False when it could not be saved. */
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

  /** Everything: the lists, the messages and the pictures. */
  clear: () =>
    Promise.all([
      run("readwrite", (s) => s.clear()),
      run("readwrite", (s) => s.clear(), MESSAGES),
      run("readwrite", (s) => s.clear(), PICTURES),
    ]),
};

/** A picture of a message as this device keeps it. */
export interface SavedPicture {
  type: string;
  bytes: ArrayBuffer;
}

/**
 * Pictures and files of messages, kept once they were looked at. A key is the chat's list key,
 * the message and which of its pictures (a number) or files ("f" and a number), so they are
 * deleted with their messages.
 */
export const savedPictures = {
  key: (list: string, messageId: number, n: number | string) => `${list}|${padded(messageId)}|${n}`,
  get: (key: string) => run<SavedPicture>("readonly", (s) => s.get(key) as IDBRequest<SavedPicture>, PICTURES),
  put: (key: string, value: SavedPicture) => run("readwrite", (s) => s.put(value, key), PICTURES),
  /** Deletes a chat's pictures of messages before `messageId` (all of them without one). */
  deleteBefore: (list: string, messageId?: number) => run("readwrite", (s) => s.delete(chatRange(list, messageId)), PICTURES),
  /** Deletes the pictures of every chat whose list key does not pass `keep`. */
  async prune(keep: (list: string) => boolean) {
    const keys = ((await run("readonly", (s) => s.getAllKeys(), PICTURES)) ?? []).map(String);
    for (const key of keys) if (!keep(key.split("|").slice(0, -2).join("|"))) void run("readwrite", (s) => s.delete(key), PICTURES);
  },
};
