// Telegram: the Bot API with long polling (getUpdates), so no public URL is
// needed. Private chats pass every message; in groups only messages that
// mention the bot or reply to it. Approvals are inline buttons.

import type { Decision } from "../agent/runner.ts";
import { telegramHtml } from "./format.ts";
import { type AdapterFactory, ChannelError } from "./manager.ts";
import { type AdapterContext, type ApprovalPrompt, type ChannelAdapter, type ConversationRef, type Sender, splitText } from "./types.ts";

const MAX_TEXT = 4096;
const MAX_PHOTO_BYTES = 5_000_000;
const POLL_SECONDS = 25;
const LABELS: Record<string, string> = { allow: "Allow once", run: "For this task", always: "Always", deny: "Deny" };
const DONE: Record<string, string> = {
  approved: "Allowed.",
  denied: "Denied.",
  expired: "No answer in time; it did not run.",
  cancelled: "Cancelled.",
};

interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: { id: number; type: string; title?: string; username?: string; first_name?: string };
  message_thread_id?: number;
  text?: string;
  caption?: string;
  photo?: { file_id: string; file_size?: number; width: number; height: number }[];
  reply_to_message?: { from?: TgUser };
  entities?: { type: string; offset: number; length: number }[];
}

interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: { id: string; from: TgUser; data?: string; message?: { message_id: number; chat: { id: number } } };
}

export class TelegramError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

export class TelegramAdapter implements ChannelAdapter {
  private abort = new AbortController();
  private me: TgUser | null = null;
  /** Where each approval's buttons are, to show the answer there afterwards. */
  private prompts = new Map<string, { chat_id: number; message_id: number; title: string }>();

  constructor(
    private token: string,
    private apiBase: string,
  ) {}

  async start(ctx: AdapterContext) {
    this.abort = new AbortController();
    this.me = await this.call<TgUser>("getMe", {});
    // getUpdates refuses to work while a webhook is set.
    await this.call("deleteWebhook", { drop_pending_updates: false });
    ctx.status("connected", `@${this.me.username}`);
    void this.poll(ctx);
  }

  async stop() {
    this.abort.abort();
  }

  async send(c: ConversationRef, text: string) {
    for (const part of splitText(text, MAX_TEXT - 200)) {
      const base = { chat_id: c.reply.chatId, ...(c.reply.threadId ? { message_thread_id: c.reply.threadId } : {}) };
      try {
        await this.call("sendMessage", { ...base, text: telegramHtml(part), parse_mode: "HTML" });
      } catch (err) {
        // Text Telegram cannot parse as HTML goes out as it is.
        if (err instanceof TelegramError && err.code === 400) await this.call("sendMessage", { ...base, text: part });
        else throw err;
      }
    }
  }

  async sendApproval(c: ConversationRef, prompt: ApprovalPrompt) {
    const keyboard = [prompt.decisions.map((d) => ({ text: LABELS[d] ?? d, callback_data: `a:${prompt.id}:${d}` }))];
    const sent = await this.call<{ message_id: number }>("sendMessage", {
      chat_id: c.reply.chatId,
      ...(c.reply.threadId ? { message_thread_id: c.reply.threadId } : {}),
      text: `Allow: ${prompt.title}?`,
      reply_markup: { inline_keyboard: keyboard },
    });
    this.prompts.set(prompt.id, { chat_id: Number(c.reply.chatId), message_id: sent.message_id, title: prompt.title });
  }

  async approvalResolved(_c: ConversationRef, approvalId: string, status: string) {
    const p = this.prompts.get(approvalId);
    if (!p) return;
    this.prompts.delete(approvalId);
    await this.call("editMessageText", {
      chat_id: p.chat_id,
      message_id: p.message_id,
      text: `${p.title}: ${DONE[status] ?? status}`,
    }).catch(() => {});
  }

  // ---------- receiving ----------

  private async poll(ctx: AdapterContext) {
    let offset = 0;
    let failures = 0;
    while (!this.abort.signal.aborted) {
      try {
        const updates = await this.call<TgUpdate[]>("getUpdates", {
          offset,
          timeout: POLL_SECONDS,
          allowed_updates: ["message", "callback_query"],
        });
        if (failures) ctx.status("connected", `@${this.me?.username}`);
        failures = 0;
        for (const u of updates) {
          offset = u.update_id + 1;
          await this.handle(ctx, u).catch((err) => ctx.log(`could not handle an update: ${err}`));
        }
      } catch (err) {
        if (this.abort.signal.aborted) return;
        failures++;
        const message = err instanceof Error ? err.message : String(err);
        ctx.status("error", err instanceof TelegramError && err.code === 401 ? "Telegram rejected the bot token." : message);
        if (err instanceof TelegramError && err.code === 401) return;
        await Bun.sleep(Math.min(60_000, 1000 * 2 ** Math.min(failures, 6)));
      }
    }
  }

  private async handle(ctx: AdapterContext, u: TgUpdate) {
    if (u.callback_query) {
      const q = u.callback_query;
      const [, approvalId, decision] = /^a:([^:]+):(\w+)$/.exec(q.data ?? "") ?? [];
      const ok = approvalId ? ctx.answer(approvalId, decision as Decision, sender(q.from)) : false;
      await this.call("answerCallbackQuery", { callback_query_id: q.id, text: ok ? "Done." : "Only the bot's owner can answer this." });
      return;
    }
    const m = u.message;
    if (!m?.from || m.from.is_bot) return;
    const text = m.text ?? m.caption ?? "";
    const isPrivate = m.chat.type === "private";
    if (!isPrivate && !this.addressed(m, text)) return;
    const images = m.photo?.length ? await this.photo(m.photo) : [];
    if (!text && images.length === 0) return;
    const title = m.chat.title ?? (m.chat.username ? `@${m.chat.username}` : (m.chat.first_name ?? "Telegram chat"));
    ctx.receive({
      conversation: {
        externalId: `${m.chat.id}${m.message_thread_id ? `:${m.message_thread_id}` : ""}`,
        title,
        reply: { chatId: m.chat.id, ...(m.message_thread_id ? { threadId: m.message_thread_id } : {}) },
      },
      sender: sender(m.from),
      text: this.me?.username ? text.replace(new RegExp(`@${this.me.username}\\b`, "gi"), "").trim() || text : text,
      ...(images.length ? { images } : {}),
    });
  }

  /** In groups: a mention of the bot, a reply to it, or a command. */
  private addressed(m: TgMessage, text: string): boolean {
    if (m.reply_to_message?.from?.id === this.me?.id) return true;
    if (this.me?.username && text.toLowerCase().includes(`@${this.me.username.toLowerCase()}`)) return true;
    return text.startsWith("/start ");
  }

  /** The largest size of a photo, as base64. */
  private async photo(sizes: NonNullable<TgMessage["photo"]>): Promise<{ mediaType: string; data: string }[]> {
    const best = [...sizes].filter((p) => (p.file_size ?? 0) <= MAX_PHOTO_BYTES).sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (!best) return [];
    const file = await this.call<{ file_path?: string }>("getFile", { file_id: best.file_id });
    if (!file.file_path) return [];
    const res = await fetch(`${this.apiBase}/file/bot${this.token}/${file.file_path}`, { signal: this.abort.signal });
    if (!res.ok) return [];
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_PHOTO_BYTES) return [];
    const mediaType = /\.png$/i.test(file.file_path) ? "image/png" : /\.webp$/i.test(file.file_path) ? "image/webp" : "image/jpeg";
    return [{ mediaType, data: bytes.toString("base64") }];
  }

  // ---------- the Bot API ----------

  private async call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
    const timeout = method === "getUpdates" ? (POLL_SECONDS + 10) * 1000 : 30_000;
    const res = await fetch(`${this.apiBase}/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(timeout)]),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string; error_code?: number };
    if (!data.ok) throw new TelegramError(`Telegram ${method}: ${data.description ?? `HTTP ${res.status}`}`, data.error_code ?? res.status);
    return data.result as T;
  }
}

function sender(u: TgUser): Sender {
  const name = [u.first_name, u.last_name].filter(Boolean).join(" ");
  return { externalId: String(u.id), label: u.username ? `@${u.username}` : name || String(u.id) };
}

export function telegramFactory(apiBase: string): AdapterFactory {
  return {
    kind: "telegram",
    label: "Telegram",
    check(credentials) {
      const token = String((credentials as { token?: unknown })?.token ?? "").trim();
      if (!/^\d{5,}:[\w-]{30,}$/.test(token)) throw new ChannelError("A Telegram bot token looks like 123456789:AA… (from @BotFather).");
      return { credentials: { token }, settings: {} };
    },
    create: (credentials) => new TelegramAdapter(credentials.token, apiBase.replace(/\/+$/, "")),
    linkHint: (code) => `Send "/start ${code}" to your bot in Telegram (or open t.me/<your bot>?start=${code}).`,
  };
}
