// Which bots the desktop app's tray shows: in its menu, the one whose picture
// takes the icon's place (the canvas's "A bot's new message" board), and the one you
// chose as the icon itself. Pure, so tests can import it; desktop.ts draws the
// pictures and sends them.

import { type MoodFacts, moodOf, unreadAt } from "../client/moods.ts";
import type { BotDTO } from "../shared/api.ts";

const MAX = 8;
const RECENT = 5;

export interface TrayBots {
  /** The menu: bots that need you, then new messages (newest first), then at work, then used last. */
  recent: BotDTO[];
  needs: BotDTO[];
  working: BotDTO[];
  /** The bot with the newest message you have not read; its picture is the icon. */
  message: BotDTO | null;
}

/** `inView` is the bot whose chat you are looking at: what it writes is read. */
export function trayBots(bots: BotDTO[], facts: MoodFacts, inView: string | null = null): TrayBots {
  const needs: BotDTO[] = [];
  const working: BotDTO[] = [];
  const rest: BotDTO[] = [];
  for (const b of bots) {
    const mood = moodOf(b, facts);
    if (mood === "waiting" && needs.length < MAX) needs.push(b);
    else if (mood === "working" && working.length < MAX) working.push(b);
    else rest.push(b);
  }
  const unread = bots.filter((b) => b.id !== inView && unreadAt(b) > 0).sort((x, y) => unreadAt(y) - unreadAt(x));
  const usedAt = (b: BotDTO) => b.preview?.at ?? b.createdAt;
  const all = new Set([...needs, ...unread, ...working, ...rest.sort((x, y) => usedAt(y) - usedAt(x))]);
  const recent = [...all].slice(0, RECENT);
  const message = unread[0] ?? null;
  // The bot in the icon is always in the menu, however many need you.
  if (message && !recent.includes(message)) recent.push(message);
  return { recent, needs, working, message };
}

/** The bots you can choose as the icon: all but those with an uploaded picture (a photo can't be drawn in one colour). */
export function iconChoices(bots: BotDTO[]): BotDTO[] {
  return bots.filter((b) => b.pictureStyle !== "image");
}

/** The bot you chose as the icon (the canvas's "Menu bar icon: one of your bots" board), or null for the drop. */
export function iconBot(bots: BotDTO[], chosen: string | null | undefined): BotDTO | null {
  return iconChoices(bots).find((b) => b.id === chosen) ?? null;
}
