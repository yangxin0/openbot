// Your messages the bot has not read, at the end of a chat (the canvas's "A message on its way" board):
// those that wait for it on the server, then those on their way there. The web app and the phone app
// show the same rows.

import type { InboxDTO } from "../shared/api.ts";
import type { Outgoing } from "./store.ts";

/** A message on its way says "Sending…" once it has been on its way this long. */
export const SENDING_AFTER = 3000;

/** A message waiting for the bot that has only pictures or files: what it has. */
export function waitingWith(item: InboxDTO): string {
  const some = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
  return [item.pictures ? some(item.pictures, "a picture", "pictures") : "", item.files ? some(item.files, "a file", "files") : ""]
    .filter(Boolean)
    .join(" and ");
}

export interface YourRow {
  /** It waits for the bot on the server. */
  item?: InboxDTO;
  /** This device sent it (by its own id). */
  mine?: Outgoing;
  /** It waits for a message above it that the server refused. */
  held: boolean;
}

/** One list, each message under its own id: it keeps its place from "on its way" to "waits for the bot". */
export function yourRows(inbox: InboxDTO[], outgoing: Outgoing[]): YourRow[] {
  const own = new Map(outgoing.map((o) => [o.id, o]));
  const waitingThere = new Set(inbox.map((i) => i.meta?.clientId));
  const notThere = outgoing.filter((o) => !waitingThere.has(o.id));
  const refusedAt = notThere.findIndex((o) => o.refused !== undefined);
  return [
    ...inbox.map((item) => ({ item, mine: own.get(String(item.meta?.clientId)), held: false })),
    ...notThere.map((mine, i) => ({ mine, held: !mine.sent && refusedAt >= 0 && i > refusedAt })),
  ];
}
