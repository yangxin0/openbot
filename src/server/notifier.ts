// Turns live events into push notifications. Approvals, vault requests and
// invitations always notify (they wait for you); replies only when you have no
// OpenBot tab open. Notifications say what needs you, never secrets or tool
// output: replies say who answered, not what.
//
// Notifications go where you are: while a desktop app is in use (it shows them
// itself), phones get no replies, and the rest only if still unanswered after
// a few minutes.

import type { ServerEvent } from "../shared/api.ts";
import type { Store } from "./db.ts";
import type { Events } from "./events.ts";
import type { Push, PushKind, PushMessage } from "./push.ts";

const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const threadUrl = (botId: string, threadId: string) =>
  threadId === "main" ? `#/bots/${botId}` : `#/bots/${botId}/threads/${encodeURIComponent(threadId)}`;

const HOLD_MS = 3 * 60_000;

export class Notifier {
  private invited = new Set<string>();
  private held = new Set<ReturnType<typeof setTimeout>>();
  private holdMs: number;

  constructor(
    private store: Store,
    private events: Events,
    private push: Push,
    opts: { holdMs?: number } = {},
  ) {
    this.holdMs = opts.holdMs ?? HOLD_MS;
    events.listen((userId, event) => {
      const found = this.message(userId, event);
      if (!found) return;
      // Open desktop apps show it natively when their window is not in front.
      const { title, body, url, tag } = found.msg;
      this.events.toUser(userId, { type: "notification", kind: found.kind, title, body, url, tag });
      if (this.events.desktopInUse(userId)) {
        if (found.kind !== "replies") this.hold(userId, event, found);
        return;
      }
      // Replies reach phones only when no OpenBot window is open.
      if (found.kind === "replies" && this.events.hasViewers(userId)) return;
      void this.push.notify(userId, found.kind, found.msg).catch(() => {});
    });
  }

  stop() {
    for (const t of this.held) clearTimeout(t);
    this.held.clear();
  }

  /** Sends to phones later, if it still waits for an answer by then. */
  private hold(userId: string, event: ServerEvent, found: { kind: PushKind; msg: PushMessage }) {
    const timer = setTimeout(() => {
      this.held.delete(timer);
      if (this.stillWaiting(event, found.msg)) void this.push.notify(userId, found.kind, found.msg).catch(() => {});
    }, this.holdMs);
    this.held.add(timer);
  }

  private stillWaiting(e: ServerEvent, msg: PushMessage): boolean {
    if (e.type === "approval") return this.store.approval(e.approval.id)?.status === "pending";
    if (e.type === "vault.request") return this.store.vaultRequest(e.request.id)?.status === "pending";
    if (e.type === "invitations.changed") return this.store.chatInvitation(msg.tag.replace(/^invite-/, ""))?.status === "pending";
    return false;
  }

  /** The notification for an event, if it deserves one. */
  private message(userId: string, e: ServerEvent): { kind: PushKind; msg: PushMessage } | null {
    switch (e.type) {
      case "approval": {
        const a = e.approval;
        const bot = this.store.bot(a.botId);
        return {
          kind: "approvals",
          msg: {
            title: `${bot?.name ?? "A bot"} needs your approval`,
            body: short(a.title ? `Allow: ${a.title}?` : `It wants to use ${a.tool}.`),
            url: threadUrl(a.botId, a.threadId),
            tag: `approval-${a.id}`,
            approvalId: a.id,
          },
        };
      }
      case "vault.request": {
        const r = e.request;
        const bot = this.store.bot(r.botId);
        return {
          kind: "vaultRequests",
          msg: {
            title: `${bot?.name ?? "A bot"} asks for “${r.name}”`,
            body: "Open OpenBot to add it to your vault.",
            url: threadUrl(r.botId, r.threadId),
            tag: `vault-${r.id}`,
          },
        };
      }
      case "invitations.changed": {
        const inv = this.store.pendingInvitations({ userId }).find((i) => !this.invited.has(i.id));
        if (!inv) return null;
        this.invited.add(inv.id);
        const from = this.store.userById(inv.invited_by)?.username ?? "Someone";
        const title = this.store.chat(inv.chat_id)?.title ?? "a group chat";
        return {
          kind: "invitations",
          msg: { title: `${from} invites you to “${title}”`, body: "Open OpenBot to join or decline.", url: "#/", tag: `invite-${inv.id}` },
        };
      }
      case "message": {
        const m = e.message;
        const replied =
          m.role === "assistant" &&
          m.meta?.stopReason === "end_turn" &&
          m.threadId === "main" &&
          m.content.some((b: any) => b.type === "text" && b.text);
        if (!replied) return null;
        const bot = this.store.bot(e.botId);
        return {
          kind: "replies",
          msg: {
            title: `${bot?.name ?? "A bot"} replied`,
            body: "Open OpenBot to read it.",
            url: `#/bots/${e.botId}`,
            tag: `reply-${e.botId}`,
          },
        };
      }
      case "chat.message": {
        const m = e.message;
        if (m.author.kind !== "bot") return null;
        const chat = this.store.chat(e.chatId);
        return {
          kind: "replies",
          msg: {
            title: `${m.author.name} replied in “${chat?.title ?? "a group chat"}”`,
            body: "Open OpenBot to read it.",
            url: `#/chats/${e.chatId}`,
            tag: `chat-${e.chatId}`,
          },
        };
      }
      default:
        return null;
    }
  }
}
