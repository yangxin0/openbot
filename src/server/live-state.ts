// How things are right now, as a person's apps get them: one bot, one computer, and the fresh
// copy an app takes when it has nothing or cannot go on from its number (events.ts).

import type { BotDTO, ComputerDTO, InboxDTO, SectionDTO } from "../shared/api.ts";
import type { App } from "./app.ts";
import type { BotRow, ComputerRow } from "./db.ts";
import { approvalDTO, botDTO, botPreview, computerDTO, failureOf, inboxDTO, sectionDTO, userDTO, vaultRequestDTO } from "./dto.ts";
import type { LiveSource } from "./events.ts";

type Parts = Pick<App, "store" | "runner" | "hub" | "routines">;

/** The soonest next run of a bot's routines. */
function nextRoutineAt(app: Parts, botId: string): number | null {
  let soonest: number | null = null;
  for (const r of app.store.routinesOf(botId)) {
    const at = r.enabled ? app.routines.nextRun(r.id) : null;
    if (at !== null && (soonest === null || at < soonest)) soonest = at;
  }
  return soonest;
}

/** A bot with its run state, site grants, the last message of its chat and its picture. */
export const fullBot = (app: Parts, b: BotRow, pictureAt = app.store.botPictureTimes([b.id]).get(b.id) ?? null): BotDTO =>
  botDTO(
    b,
    app.runner.state(b.id),
    app.runner.activeThread(b.id),
    app.store.siteGrants(b.id),
    botPreview(app.store.lastSaid(b.id)),
    pictureAt,
    {
      failure: failureOf(app.store.lastMessage(b.id)),
      nextRoutineAt: nextRoutineAt(app, b.id),
      recentReplies: app.store.recentReplies(b.id),
      run: app.runner.runId(b.id),
    },
  );

export function listBots(app: Parts, userId: string): BotDTO[] {
  const bots = app.store.botsOf(userId);
  const times = app.store.botPictureTimes(bots.map((b) => b.id));
  return bots.map((b) => fullBot(app, b, times.get(b.id) ?? null));
}

const fullComputer = (app: Parts, c: ComputerRow, bots: BotRow[]): ComputerDTO =>
  computerDTO(
    c,
    app.hub.isOnline(c.id),
    app.hub.lastSeen(c.id),
    bots.filter((b) => b.computer_id === c.id).map((b) => b.id),
  );

/** A person's sections of their list of bots, in their order. */
export const listSections = (app: Parts, userId: string): SectionDTO[] => app.store.sectionsOf(userId).map(sectionDTO);

export function listComputers(app: Parts, userId: string): ComputerDTO[] {
  const bots = app.store.botsOf(userId);
  return app.store.computersOf(userId).map((c) => fullComputer(app, c, bots));
}

export function liveSource(app: Parts): LiveSource {
  return {
    fresh(userId) {
      const user = app.store.userById(userId);
      if (!user) throw new Error("No such user.");
      const bots = app.store.botsOf(userId);
      const inbox: Record<string, InboxDTO[]> = {};
      const newest: Record<string, number> = {};
      for (const b of bots) {
        const waiting = app.store.inbox(b.id);
        if (waiting.length) inbox[b.id] = waiting.map(inboxDTO);
        for (const t of app.store.newestMessages(b.id)) newest[`${b.id}|${t.thread_id}`] = t.id;
      }
      return {
        user: userDTO(user),
        computers: listComputers(app, userId),
        bots: listBots(app, userId),
        sections: listSections(app, userId),
        approvals: app.store.pendingApprovals(bots.map((b) => b.id)).map(approvalDTO),
        vaultRequests: app.store.pendingVaultRequests(userId).map(vaultRequestDTO),
        inbox,
        newest,
      };
    },
    bot(userId, botId) {
      const b = app.store.bot(botId);
      return b && b.user_id === userId ? fullBot(app, b) : null;
    },
    computer(userId, computerId) {
      const c = app.store.computer(computerId);
      return c && c.user_id === userId ? fullComputer(app, c, app.store.botsOf(userId)) : null;
    },
    working: (userId) => app.runner.working(userId),
    words: (userId) => app.runner.words(userId),
  };
}
