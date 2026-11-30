// Slack: Socket Mode (apps.connections.open gives a WebSocket URL), so no
// public URL is needed. Direct messages pass; in channels the bot hears
// mentions (app_mention). Each Slack thread is one conversation. Approvals are
// Block Kit buttons.

import type { Decision } from "../agent/runner.ts";
import { slackMrkdwn } from "./format.ts";
import { type AdapterFactory, ChannelError } from "./manager.ts";
import { type AdapterContext, type ApprovalPrompt, type ChannelAdapter, type ConversationRef, type Sender, splitText } from "./types.ts";

const MAX_TEXT = 3900;
const MAX_FILE_BYTES = 5_000_000;
const LABELS: Record<string, string> = { allow: "Allow once", run: "For this task", always: "Always", deny: "Deny" };
const DONE: Record<string, string> = {
  approved: "Allowed.",
  denied: "Denied.",
  expired: "No answer in time; it did not run.",
  cancelled: "Cancelled.",
};

interface SlackEvent {
  type: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  channel: string;
  channel_type?: string;
  ts: string;
  thread_ts?: string;
  files?: { mimetype?: string; size?: number; url_private?: string }[];
}

export class SlackError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export class SlackAdapter implements ChannelAdapter {
  private ws: WebSocket | null = null;
  private stopped = false;
  private botUserId = "";
  private team = "";
  private failures = 0;
  private names = new Map<string, string>();
  private channelNames = new Map<string, string>();
  private prompts = new Map<string, { channel: string; ts: string; title: string }>();

  constructor(
    private botToken: string,
    private appToken: string,
    private apiBase: string,
  ) {}

  async start(ctx: AdapterContext) {
    this.stopped = false;
    const auth = await this.call<{ user_id: string; team: string }>("auth.test", {});
    this.botUserId = auth.user_id;
    this.team = auth.team;
    await this.connect(ctx);
  }

  async stop() {
    this.stopped = true;
    this.ws?.close();
    this.ws = null;
  }

  async send(c: ConversationRef, text: string) {
    for (const part of splitText(text, MAX_TEXT)) {
      await this.call("chat.postMessage", {
        channel: c.reply.channel,
        text: slackMrkdwn(part),
        ...(c.reply.threadTs ? { thread_ts: c.reply.threadTs } : {}),
      });
    }
  }

  async sendApproval(c: ConversationRef, prompt: ApprovalPrompt) {
    const text = `Allow: ${prompt.title}?`;
    const sent = await this.call<{ ts: string; channel: string }>("chat.postMessage", {
      channel: c.reply.channel,
      ...(c.reply.threadTs ? { thread_ts: c.reply.threadTs } : {}),
      text,
      blocks: [
        { type: "section", text: { type: "plain_text", text } },
        {
          type: "actions",
          elements: prompt.decisions.map((d) => ({
            type: "button",
            action_id: `openbot_${d}`,
            text: { type: "plain_text", text: LABELS[d] ?? d },
            value: `${prompt.id}:${d}`,
            ...(d === "allow" ? { style: "primary" } : d === "deny" ? { style: "danger" } : {}),
          })),
        },
      ],
    });
    this.prompts.set(prompt.id, { channel: sent.channel ?? String(c.reply.channel), ts: sent.ts, title: prompt.title });
  }

  async approvalResolved(_c: ConversationRef, approvalId: string, status: string) {
    const p = this.prompts.get(approvalId);
    if (!p) return;
    this.prompts.delete(approvalId);
    const text = `${p.title}: ${DONE[status] ?? status}`;
    await this.call("chat.update", {
      channel: p.channel,
      ts: p.ts,
      text,
      blocks: [{ type: "section", text: { type: "plain_text", text } }],
    }).catch(() => {});
  }

  // ---------- Socket Mode ----------

  private async connect(ctx: AdapterContext) {
    const { url } = await this.call<{ url: string }>("apps.connections.open", {}, this.appToken);
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onmessage = (ev) => void this.onFrame(ctx, ws, String(ev.data)).catch((err) => ctx.log(`could not handle a Slack message: ${err}`));
    ws.onclose = () => {
      if (this.stopped || this.ws !== ws) return;
      this.failures++;
      ctx.status("error", "Disconnected from Slack; reconnecting.");
      setTimeout(() => this.reconnect(ctx), Math.min(60_000, 1000 * 2 ** Math.min(this.failures, 6)));
    };
  }

  private reconnect(ctx: AdapterContext) {
    if (this.stopped) return;
    const old = this.ws;
    this.ws = null;
    old?.close();
    this.connect(ctx).catch((err) => {
      this.failures++;
      ctx.status("error", err instanceof Error ? err.message : String(err));
      setTimeout(() => this.reconnect(ctx), Math.min(60_000, 1000 * 2 ** Math.min(this.failures, 6)));
    });
  }

  private async onFrame(ctx: AdapterContext, ws: WebSocket, raw: string) {
    const env = JSON.parse(raw) as { type: string; envelope_id?: string; payload?: any; reason?: string };
    // Slack wants every envelope acknowledged at once.
    if (env.envelope_id) ws.send(JSON.stringify({ envelope_id: env.envelope_id }));
    switch (env.type) {
      case "hello":
        this.failures = 0;
        ctx.status("connected", this.team);
        return;
      case "disconnect":
        this.reconnect(ctx);
        return;
      case "events_api":
        return this.onEvent(ctx, env.payload?.event as SlackEvent | undefined);
      case "interactive":
        return this.onAction(ctx, env.payload);
    }
  }

  private async onEvent(ctx: AdapterContext, e: SlackEvent | undefined) {
    if (!e?.user || e.bot_id || e.user === this.botUserId) return;
    if (e.subtype && e.subtype !== "file_share") return;
    const dm = e.type === "message" && e.channel_type === "im";
    if (!dm && e.type !== "app_mention") return;
    const text = (e.text ?? "").replace(new RegExp(`<@${this.botUserId}>`, "g"), "").trim();
    const images = await this.images(e.files ?? []);
    if (!text && images.length === 0) return;
    // In channels every mention starts (or continues) a thread; DMs are one conversation unless threaded.
    const root = e.thread_ts ?? (dm ? undefined : e.ts);
    const title = dm ? "Direct message" : `#${await this.channelName(e.channel)}`;
    ctx.receive({
      conversation: {
        externalId: root ? `${e.channel}:${root}` : e.channel,
        title: root && !dm ? `${title} thread` : title,
        reply: { channel: e.channel, ...(root ? { threadTs: root } : {}) },
      },
      sender: await this.sender(e.user),
      text,
      ...(images.length ? { images } : {}),
    });
  }

  private async onAction(ctx: AdapterContext, p: any) {
    if (p?.type !== "block_actions") return;
    const action = p.actions?.[0];
    const [approvalId, decision] = String(action?.value ?? "").split(":");
    if (!approvalId || !p.user?.id) return;
    const ok = ctx.answer(approvalId, decision as Decision, await this.sender(p.user.id));
    if (!ok) {
      await this.call("chat.postEphemeral", {
        channel: p.channel?.id ?? p.container?.channel_id,
        user: p.user.id,
        text: "Only the bot's owner can answer this.",
      }).catch(() => {});
    }
  }

  private async images(files: NonNullable<SlackEvent["files"]>): Promise<{ mediaType: string; data: string }[]> {
    const out: { mediaType: string; data: string }[] = [];
    for (const f of files) {
      if (!f.url_private || !f.mimetype?.startsWith("image/") || (f.size ?? 0) > MAX_FILE_BYTES) continue;
      const res = await fetch(f.url_private, { headers: { authorization: `Bearer ${this.botToken}` } }).catch(() => null);
      if (!res?.ok) continue;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length <= MAX_FILE_BYTES) out.push({ mediaType: f.mimetype, data: bytes.toString("base64") });
    }
    return out;
  }

  private async sender(userId: string): Promise<Sender> {
    let name = this.names.get(userId);
    if (!name) {
      const info = await this.call<{ user?: { name?: string; real_name?: string; profile?: { display_name?: string } } }>("users.info", {
        user: userId,
      }).catch(() => null);
      name = info?.user?.profile?.display_name || info?.user?.real_name || info?.user?.name || userId;
      this.names.set(userId, name);
    }
    return { externalId: userId, label: name };
  }

  private async channelName(channel: string): Promise<string> {
    let name = this.channelNames.get(channel);
    if (!name) {
      const info = await this.call<{ channel?: { name?: string } }>("conversations.info", { channel }).catch(() => null);
      name = info?.channel?.name ?? channel;
      this.channelNames.set(channel, name);
    }
    return name;
  }

  // ---------- the Web API ----------

  private async call<T = Record<string, unknown>>(method: string, body: Record<string, unknown>, token = this.botToken): Promise<T> {
    const res = await fetch(`${this.apiBase}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string } & T;
    if (!data.ok) {
      const code = data.error ?? `HTTP ${res.status}`;
      const why =
        code === "invalid_auth" || code === "not_authed"
          ? `Slack rejected the ${token === this.appToken ? "app" : "bot"} token`
          : `Slack ${method} failed`;
      throw new SlackError(`${why} (${code}).`, code);
    }
    return data;
  }
}

export function slackFactory(apiBase: string): AdapterFactory {
  return {
    kind: "slack",
    label: "Slack",
    check(credentials) {
      const c = (credentials ?? {}) as { botToken?: unknown; appToken?: unknown };
      const botToken = String(c.botToken ?? "").trim();
      const appToken = String(c.appToken ?? "").trim();
      if (!botToken.startsWith("xoxb-")) throw new ChannelError("The bot token starts with xoxb- (OAuth & Permissions in your Slack app).");
      if (!appToken.startsWith("xapp-"))
        throw new ChannelError("The app-level token starts with xapp- (Basic Information, with connections:write).");
      return { credentials: { botToken, appToken }, settings: {} };
    },
    create: (credentials) => new SlackAdapter(credentials.botToken, credentials.appToken, apiBase.replace(/\/+$/, "")),
    linkHint: (code) => `Send ${code} to the bot in a direct message in Slack.`,
  };
}
