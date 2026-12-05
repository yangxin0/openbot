// One list of changes per person: everything their apps can see, numbered in order with no
// holes (the canvas's "Messages on every device" board). An app that was away says the number
// it has and gets what came after, as it was sent, so catching up and following are one path.
//
// The list is kept in memory and belongs to this run of the server: a server that starts
// again starts new lists (under a new id), and every app takes a fresh copy. Nothing can then
// be numbered in one run and missing in the next, and what only lives in memory anyway (which
// bots work, which computers are connected) is right again.

import type { ServerEvent } from "../shared/api.ts";

/** Changes kept per person. An app further behind takes a fresh copy. */
export const KEEP = 1000;
/** And at most this much of them, in characters: a few long answers must not fill the memory. */
const KEEP_CHARS = 2_000_000;

interface Entry {
  seq: number;
  /** As it was sent, with its number; null once a later change replaced it or its subject is gone. */
  json: string | null;
  key?: string;
  scopes?: string[];
}

interface List {
  last: number;
  entries: Entry[];
  chars: number;
  /** The newest entry of each key that still holds what was sent. */
  byKey: Map<string, Entry>;
}

export interface Shape {
  /**
   * What the change is the whole state of ("bot:b1", "inbox:b1"): a later change with the same
   * key replaces it, so an app that catches up gets the newest only.
   */
  key?: string;
  /** What it belongs to ("bot:b1", "thread:b1|main"): forgotten when that is deleted. */
  scopes?: string[];
}

export class Changes {
  /** Which list numbers belong to: this run of the server. */
  readonly list = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  private lists = new Map<string, List>();

  private of(userId: string): List {
    let l = this.lists.get(userId);
    if (!l) {
      l = { last: 0, entries: [], chars: 0, byKey: new Map() };
      this.lists.set(userId, l);
    }
    return l;
  }

  /** The number of the person's newest change (0: none yet). */
  last(userId: string): number {
    return this.lists.get(userId)?.last ?? 0;
  }

  /** Gives a change the next number and keeps it; returns it as it is sent. */
  add(userId: string, event: ServerEvent, shape: Shape = {}): string {
    const l = this.of(userId);
    const seq = ++l.last;
    const json = JSON.stringify({ ...event, seq });
    const entry: Entry = { seq, json, ...shape };
    if (shape.key) {
      const before = l.byKey.get(shape.key);
      if (before) this.empty(l, before);
      l.byKey.set(shape.key, entry);
    }
    l.entries.push(entry);
    l.chars += json.length;
    while (l.entries.length > KEEP || (l.chars > KEEP_CHARS && l.entries.length > 0)) {
      const oldest = l.entries.shift() as Entry;
      this.empty(l, oldest);
      if (oldest.key && l.byKey.get(oldest.key) === oldest) l.byKey.delete(oldest.key);
    }
    return json;
  }

  /** What was sent is dropped; its number stays taken. */
  private empty(l: List, e: Entry) {
    if (e.json === null) return;
    l.chars -= e.json.length;
    e.json = null;
  }

  /** Forgets what was sent about something that is deleted (a cleared chat, a bot). */
  forget(userId: string, scope: string) {
    const l = this.lists.get(userId);
    if (!l) return;
    for (const e of l.entries) if (e.scopes?.includes(scope)) this.empty(l, e);
  }

  /**
   * The changes after number `seq`, as they were sent, in order: what an app that has `seq`
   * missed. Null when that cannot be said any more (too far behind, or a number this list
   * never gave): the app needs a fresh copy.
   */
  after(userId: string, seq: number): string[] | null {
    const l = this.lists.get(userId);
    const last = l?.last ?? 0;
    const oldest = l?.entries[0]?.seq ?? last + 1;
    if (!Number.isInteger(seq) || seq > last || seq < oldest - 1) return null;
    const out: string[] = [];
    for (const e of l?.entries ?? []) if (e.seq > seq && e.json !== null) out.push(e.json);
    return out;
  }
}
