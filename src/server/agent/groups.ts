// Group chats: one shared transcript, 2 to 6 member bots (one is the lead).
//
// - A message goes to the bots it @mentions; with no mention, to the lead.
// - Each member keeps its own "chat:<id>" thread. When it is addressed, its
//   new input holds the group messages it has not seen yet, so it follows the
//   whole conversation without a model call per message.
// - A bot's final reply is posted to the group; bots it @mentions are next.
// - At most MAX_ROUND_REPLIES bot replies follow one user message.

import type { ChatMessageDTO } from "../../shared/api.ts";
import type { BotRow, ChatMessageRow, ChatRow, Store } from "../db.ts";
import type { Events } from "../events.ts";
import type { Runner, ThreadHandler } from "./runner.ts";

export const MIN_MEMBERS = 2;
export const MAX_MEMBERS = 6;
export const MAX_ROUND_REPLIES = 12;

export class GroupError extends Error {}

export class Groups implements ThreadHandler {
  readonly prefix = "chat:";

  constructor(
    private store: Store,
    private runner: Runner,
    private events: Events,
  ) {}

  // ---------- chats ----------

  create(userId: string, title: string, botIds: string[], leadBotId?: string): ChatRow {
    const ids = [...new Set(botIds)];
    if (ids.length < MIN_MEMBERS || ids.length > MAX_MEMBERS) {
      throw new GroupError(`A group chat has ${MIN_MEMBERS} to ${MAX_MEMBERS} bots.`);
    }
    for (const id of ids) this.ownBot(userId, id);
    const lead = leadBotId ?? ids[0];
    if (!ids.includes(lead)) throw new GroupError("The lead must be a member.");
    const chat = this.store.createChat(userId, title.trim() || "Group chat", ids, lead);
    this.events.toUser(userId, { type: "chats.changed" });
    return chat;
  }

  members(chat: ChatRow): BotRow[] {
    return this.store
      .chatMembers(chat.id)
      .map((m) => this.store.bot(m.bot_id))
      .filter((b): b is BotRow => b !== null);
  }

  /** The lead, or the first member if the lead left. */
  lead(chat: ChatRow): BotRow | null {
    const members = this.members(chat);
    return members.find((b) => b.id === chat.lead_bot_id) ?? members[0] ?? null;
  }

  addMember(chat: ChatRow, botId: string) {
    this.ownBot(chat.user_id, botId);
    if (this.members(chat).length >= MAX_MEMBERS) throw new GroupError(`A group chat has at most ${MAX_MEMBERS} bots.`);
    this.store.addChatMember(chat.id, botId);
    this.events.toUser(chat.user_id, { type: "chats.changed" });
  }

  removeMember(chat: ChatRow, botId: string) {
    const members = this.members(chat);
    if (!members.some((b) => b.id === botId)) throw new GroupError("That bot is not in this chat.");
    if (members.length <= MIN_MEMBERS) throw new GroupError(`A group chat needs at least ${MIN_MEMBERS} bots.`);
    this.store.removeChatMember(chat.id, botId);
    if (chat.lead_bot_id === botId) this.store.updateChat(chat.id, { lead_bot_id: members.find((b) => b.id !== botId)!.id });
    this.events.toUser(chat.user_id, { type: "chats.changed" });
  }

  delete(chat: ChatRow) {
    for (const bot of this.members(chat)) this.store.clearMessages(bot.id, this.threadOf(chat));
    this.store.deleteChat(chat.id);
    this.events.toUser(chat.user_id, { type: "chats.changed" });
  }

  /** The user writes in the group. Returns the stored message. */
  post(chat: ChatRow, text: string): ChatMessageRow {
    const members = this.members(chat);
    const mentions = findMentions(text, members);
    const msg = this.store.addChatMessage({
      chat_id: chat.id,
      author_kind: "user",
      author_bot_id: null,
      text,
      mentions_json: JSON.stringify(mentions),
      round_id: 0,
    });
    // A user message starts a new round of bot replies.
    this.store.updateChat(chat.id, { round_id: msg.id });
    this.emit(chat, msg);
    const lead = this.lead(chat);
    const targets = mentions.length ? mentions : lead ? [lead.id] : [];
    this.deliver(chat, targets);
    return msg;
  }

  /** Stops the members that are working in this chat. False if none was. */
  stop(chat: ChatRow): boolean {
    let stopped = false;
    for (const bot of this.members(chat)) {
      if (this.runner.activeThread(bot.id) === this.threadOf(chat)) stopped = this.runner.stop(bot.id) || stopped;
    }
    return stopped;
  }

  dto(m: ChatMessageRow): ChatMessageDTO {
    const bot = m.author_bot_id ? this.store.bot(m.author_bot_id) : null;
    const chat = this.store.chat(m.chat_id);
    const name =
      m.author_kind === "user"
        ? (this.store.userById(chat?.user_id ?? "")?.username ?? "you")
        : m.author_kind === "bot"
          ? (bot?.name ?? "(deleted bot)")
          : "";
    return {
      id: m.id,
      chatId: m.chat_id,
      author: { kind: m.author_kind, botId: m.author_bot_id, name },
      text: m.text,
      mentions: JSON.parse(m.mentions_json),
      createdAt: m.created_at,
    };
  }

  threadOf(chat: ChatRow): string {
    return `${this.prefix}${chat.id}`;
  }

  // ---------- ThreadHandler ----------

  title(_bot: BotRow, threadId: string): string {
    return `Group: ${this.store.chat(threadId.slice(this.prefix.length))?.title ?? "(deleted)"}`;
  }

  systemNote(bot: BotRow, threadId: string): string {
    const chat = this.store.chat(threadId.slice(this.prefix.length));
    if (!chat) return "";
    const user = this.store.userById(chat.user_id)?.username ?? "your user";
    const lead = this.lead(chat);
    const lines = this.members(chat).map((b) => {
      const computer = b.computer_id ? this.store.computer(b.computer_id) : null;
      const where = computer ? `works on "${computer.name}"` : "has no computer";
      const role = b.instructions.trim().split("\n")[0]?.slice(0, 120);
      return `- ${b.name}${b.id === bot.id ? " (you)" : ""}${b.id === lead?.id ? " (lead)" : ""}: ${where}${role ? `. Role: ${role}` : ""}`;
    });
    return [
      "# This conversation",
      `This is the group chat "${chat.title}" with your user ${user} and these bots:`,
      ...lines,
      "Each message you get here starts with the group messages you have not seen yet; the last ones are why you are asked now.",
      "Your final reply is posted to the group. To hand work to another bot, mention it as @Name in your reply; it is asked next. " +
        "Mention a bot only when it should act. Other bots see only replies, not your tool calls, so put results in your reply.",
      "Use ask_bot instead when you need a private answer from another bot.",
    ].join("\n");
  }

  onReply(bot: BotRow, threadId: string, text: string) {
    const chat = this.store.chat(threadId.slice(this.prefix.length));
    if (!chat || !text) return;
    const members = this.members(chat);
    if (!members.some((b) => b.id === bot.id)) return; // removed while working
    const mentions = findMentions(text, members).filter((id) => id !== bot.id);
    const msg = this.store.addChatMessage({
      chat_id: chat.id,
      author_kind: "bot",
      author_bot_id: bot.id,
      text,
      mentions_json: JSON.stringify(mentions),
      round_id: chat.round_id,
    });
    this.store.setLastSeen(chat.id, bot.id, msg.id);
    this.emit(chat, msg);
    if (mentions.length === 0) return;
    if (this.store.countRoundReplies(chat.id, chat.round_id) >= MAX_ROUND_REPLIES) {
      this.notice(chat, `The bots replied ${MAX_ROUND_REPLIES} times in a row, so the chat paused. Send a message to continue.`);
      return;
    }
    this.deliver(chat, mentions);
  }

  onFailure(bot: BotRow, threadId: string, reason: string) {
    const chat = this.store.chat(threadId.slice(this.prefix.length));
    if (!chat) return;
    this.notice(chat, reason === "the user stopped the bot" ? `${bot.name} stopped.` : `${bot.name} could not answer: ${reason}.`);
  }

  // ---------- helpers ----------

  /** Gives each target the messages it has not seen and asks it to respond. */
  private deliver(chat: ChatRow, botIds: string[]) {
    const user = this.store.userById(chat.user_id)?.username ?? "user";
    for (const botId of botIds) {
      const bot = this.store.bot(botId);
      const member = this.store.chatMembers(chat.id).find((m) => m.bot_id === botId);
      if (!bot || !member) continue;
      const unseen = this.store.chatMessages(chat.id, { afterId: member.last_seen_id }).filter((m) => m.author_bot_id !== botId);
      if (unseen.length === 0) continue;
      const lines = unseen.map((m) => {
        if (m.author_kind === "notice") return `(${m.text})`;
        const name = m.author_kind === "user" ? `${user} (user)` : (this.store.bot(m.author_bot_id ?? "")?.name ?? "a removed bot");
        return `${name}: ${m.text}`;
      });
      this.store.setLastSeen(chat.id, botId, unseen[unseen.length - 1].id);
      this.runner.submit(
        bot,
        `[Group chat "${chat.title}"]\n${lines.join("\n")}`,
        { source: "group", chatId: chat.id },
        this.threadOf(chat),
      );
    }
  }

  private notice(chat: ChatRow, text: string) {
    const msg = this.store.addChatMessage({
      chat_id: chat.id,
      author_kind: "notice",
      author_bot_id: null,
      text,
      mentions_json: "[]",
      round_id: chat.round_id,
    });
    this.emit(chat, msg);
  }

  private emit(chat: ChatRow, msg: ChatMessageRow) {
    this.events.toUser(chat.user_id, { type: "chat.message", chatId: chat.id, message: this.dto(msg) });
  }

  private ownBot(userId: string, botId: string): BotRow {
    const bot = this.store.bot(botId);
    if (!bot || bot.user_id !== userId) throw new GroupError("No such bot.");
    return bot;
  }
}

/** Members mentioned as @Name (case-insensitive), or every member for @all. */
export function findMentions(text: string, members: BotRow[]): string[] {
  const lower = text.toLowerCase();
  if (/(^|\s)@(all|everyone)\b/.test(lower)) return members.map((b) => b.id);
  const hits: { id: string; at: number }[] = [];
  const taken: [number, number][] = [];
  // Longer names first, so "@Data Bot" claims its text before "@Data" can.
  for (const b of [...members].sort((x, y) => y.name.length - x.name.length)) {
    const needle = `@${b.name.toLowerCase()}`;
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
      const end = at + needle.length;
      const before = at === 0 ? " " : lower.charAt(at - 1);
      if (/[\p{L}\p{N}_]/u.test(lower.charAt(end)) || /[\p{L}\p{N}_]/u.test(before)) continue;
      if (taken.some(([s, e]) => at >= s && at < e)) continue;
      taken.push([at, end]);
      hits.push({ id: b.id, at });
      break;
    }
  }
  return hits.sort((x, y) => x.at - y.at).map((h) => h.id);
}
