// Opening the live view (PLAN 160g2, the canvas's "Watching on a phone"): from a bot's computer, from a chat while
// the bot works, or from a step it handed over, the same screen (app/watch.tsx) at the part, tab or agent asked
// for; a hand-over's approval (`take`) makes the screen yours at once.

import { router } from "expo-router";
import type { Part } from "../../../src/shared/protocol.ts";

/** When a live view was last opened: a second press within a second (a double tap) opens no second one. */
let opened = 0;

export function watch(botId: string, part: Part, at: { tab?: string; agent?: string; take?: string } = {}) {
  if (Date.now() - opened < 1000) return;
  opened = Date.now();
  const params: Record<string, string> = { id: botId, part };
  for (const [k, v] of Object.entries(at)) if (v) params[k] = v;
  router.push({ pathname: "/watch" as never, params });
}
