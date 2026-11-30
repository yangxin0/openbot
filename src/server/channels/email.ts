// Email: IMAP for incoming mail (IDLE, with a periodic check as fallback) and
// SMTP for replies. A From address is trusted only when the receiving
// server's Authentication-Results show DKIM, SPF or DMARC passing for it.
// Replies keep the thread (In-Reply-To, References) and quoted text is trimmed.

import { ImapFlow } from "imapflow";
import nodemailer, { type Transporter } from "nodemailer";
import PostalMime from "postal-mime";
import { z } from "zod";
import { plainText } from "./format.ts";
import { type AdapterFactory, ChannelError } from "./manager.ts";
import type { AdapterContext, ChannelAdapter, ConversationRef } from "./types.ts";

const MAX_IMAGE_BYTES = 5_000_000;
const CHECK_EVERY_MS = 60_000;

const security = z.enum(["tls", "starttls", "none"]);
const settingsSchema = z.object({
  address: z.email(),
  username: z.string().min(1).max(200).optional(),
  displayName: z.string().max(100).optional(),
  imapHost: z.string().min(1).max(200),
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapSecurity: security.default("tls"),
  smtpHost: z.string().min(1).max(200),
  smtpPort: z.number().int().min(1).max(65535).default(465),
  smtpSecurity: security.default("tls"),
  mailbox: z.string().min(1).max(200).default("INBOX"),
  /** Off only for mail servers that add no Authentication-Results (then anyone can claim any From). */
  requireSenderAuth: z.boolean().default(true),
});
type Settings = z.infer<typeof settingsSchema>;

export class EmailAdapter implements ChannelAdapter {
  private imap: ImapFlow | null = null;
  private smtp: Transporter | null = null;
  private stopped = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking: Promise<void> = Promise.resolve();

  constructor(
    private s: Settings,
    private password: string,
  ) {}

  async start(ctx: AdapterContext) {
    this.stopped = false;
    const user = this.s.username ?? this.s.address;
    this.smtp = nodemailer.createTransport({
      host: this.s.smtpHost,
      port: this.s.smtpPort,
      secure: this.s.smtpSecurity === "tls",
      requireTLS: this.s.smtpSecurity === "starttls",
      ignoreTLS: this.s.smtpSecurity === "none",
      auth: { user, pass: this.password },
    });
    await this.connect(ctx);
    // IDLE tells about new mail at once; this catches anything it missed.
    this.timer = setInterval(() => this.check(ctx), CHECK_EVERY_MS);
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    const imap = this.imap;
    this.imap = null;
    await imap?.logout().catch(() => imap.close());
    this.smtp?.close();
  }

  async send(c: ConversationRef, text: string) {
    const r = c.reply as { to: string; subject?: string; messageId?: string; references?: string[] };
    const subject = r.subject ? (/^re:/i.test(r.subject) ? r.subject : `Re: ${r.subject}`) : "Re:";
    await this.smtp?.sendMail({
      from: this.s.displayName ? { name: this.s.displayName, address: this.s.address } : this.s.address,
      to: r.to,
      subject,
      text: plainText(text),
      ...(r.messageId ? { inReplyTo: r.messageId } : {}),
      ...(r.references?.length ? { references: r.references.join(" ") } : {}),
      // Tells other systems not to answer automatically, which prevents mail loops.
      headers: { "Auto-Submitted": "auto-replied" },
    });
  }

  // ---------- IMAP ----------

  private async connect(ctx: AdapterContext) {
    const imap = new ImapFlow({
      host: this.s.imapHost,
      port: this.s.imapPort,
      secure: this.s.imapSecurity === "tls",
      doSTARTTLS: this.s.imapSecurity === "starttls" ? true : this.s.imapSecurity === "none" ? false : undefined,
      auth: { user: this.s.username ?? this.s.address, pass: this.password },
      logger: false,
      // We start IDLE ourselves as soon as the connection is free (imapflow's own IDLE waits 15 s,
      // and the two together could queue an IDLE between a fetch and its flag change).
      disableAutoIdle: true,
      // Servers may drop an IDLE after about 29 minutes; restart it before that.
      maxIdleTime: 25 * 60_000,
    });
    imap.on("exists", () => this.check(ctx));
    imap.on("error", (err: Error) => ctx.log(`IMAP: ${err.message}`));
    imap.on("close", () => {
      if (this.stopped || this.imap !== imap) return;
      ctx.status("error", "The mail server closed the connection; reconnecting.");
      setTimeout(() => this.reconnect(ctx), 5000);
    });
    try {
      await imap.connect();
    } catch (err) {
      const e = err as { authenticationFailed?: boolean; message?: string };
      throw new Error(
        e.authenticationFailed ? "The mail server rejected the username or password." : `Could not reach the mail server: ${e.message}`,
      );
    }
    await imap.mailboxOpen(this.s.mailbox);
    this.imap = imap;
    // The first time (or after the mailbox was rebuilt), start after the mail already there.
    const box = imap.mailbox as { uidValidity: bigint | number; uidNext: number };
    const state = ctx.state.get();
    if (state.uidValidity !== String(box.uidValidity)) ctx.state.set({ uidValidity: String(box.uidValidity), lastUid: box.uidNext - 1 });
    ctx.status("connected", this.s.address);
    await this.check(ctx);
    void this.idle(imap);
  }

  private reconnect(ctx: AdapterContext) {
    if (this.stopped) return;
    this.connect(ctx).catch((err) => {
      ctx.status("error", err instanceof Error ? err.message : String(err));
      setTimeout(() => this.reconnect(ctx), 30_000);
    });
  }

  /**
   * Stays in IDLE whenever the connection is free; a fetch breaks it, and it
   * starts again once the fetch is done. Ends when this connection closes.
   */
  private async idle(imap: ImapFlow) {
    while (!this.stopped && this.imap === imap && imap.usable) {
      try {
        await imap.idle({ whenFree: true });
      } catch {
        if (!imap.usable) return;
        await Bun.sleep(1000);
      }
      await Bun.sleep(50);
    }
  }

  /** Handles new mail, one check at a time. */
  private check(ctx: AdapterContext): Promise<void> {
    this.checking = this.checking.then(() => this.fetchNew(ctx)).catch((err) => ctx.log(`could not read new mail: ${err}`));
    return this.checking;
  }

  private async fetchNew(ctx: AdapterContext) {
    const imap = this.imap;
    if (!imap || this.stopped) return;
    const lastUid = Number(ctx.state.get().lastUid ?? 0);
    const mails: { uid: number; source: Buffer }[] = [];
    for await (const m of imap.fetch(`${lastUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
      // "n:*" also returns the last message when nothing is newer.
      if (m.uid > lastUid && m.source) mails.push({ uid: m.uid, source: m.source });
    }
    for (const m of mails.sort((a, b) => a.uid - b.uid)) {
      await this.handle(ctx, m.source).catch((err) => ctx.log(`could not handle message ${m.uid}: ${err}`));
      await imap.messageFlagsAdd(String(m.uid), ["\\Seen"], { uid: true }).catch(() => {});
      ctx.state.set({ lastUid: m.uid });
    }
  }

  private async handle(ctx: AdapterContext, source: Buffer) {
    const mail = await PostalMime.parse(source);
    const from = mail.from && "address" in mail.from ? mail.from : null;
    const address = from?.address?.toLowerCase();
    if (!address || address === this.s.address.toLowerCase()) return;
    const header = (key: string) => mail.headers.find((h) => h.key === key)?.value;
    // Never answer automatic mail (out-of-office, bounces, lists): it makes loops.
    const auto = header("auto-submitted");
    if ((auto && auto.toLowerCase() !== "no") || header("x-autoreply") || /bulk|list|junk/i.test(header("precedence") ?? "")) return;

    const references = (mail.references ?? "").split(/\s+/).filter(Boolean);
    const messageId = mail.messageId ?? `<${crypto.randomUUID()}@openbot>`;
    const root = (references[0] ?? mail.inReplyTo ?? messageId).toLowerCase();
    const subject = mail.subject ?? "";
    const text = trimQuoted(mail.text ?? htmlToText(mail.html ?? ""));
    const images = mail.attachments
      .filter((a) => a.mimeType.startsWith("image/") && typeof a.content !== "string" && a.content.byteLength <= MAX_IMAGE_BYTES)
      .map((a) => ({ mediaType: a.mimeType, data: Buffer.from(a.content as ArrayBuffer).toString("base64") }));
    ctx.receive({
      conversation: {
        externalId: root,
        title: subject.replace(/^((re|fwd?|aw|sv):\s*)+/i, "").trim() || "(no subject)",
        reply: { to: address, subject, messageId, references: [...references, messageId] },
      },
      sender: { externalId: address, label: from?.name ? `${from.name} <${address}>` : address },
      // The subject says what a new thread is about; on replies it is only "Re: ...".
      text: subject && !mail.inReplyTo && references.length === 0 && !text.includes(subject) ? `${subject}\n${text}`.trim() : text,
      ...(images.length ? { images } : {}),
      authenticated: !this.s.requireSenderAuth || senderVerified(mail.headers, address),
    });
  }
}

/**
 * Whether the receiving server vouches for the From address: the topmost
 * Authentication-Results (added by our own mail server) shows DMARC passing,
 * or DKIM or SPF passing for the From domain.
 */
export function senderVerified(headers: { key: string; value: string }[], fromAddress: string): boolean {
  const results = headers.find((h) => h.key === "authentication-results")?.value.toLowerCase();
  const domain = fromAddress.split("@")[1]?.toLowerCase();
  if (!results || !domain) return false;
  const aligned = (d: string) => d === domain || domain.endsWith(`.${d}`) || d.endsWith(`.${domain}`);
  if (/\bdmarc=pass\b/.test(results)) return true;
  for (const m of results.matchAll(/\bdkim=pass\b[^;]*?\bheader\.[di]=@?([\w.-]+)/g)) if (aligned(m[1])) return true;
  const spf = /\bspf=pass\b[^;]*?\bsmtp\.mailfrom=(?:[^@;\s]*@)?([\w.-]+)/.exec(results)?.[1];
  return !!spf && aligned(spf);
}

/** The new part of a reply: quoted history and signatures go. */
export function trimQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = lines[i + 1] ?? "";
    if (/^On .{4,300}wrote:\s*$/.test(line) || (/^On .{4,300}$/.test(line) && /^.{0,120}wrote:\s*$/.test(nextLine))) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^_{10,}\s*$/.test(line) && /^From:/i.test(nextLine)) break;
    if (/^From: .+/i.test(line) && /^(Sent|Date): /i.test(nextLine)) break;
    if (line === "-- ") break;
    if (line.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}

function htmlToText(html: string): string {
  return html
    .replace(/<(br|\/p|\/div|\/li)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export const emailFactory: AdapterFactory = {
  kind: "email",
  label: "Email",
  check(credentials, settings) {
    const password = String((credentials as { password?: unknown })?.password ?? "");
    if (!password) throw new ChannelError("The mailbox password is missing.");
    const parsed = settingsSchema.safeParse(settings ?? {});
    if (!parsed.success) throw new ChannelError(z.prettifyError(parsed.error));
    return { credentials: { password }, settings: parsed.data };
  },
  create: (credentials, settings) => new EmailAdapter(settingsSchema.parse(settings), credentials.password),
  linkHint: (code) => `Email ${code} to the bot's address from your own address.`,
};
