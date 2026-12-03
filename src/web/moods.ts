// One mood per bot: it drives the picture, the sidebar, the tray and the tab
// title, so a bot looks the same everywhere.

// Pure, so tests can import it; the live hooks are in store.ts.

import type { ApprovalDTO, BotDTO, ComputerDTO, VaultRequestDTO } from "../shared/api.ts";
import type { Mood } from "./pictures.tsx";

const DAY = 24 * 60 * 60 * 1000;

export interface MoodFacts {
  computers: ComputerDTO[];
  approvals: ApprovalDTO[];
  vaultRequests: VaultRequestDTO[];
  now?: number;
}

/** How many of a bot's replies came since you last looked ("9+" past nine). */
export function unreadOf(bot: BotDTO): string | null {
  const since = bot.readAt ?? 0;
  const n = (bot.recentReplies ?? []).filter((t) => t > since).length;
  if (n === 0) return null;
  return n >= 9 ? "9+" : String(n);
}

/** When the newest reply you have not read came; 0 when you have read them all. */
export function unreadAt(bot: BotDTO): number {
  const newest = bot.recentReplies?.[0] ?? 0;
  return newest > (bot.readAt ?? 0) ? newest : 0;
}

/**
 * Working while it runs; waiting while an approval or a secret waits for you;
 * computer offline when its computer is not connected; failed when its last run
 * failed; done when it replied since you last looked; asleep when it has been
 * quiet for a day with nothing scheduled; idle otherwise.
 */
export function moodOf(bot: BotDTO, f: MoodFacts): Mood {
  const now = f.now ?? Date.now();
  if (bot.state === "waiting_approval" || f.approvals.some((a) => a.botId === bot.id) || f.vaultRequests.some((r) => r.botId === bot.id))
    return "waiting";
  if (bot.state === "running") return "working";
  const computer = bot.computerId ? f.computers.find((c) => c.id === bot.computerId) : null;
  if (computer && !computer.online) return "offline";
  if (bot.failure) return "failed";
  if (bot.preview && bot.preview.author !== "you" && bot.preview.at > (bot.readAt ?? 0)) return "done";
  const quiet = now - (bot.preview?.at ?? bot.createdAt) > DAY;
  const nothingDue = bot.nextRoutineAt === null || bot.nextRoutineAt - now > DAY;
  if (quiet && nothingDue) return "asleep";
  return "idle";
}
