// Bringing a chat's messages up to date with the server. Pure, so tests can import it.
//
// A chat remembers `upTo`: the newest message it fetched from the server with nothing
// missing before it. Messages that arrive live do not move it. While the live socket
// was away, messages were missed; one that arrived live before the chat caught up
// made "everything after the last one" skip them for good (test/chat-sync.test.ts).

import type { MessagePage } from "../shared/api.ts";

/** The newest messages fetched when a chat has no copy. */
export const PAGE = 150;
/** Messages asked for at a time when catching up. */
const CATCH_UP = 500;
/** Further behind than this, the newest page replaces the copy. */
const MAX_CATCH_UP = 2000;

export function mergeById<T extends { id: number }>(a: T[], b: T[]): T[] {
  if (!b.length) return a;
  const seen = new Set(a.map((m) => m.id));
  return [...a, ...b.filter((m) => !seen.has(m.id))].sort((x, y) => x.id - y.id);
}

export interface Synced<T> {
  /** A fresh newest page (no copy, a copy without `upTo`, or one too far behind). */
  replace?: T[];
  /** Messages newer than `upTo`. */
  fresh: T[];
  oldestId: number | null;
  hasMore: boolean;
  /** The newest message the server has now sent with nothing missing before it. */
  upTo: number;
}

/**
 * Brings a list up to date: without a copy, or without knowing how far it is
 * complete, the newest page; else the messages after `upTo`, a page at a time.
 */
export async function catchUp<T extends { id: number }>(
  have: T[] | undefined,
  upTo: number | undefined,
  get: (query: string) => Promise<MessagePage<T>>,
): Promise<Synced<T>> {
  const newest = async (): Promise<Synced<T>> => {
    const p = await get(`limit=${PAGE}`);
    return { replace: p.messages, fresh: [], oldestId: p.oldestId, hasMore: p.hasMore, upTo: p.messages.at(-1)?.id ?? 0 };
  };
  if (!have?.length || upTo === undefined) return newest();
  let after = upTo;
  const fresh: T[] = [];
  for (;;) {
    const p = await get(`after=${after}&limit=${CATCH_UP}`);
    fresh.push(...p.messages);
    if (p.messages.length) after = p.messages[p.messages.length - 1].id;
    if (!p.hasMore || !p.messages.length) return { fresh, oldestId: p.oldestId, hasMore: false, upTo: after };
    if (fresh.length >= MAX_CATCH_UP) return newest();
  }
}

/** Merges a catch-up into the list now shown (live messages may have arrived meanwhile). */
export function applySynced<T extends { id: number }>(cur: T[] | undefined, r: Synced<T>): { list: T[]; more: boolean } {
  if (r.replace) {
    const last = r.replace.at(-1)?.id ?? 0;
    return {
      list: mergeById(
        r.replace,
        (cur ?? []).filter((m) => m.id > last),
      ),
      more: r.hasMore,
    };
  }
  // Saved messages older than the server's oldest were cleared there.
  const kept = r.oldestId === null ? [] : (cur ?? []).filter((m) => m.id >= (r.oldestId as number));
  const list = mergeById(kept, r.fresh);
  return { list, more: list.length > 0 && r.oldestId !== null && list[0].id > r.oldestId };
}
