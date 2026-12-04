// Chat history kept on this device (IndexedDB), so the app starts and opens
// chats at once and only asks the server for newer messages. Each server's app
// has its own storage (its origin; the desktop app gives each server its own
// profile). Everything here is a copy: the server keeps the conversations, and
// signing out deletes the copy.

const DB_NAME = "openbot-history";
const STORE = "lists";

let opening: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    // Private windows and old WebViews may have no IndexedDB: the app then works without a copy.
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise<T | undefined>((resolve) => {
        if (!d) return resolve(undefined);
        try {
          const req = fn(d.transaction(STORE, mode).objectStore(STORE));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

export const history = {
  get: <T>(key: string) => run<T>("readonly", (s) => s.get(key) as IDBRequest<T>),
  put: (key: string, value: unknown) => run("readwrite", (s) => s.put(value, key)),
  delete: (key: string) => run("readwrite", (s) => s.delete(key)),
  keys: async () => ((await run("readonly", (s) => s.getAllKeys())) ?? []).map(String),
  clear: () => run("readwrite", (s) => s.clear()),
};

const pending = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Saves a little later, so a burst of messages is written once. `value` is
 * read when saving; undefined skips the write (signed out meanwhile).
 */
export function saveSoon(key: string, value: () => unknown) {
  clearTimeout(pending.get(key));
  pending.set(
    key,
    setTimeout(() => {
      pending.delete(key);
      const v = value();
      if (v !== undefined) void history.put(key, v);
    }, 400),
  );
}

/** Drops writes that have not happened yet (signing out). */
export function cancelSaves() {
  for (const t of pending.values()) clearTimeout(t);
  pending.clear();
}

/** A saved message list: at most this many of the newest messages are kept per chat. */
export const KEEP = 500;

export interface SavedList<T> {
  messages: T[];
  /** Older messages exist on the server. */
  hasMore: boolean;
  /** The newest message fetched from the server with nothing missing before it (sync.ts). */
  upTo?: number;
}

export function savedList<T>(messages: T[], hasMore: boolean, upTo?: number): SavedList<T> {
  return messages.length > KEEP ? { messages: messages.slice(-KEEP), hasMore: true, upTo } : { messages, hasMore, upTo };
}
