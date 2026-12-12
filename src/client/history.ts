// The copy this device keeps, and what the screen shows: the app starts and opens chats from it
// without waiting for the network (the canvas's "Messages on every device" board). The server keeps
// the conversations; signing out deletes the copy. Each app keeps it its own way (platform.ts): the
// web app in IndexedDB (src/web/idb-copy.ts), the phone app in SQLite; this file says what it holds.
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
// for are saved in one go, so the copy never says it is further than it is.

import { platform } from "./platform.ts";

/** Message ids as text that sorts like the numbers. */
const padded = (id: number) => String(id).padStart(15, "0");

/** A chat's messages are the records from `<list>|` on; this is one message's key. */
export const messageKey = (list: string, id: number) => `${list}|${padded(id)}`;

/** The keys of a chat's records, of those before `beforeId` when it is given: from `from` up to, not with, `to`. */
export const chatKeys = (list: string, beforeId?: number) => ({
  from: `${list}|`,
  to: beforeId === undefined ? `${list}|￿` : messageKey(list, beforeId),
});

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

/** A picture of a message as this device keeps it. */
export interface SavedPicture {
  type: string;
  bytes: ArrayBuffer;
}

/** How an app keeps the lists and the messages. A storage that is not there reads as empty and writes nothing. */
export interface CopyStore {
  get<T>(key: string): Promise<T | undefined>;
  keys(): Promise<string[]>;
  /** Every small thing saved, by name. */
  all(): Promise<Map<string, unknown>>;
  /**
   * A chat's newest messages from the copy, oldest first, at most `KEEP`; `more`: the copy
   * holds older ones too (they are to be trimmed).
   */
  messages<T extends { id: number }>(list: string): Promise<{ messages: T[]; more: boolean }>;
  /** Saves what changed together, together. False when it could not be saved. */
  write(w: CopyWrite): Promise<boolean>;
  /** Everything: the lists, the messages and the pictures. */
  clear(): Promise<unknown>;
}

/** How an app keeps the pictures and files of messages, by key (`savedPictures.key`). */
export interface PictureStore {
  get(key: string): Promise<SavedPicture | undefined>;
  put(key: string, value: SavedPicture): Promise<unknown>;
  /** Deletes a chat's pictures of messages before `messageId` (all of them without one). */
  deleteBefore(list: string, messageId?: number): Promise<unknown>;
  keys(): Promise<string[]>;
  delete(key: string): Promise<unknown>;
}

export const history = {
  get: <T>(key: string) => platform().copy.get<T>(key),
  keys: () => platform().copy.keys(),
  all: () => platform().copy.all(),
  messages: <T extends { id: number }>(list: string) => platform().copy.messages<T>(list),
  write: (w: CopyWrite) => platform().copy.write(w),
  clear: () => platform().copy.clear(),
};

/**
 * Pictures and files of messages, kept once they were looked at. A key is the chat's list key,
 * the message and which of its pictures (a number) or files ("f" and a number), so they are
 * deleted with their messages.
 */
export const savedPictures = {
  key: (list: string, messageId: number, n: number | string) => `${list}|${padded(messageId)}|${n}`,
  get: (key: string) => platform().pictures.get(key),
  put: (key: string, value: SavedPicture) => platform().pictures.put(key, value),
  /** Deletes a chat's pictures of messages before `messageId` (all of them without one). */
  deleteBefore: (list: string, messageId?: number) => platform().pictures.deleteBefore(list, messageId),
  /** Deletes the pictures of every chat whose list key does not pass `keep`. */
  async prune(keep: (list: string) => boolean) {
    const pictures = platform().pictures;
    for (const key of await pictures.keys()) if (!keep(key.split("|").slice(0, -2).join("|"))) void pictures.delete(key);
  },
};
