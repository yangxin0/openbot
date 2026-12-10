// The numbered list of changes (the canvas's "Messages on every device" board). The server
// gives everything a person can see the next number of their list; an app remembers the number
// it has reached, says so when it connects, and gets the rest on the same connection. A number
// that is not the next one means something was lost on the way.

import type { Have, ServerEvent } from "./api.ts";

/**
 * Left out of the numbers on purpose: a bot's words and a command's output while they stream,
 * and what a notification says. Losing some does no harm; an app that connects is told the
 * words so far.
 */
const UNNUMBERED: ReadonlySet<ServerEvent["type"]> = new Set([
  "delta",
  "delta.reset",
  "tool.output",
  "tool.progress",
  "notification",
  "error",
]);

export const numbered = (type: ServerEvent["type"]) => !UNNUMBERED.has(type);

/**
 * What an app does with a change numbered `seq`. While it catches up, the server leaves out
 * changes that a later one replaced, so numbers may jump; once live, each is the next one.
 * - "apply": take it, and the app is at `seq`.
 * - "old": it has it already.
 * - "gap": one or more before it never arrived: connect again from the number the app has.
 */
export function follow(have: Have | null, live: boolean, seq: number): "apply" | "old" | "gap" {
  if (!have) return "gap";
  if (seq <= have.seq) return "old";
  return !live || seq === have.seq + 1 ? "apply" : "gap";
}
