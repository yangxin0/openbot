// The tabs of each bot's browser, as its computer last told: for its owner's apps only, and only
// in memory. Titles and addresses come from pages, so they are cut and every value of the owner's
// vault in them is hidden, as in what tools return.

import type { BrowserTab, BrowserTabsMessage } from "../shared/protocol.ts";
import type { Store } from "./db.ts";
import type { Events } from "./events.ts";
import type { Hub } from "./hub.ts";

const MAX_TABS = 100;
/** A tab's id, as the computer makes them. */
export const TAB_ID = /^tab-\d{1,9}$/;
const NEEDS = ["dialog", "check", "stopped"] as const;

export class Tabs {
  /** By computer, then bot: a bot that moves and comes back still has its browser there. */
  private known = new Map<string, Map<string, BrowserTab[]>>();
  /** Hides what must not leave the vault, in a text of this user (set by the app). */
  hide: (userId: string) => (text: string) => string = () => (text) => text;
  /** Told when the tabs of a bot's browser change. */
  changed: ((botId: string, tabs: BrowserTab[] | null, before: BrowserTab[] | null) => void) | null = null;

  constructor(
    private store: Store,
    private events: Events,
    hub: Hub,
  ) {
    hub.tabs = this;
  }

  /** A bot's open tabs; null when its browser is not open (or its computer is away). */
  of(botId: string): BrowserTab[] | null {
    const computerId = this.store.bot(botId)?.computer_id;
    return (computerId && this.known.get(computerId)?.get(botId)) || null;
  }

  heard(computerId: string, msg: BrowserTabsMessage) {
    const bot = this.store.bot(String(msg.botId));
    // A computer speaks for its owner's bots only.
    if (!bot || bot.user_id !== this.store.computer(computerId)?.user_id) return;
    const before = this.of(bot.id);
    const here = this.known.get(computerId) ?? new Map<string, BrowserTab[]>();
    this.known.set(computerId, here);
    if (Array.isArray(msg.tabs)) here.set(bot.id, this.clean(msg.tabs, bot.user_id));
    else here.delete(bot.id);
    this.tell(bot.id, bot.user_id, before);
  }

  /** The bot works on another computer now: its browser is the one there. */
  botMoved(botId: string, userId: string) {
    this.tell(botId, userId, undefined);
  }

  computerGone(computerId: string) {
    const here = this.known.get(computerId);
    this.known.delete(computerId);
    for (const [botId, tabs] of here ?? []) {
      const bot = this.store.bot(botId);
      if (bot?.computer_id === computerId) this.tell(botId, bot.user_id, tabs);
    }
  }

  private clean(raw: unknown[], userId: string): BrowserTab[] {
    const hide = this.hide(userId);
    const text = (v: unknown, max: number) => (typeof v === "string" ? hide(v).slice(0, max) : "");
    return (raw as Partial<BrowserTab>[])
      .filter((t): t is BrowserTab => typeof t?.id === "string" && TAB_ID.test(t.id))
      .slice(0, MAX_TABS)
      .map((t) => {
        const needs = NEEDS.find((n) => n === t.needs);
        return {
          id: t.id,
          title: text(t.title, 200),
          url: text(t.url, 2000),
          ...(t.active === true ? { active: true } : {}),
          ...(needs ? { needs } : {}),
        };
      });
  }

  /** Tells the owner's apps, when it is news (`before` undefined: in any case). */
  private tell(botId: string, userId: string, before: BrowserTab[] | null | undefined) {
    const tabs = this.of(botId);
    if (before !== undefined && JSON.stringify(before) === JSON.stringify(tabs)) return;
    this.events.toUser(userId, { type: "browser.tabs", botId, tabs });
    this.changed?.(botId, tabs, before ?? null);
  }
}
