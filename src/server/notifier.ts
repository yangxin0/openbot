// Turns live events into push notifications. Approvals, vault requests and
// invitations always notify (they wait for you); replies only when you have no
// OpenBot tab open. Notifications say what needs you, never secrets or tool
// output: replies say who answered, not what.

import type { ServerEvent } from "../shared/api.ts";
import type { Store } from "./db.ts";
import type { Events } from "./events.ts";
import type { Push, PushKind, PushMessage } from "./push.ts";

const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const threadUrl = (botId: string, threadId: string) =>
  threadId === "main" ? `#/bots/${botId}` : `#/bots/${botId}/threads/${encodeURIComponent(threadId)}`;

export class Notifier {
  private invited = new Set<string>();

  constructor(
    private store: Store,
    private events: Events,
    private push: Push,
  ) {
    events.listen((userId, event) => {
      const found = this.message(userId, event);
      if (!found) return;
      // Open desktop apps show it natively when their window is not in front.
      const { title, body, url, tag } = found.msg;
      this.events.toUser(userId, { type: "notification", kind: found.kind, title, body, url, tag });
      // Replies reach phones only when no OpenBot window is open.
      if (found.kind === "replies" && this.events.hasViewers(userId)) return;
      void this.push.notify(userId, found.kind, found.msg).catch(() => {});
    });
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
