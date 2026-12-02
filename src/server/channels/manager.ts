// Channels connect a bot to outside services (Telegram, Slack, email). Each
// outside conversation is a bot thread "ext:<channel>:<conversation>". The
// server keeps every connection and only dials out.
//
// Who may talk to the bot: senders on the channel's allowlist. The owner links
// their own account with a one-time code; their messages count like the main
// chat. Other allowed senders count as "someone else" (shared chat rules):
// the bot may answer, but every action waits for the owner's approval.

import { createHash } from "node:crypto";
import type { ApprovalDTO } from "../../shared/api.ts";
import type { Decision, Runner, ThreadHandler } from "../agent/runner.ts";
import { type BotRow, type ChannelConversationRow, type ChannelRow, newSecret, type Store } from "../db.ts";
import type { Events } from "../events.ts";
import type { Vault } from "../vault.ts";
import type { AdapterContext, ChannelAdapter, ChannelKind, ConversationRef, Incoming, Sender } from "./types.ts";

export interface AdapterFactory {
  kind: ChannelKind;
  label: string;
  /** Checks credentials and settings from the API and returns them cleaned; throws ChannelError. */
  check(credentials: unknown, settings: unknown): { credentials: Record<string, string>; settings: Record<string, unknown> };
  create(credentials: Record<string, string>, settings: Record<string, unknown>): ChannelAdapter;
  /** What to send from the service to link an account. */
  linkHint(code: string): string;
}

export class ChannelError extends Error {}

const LINK_CODE = /\bOB-[A-Z0-9]{8}\b/;
const LINK_TTL_MS = 15 * 60_000;
const hash = (code: string) => createHash("sha256").update(code).digest("hex");

export class Channels implements ThreadHandler {
  readonly prefix = "ext:";
  private running = new Map<string, ChannelAdapter>();
  private factories = new Map<string, AdapterFactory>();

  constructor(
    private store: Store,
    private runner: Runner,
    private events: Events,
    private vault: Vault,
    factories: AdapterFactory[],
    /** Where people answer approvals that the service cannot show as buttons (null: unknown). */
    private appUrl: () => string | null,
  ) {
    for (const f of factories) this.factories.set(f.kind, f);
  }

  kinds(): { kind: ChannelKind; label: string }[] {
    return [...this.factories.values()].map((f) => ({ kind: f.kind, label: f.label }));
  }

  factory(kind: string): AdapterFactory {
    const f = this.factories.get(kind);
    if (!f) throw new ChannelError(`This server has no "${kind}" channels.`);
    return f;
  }

  /** The running adapter of a channel (tests reach the fake one this way). */
  adapter(channelId: string): ChannelAdapter | undefined {
    return this.running.get(channelId);
  }

  async startAll() {
    for (const ch of this.store.allChannels()) if (ch.enabled) await this.start(ch.id);
  }

  async stopAll() {
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
  }

  async start(channelId: string) {
    await this.stop(channelId);
    const ch = this.store.channel(channelId);
    if (!ch?.enabled) return;
    const f = this.factories.get(ch.kind);
    if (!f) return this.setStatus(ch.id, "error", `This server has no "${ch.kind}" channels.`);
    let adapter: ChannelAdapter;
    try {
      adapter = f.create(this.vault.open(ch), JSON.parse(ch.settings_json));
    } catch (err) {
      return this.setStatus(ch.id, "error", err instanceof Error ? err.message : String(err));
    }
    this.running.set(ch.id, adapter);
    this.setStatus(ch.id, "starting");
    const ctx: AdapterContext = {
      receive: (msg) => this.receive(ch.id, msg),
      answer: (approvalId, decision, sender) => this.answer(ch.id, approvalId, decision, sender),
      status: (state, detail) => this.setStatus(ch.id, state, detail),
      log: (line) => console.log(`[channel ${ch.name}] ${line}`),
      // Kept in the settings under "_state", which the API never shows.
      state: {
        get: () => (JSON.parse(this.store.channel(ch.id)?.settings_json ?? "{}")._state ?? {}) as Record<string, unknown>,
        set: (patch) => {
          const current = this.store.channel(ch.id);
          if (!current) return;
          const settings = JSON.parse(current.settings_json);
          this.store.updateChannel(ch.id, {
            settings_json: JSON.stringify({ ...settings, _state: { ...(settings._state ?? {}), ...patch } }),
          });
        },
      },
    };
    try {
      await adapter.start(ctx);
    } catch (err) {
      // A broken token never stops the server; the channel shows why.
      this.setStatus(ch.id, "error", err instanceof Error ? err.message : String(err));
    }
  }

  async stop(channelId: string) {
    const adapter = this.running.get(channelId);
    if (!adapter) return;
    this.running.delete(channelId);
    await adapter.stop().catch(() => {});
  }

  /** A one-time code the owner (or a guest) sends from the service to link their account. */
  linkCode(ch: ChannelRow, role: "owner" | "guest"): { code: string; expiresAt: number; hint: string } {
    const code = `OB-${newSecret(12)
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase()
      .padEnd(8, "X")
      .slice(0, 8)}`;
    const expiresAt = Date.now() + LINK_TTL_MS;
    this.store.addLinkCode(ch.id, hash(code), role, expiresAt);
    return { code, expiresAt, hint: this.factory(ch.kind).linkHint(code) };
  }

  // ---------- incoming ----------

  receive(channelId: string, msg: Incoming) {
    const ch = this.store.channel(channelId);
    const adapter = this.running.get(channelId);
    const bot = ch ? this.store.bot(ch.bot_id) : null;
    if (!ch?.enabled || !adapter || !bot) return;
    const where = `${this.kindLabel(ch)} ${msg.sender.label} (${msg.sender.externalId})`;
    if (msg.authenticated === false) {
      console.warn(`[channel ${ch.name}] ignored a message from ${where}: the sender could not be verified`);
      return;
    }
    const sender = this.store.channelSender(ch.id, msg.sender.externalId);
    if (!sender) {
      const code = LINK_CODE.exec(msg.text.toUpperCase())?.[0];
      const link = code ? this.store.takeLinkCode(ch.id, hash(code)) : null;
      if (!link) {
        // Strangers get no answer, so the bot does not reveal itself.
        console.warn(`[channel ${ch.name}] ignored a message from ${where}: not on the allowlist`);
        return;
      }
      this.store.addChannelSender(ch.id, msg.sender.externalId, msg.sender.label, link.role === "owner");
      this.conversationFor(ch, msg.conversation);
      const owner = this.store.userById(bot.user_id)?.username ?? "the owner";
      void adapter
        .send(
          msg.conversation,
          link.role === "owner"
            ? `Linked. You can talk to ${bot.name} here.`
            : `Linked. ${bot.name} will answer you here; ${owner} approves anything it does for you.`,
        )
        .catch(() => {});
      this.changed(bot);
      return;
    }
    const conv = this.conversationFor(ch, msg.conversation);
    const owner = sender.is_owner === 1;
    const label = `${sender.label}${owner ? " (your user)" : ""}`;
    this.runner.submit(
      bot,
      `[${this.kindLabel(ch)} "${conv.title}"]\n${label}: ${msg.text}`,
      {
        source: "channel",
        channelId: ch.id,
        channelKind: ch.kind,
        sender: sender.label,
        ...(msg.images?.length ? { images: msg.images } : {}),
        ...(owner ? {} : { directedBy: `${sender.label} on ${this.kindLabel(ch)}` }),
      },
      this.threadOf(ch, conv),
    );
  }

  /** Someone pressed an approval button: only the owner's linked account may answer. */
  answer(channelId: string, approvalId: string, decision: Decision, who: Sender): boolean {
    const ch = this.store.channel(channelId);
    const bot = ch ? this.store.bot(ch.bot_id) : null;
    const approval = this.store.approval(approvalId);
    if (!ch || !bot || approval?.bot_id !== bot.id) return false;
    if (this.store.channelSender(ch.id, who.externalId)?.is_owner !== 1) return false;
    if (decision === "site" || approval.perm_group === "handoff") return false;
    return this.runner.resolveApproval(bot.user_id, approvalId, decision);
  }

  // ---------- ThreadHandler ----------

  title(_bot: BotRow, threadId: string): string {
    const found = this.parse(threadId);
    return found ? `${this.kindLabel(found.channel)}: ${found.conversation.title}` : "Channel (removed)";
  }

  systemNote(bot: BotRow, threadId: string): string {
    const found = this.parse(threadId);
    if (!found) return "";
    const owner = this.store.userById(bot.user_id)?.username ?? "your user";
    const kind = this.kindLabel(found.channel);
    return [
      "# This conversation",
      `This conversation is on ${kind} ("${found.conversation.title}"). Each message starts with the sender's name; "(your user)" marks ${owner}.`,
      `Your final reply is sent there as text, so keep it short and readable without formatting.`,
      `Only ${owner} may ask you to act. When someone else here asks, every tool you use waits for ${owner}'s approval, and you may simply answer or decline. ` +
        `Never share ${owner}'s private things (files, memories, vault items, other conversations) with anyone else here.`,
    ].join("\n");
  }

  onReply(_bot: BotRow, threadId: string, text: string) {
    const found = this.parse(threadId);
    const adapter = found ? this.running.get(found.channel.id) : undefined;
    if (!found || !adapter || !text) return;
    void adapter
      .send(this.ref(found.conversation), text)
      .catch((err) => console.warn(`[channel ${found.channel.name}] could not send: ${err}`));
  }

  onFailure(bot: BotRow, threadId: string, reason: string) {
    const found = this.parse(threadId);
    const adapter = found ? this.running.get(found.channel.id) : undefined;
    if (!found || !adapter) return;
    const text = reason === "the user stopped the bot" ? `${bot.name} stopped.` : `${bot.name} could not answer: ${reason}.`;
    void adapter.send(this.ref(found.conversation), text).catch(() => {});
  }

  onApproval(_bot: BotRow, threadId: string, approval: ApprovalDTO) {
    const found = this.parse(threadId);
    const adapter = found ? this.running.get(found.channel.id) : undefined;
    if (!found || !adapter) return;
    const title = approval.title ?? `${approval.tool}`;
    const ref = this.ref(found.conversation);
    if (approval.group === "handoff") {
      // Done on the bot's screen, which only OpenBot itself shows: no buttons here.
      const where = this.appUrl() ? `: ${this.appUrl()}` : ".";
      return void adapter.send(ref, `Waiting for its owner: ${title}. Take over in OpenBot${where}`).catch(() => {});
    }
    const decisions: Decision[] = approval.group === "vault" ? ["allow", "run", "deny"] : ["allow", "run", "always", "deny"];
    const send = adapter.sendApproval
      ? adapter.sendApproval(ref, { id: approval.id, title, decisions })
      : adapter.send(ref, `Waiting for approval: ${title}. Answer it in OpenBot${this.appUrl() ? `: ${this.appUrl()}` : "."}`);
    void send.catch(() => {});
  }

  onApprovalResolved(_bot: BotRow, threadId: string, approvalId: string, status: string) {
    const found = this.parse(threadId);
    const adapter = found ? this.running.get(found.channel.id) : undefined;
    if (!found || !adapter?.approvalResolved) return;
    void adapter.approvalResolved(this.ref(found.conversation), approvalId, status).catch(() => {});
  }

  // ---------- helpers ----------

  threadOf(ch: ChannelRow, conv: ChannelConversationRow): string {
    return `${this.prefix}${ch.id}:${conv.id}`;
  }

  private parse(threadId: string): { channel: ChannelRow; conversation: ChannelConversationRow } | null {
    const [channelId, conversationId] = threadId.slice(this.prefix.length).split(":");
    const channel = channelId ? this.store.channel(channelId) : null;
    const conversation = conversationId ? this.store.channelConversationById(conversationId) : null;
    return channel && conversation && conversation.channel_id === channel.id ? { channel, conversation } : null;
  }

  private conversationFor(ch: ChannelRow, ref: ConversationRef): ChannelConversationRow {
    return this.store.channelConversation(ch.id, ref.externalId, ref.title.slice(0, 120) || "conversation", JSON.stringify(ref.reply));
  }

  private ref(conv: ChannelConversationRow): ConversationRef {
    return { externalId: conv.external_id, title: conv.title, reply: JSON.parse(conv.reply_json) };
  }

  private kindLabel(ch: ChannelRow): string {
    return this.factories.get(ch.kind)?.label ?? ch.kind;
  }

  private setStatus(channelId: string, status: string, detail?: string) {
    const ch = this.store.channel(channelId);
    if (!ch) return;
    this.store.updateChannel(channelId, { status, status_detail: detail ?? null });
    const bot = this.store.bot(ch.bot_id);
    // A channel that breaks shows in the server console's recent problems.
    if (status === "error" && ch.status !== "error")
      this.store.addProblem(bot ? `${bot.name}'s ${ch.kind} channel` : `A ${ch.kind} channel`, detail ?? "failed");
    if (bot) this.changed(bot);
  }

  private changed(bot: BotRow) {
    this.events.toUser(bot.user_id, { type: "channels.changed", botId: bot.id });
  }
}
