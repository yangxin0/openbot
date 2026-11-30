// Email against fake IMAP and SMTP servers: IDLE, skipping old mail, sender
// authentication, linking, threading, quoted text, loops, approvals as links.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type App, startApp } from "../src/server/app.ts";
import { senderVerified, trimQuoted } from "../src/server/channels/email.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ChannelDTO, ThreadDTO } from "../src/shared/api.ts";
import { FakeImap, FakeSmtp } from "./fixtures/fake-mail.ts";

const imap = new FakeImap("bot@x.dev", "mail-pass").start();
const smtp = new FakeSmtp("bot@x.dev", "mail-pass").start();
let app: App;
let cookie = "";
let bot: BotDTO;
let channel: ChannelDTO;
let n = 0;

afterAll(() => {
  imap.stop();
  smtp.stop();
});

const PASS = "Authentication-Results: mx.x.dev; dkim=pass header.d=example.com; spf=pass smtp.mailfrom=alice@example.com";
const FAIL = "Authentication-Results: mx.x.dev; dkim=fail; spf=softfail smtp.mailfrom=evil.test";

function mail(o: { from: string; subject: string; body: string; auth?: string; inReplyTo?: string; extra?: string[] }): string {
  const id = `m${++n}@example.com`;
  imap.deliver(
    [
      ...(o.auth ? [o.auth] : []),
      `From: ${o.from}`,
      "To: Pal <bot@x.dev>",
      `Subject: ${o.subject}`,
      `Message-ID: <${id}>`,
      ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`, `References: ${o.inReplyTo}`] : []),
      ...(o.extra ?? []),
      "Content-Type: text/plain; charset=utf-8",
      "",
      o.body,
    ].join("\n"),
  );
  return `<${id}>`;
}

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

const settings = (port = imap.port) => ({
  address: "bot@x.dev",
  displayName: "Pal",
  imapHost: "127.0.0.1",
  imapPort: port,
  imapSecurity: "none",
  smtpHost: "127.0.0.1",
  smtpPort: smtp.port,
  smtpSecurity: "none",
});
/** Sent mail with quoted-printable soft line breaks undone. */
const sentTo = (to: string) => smtp.sent.filter((m) => m.to.includes(to)).map((m) => ({ ...m, data: m.data.replace(/=\r\n/g, "") }));
const nextMail = (count: number, to: string) => waitFor(() => sentTo(to).length > count && sentTo(to)[count]);

beforeAll(async () => {
  app = await startApp({
    ...loadConfig({}),
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  bot = (await api("POST", "/api/bots", { name: "Pal" })).body;
});

afterAll(() => app.stop());

describe("email", () => {
  test("settings are checked; a wrong password shows an error", async () => {
    expect(
      (
        await api("POST", `/api/bots/${bot.id}/channels`, {
          kind: "email",
          name: "x",
          credentials: { password: "p" },
          settings: { address: "nope" },
        })
      ).status,
    ).toBe(400);
    const wrong = (
      await api("POST", `/api/bots/${bot.id}/channels`, {
        kind: "email",
        name: "x",
        credentials: { password: "wrong" },
        settings: settings(),
      })
    ).body as ChannelDTO;
    const c = await waitFor(async () => {
      const x = (await api("GET", `/api/channels/${wrong.id}`)).body as ChannelDTO;
      return x.status === "error" && x;
    });
    expect(c.statusDetail).toBe("The mail server rejected the username or password.");
    await api("DELETE", `/api/channels/${wrong.id}`);
  });

  test("connects; mail that was there before is left alone", async () => {
    mail({ from: "Alice <alice@example.com>", subject: "old", body: "an old message", auth: PASS });
    channel = (
      await api("POST", `/api/bots/${bot.id}/channels`, {
        kind: "email",
        name: "Mail",
        credentials: { password: "mail-pass" },
        settings: settings(),
      })
    ).body;
    await waitFor(async () => (await api("GET", `/api/channels/${channel.id}`)).body.status === "connected");
    await waitFor(() => imap.commands.some((c) => / IDLE$/.test(c)));
    expect((await api("GET", `/api/channels/${channel.id}`)).body.settings._state).toBeUndefined();
  });

  test("an unverified sender cannot link, a verified one can", async () => {
    const { code } = (await api("POST", `/api/channels/${channel.id}/link-codes`, { role: "owner" })).body;
    mail({ from: "Alice <alice@example.com>", subject: "Link", body: code });
    mail({ from: "Alice <alice@example.com>", subject: "Link", body: code, auth: FAIL });
    await Bun.sleep(300);
    expect(sentTo("alice@example.com")).toEqual([]);

    const id = mail({ from: "Alice <alice@example.com>", subject: "Link", body: code, auth: PASS });
    const reply = await nextMail(0, "alice@example.com");
    expect(reply.data).toContain("Linked. You can talk to Pal here.");
    expect(reply.data).toContain(`In-Reply-To: ${id}`);
    expect(reply.data).toContain("Subject: Re: Link");
    expect(reply.data).toContain("Auto-Submitted: auto-replied");
    expect(reply.data).toMatch(/From: "?Pal"? <bot@x\.dev>/);
    // Handled mail is marked seen; the old message is left as it was.
    expect(imap.mailbox.slice(1).every((m) => m.seen)).toBe(true);
    expect(imap.mailbox[0].seen).toBe(false);
  });

  test("replies keep the thread and quoted text is trimmed", async () => {
    const linkId = `<m${n}@example.com>`;
    const id = mail({
      from: "Alice <alice@example.com>",
      subject: "Re: Link",
      inReplyTo: linkId,
      auth: PASS,
      body: "/say **Hello** there\n\nOn Mon, 30 Nov 2026 at 10:00, Pal <bot@x.dev> wrote:\n> Linked. You can talk to Pal here.",
    });
    const reply = await nextMail(1, "alice@example.com");
    expect(reply.data).toContain("Hello there");
    expect(reply.data).not.toContain("**");
    expect(reply.data).toContain(`In-Reply-To: ${id}`);
    expect(reply.data).toMatch(new RegExp(`References: ${linkId.replace(/[.]/g, "\\.")}\\s+${id.replace(/[.]/g, "\\.")}`));
    // The link and the reply are one conversation.
    const threads = ((await api("GET", `/api/bots/${bot.id}/threads`)).body as ThreadDTO[]).filter((t) => t.kind === "channel");
    expect(threads.map((t) => t.title)).toEqual(["Email: Link"]);
    const stored = (
      app.store.db.query("SELECT content_json FROM messages WHERE thread_id LIKE 'ext:%'").all() as { content_json: string }[]
    )
      .map((r) => r.content_json)
      .join("");
    expect(stored).not.toContain("> Linked.");
  });

  test("automatic mail and the bot's own address are never answered", async () => {
    const count = sentTo("alice@example.com").length;
    mail({
      from: "Alice <alice@example.com>",
      subject: "Out of office",
      body: "/say away",
      auth: PASS,
      extra: ["Auto-Submitted: auto-replied"],
    });
    mail({ from: "Pal <bot@x.dev>", subject: "loop", body: "/say loop", auth: PASS });
    await Bun.sleep(400);
    expect(sentTo("alice@example.com").length).toBe(count);
    expect(sentTo("bot@x.dev")).toEqual([]);
  });

  test("a guest's request waits for approval, answered in the web app", async () => {
    const { code } = (await api("POST", `/api/channels/${channel.id}/link-codes`, { role: "guest" })).body;
    const auth = "Authentication-Results: mx.x.dev; dkim=pass header.d=example.org";
    mail({ from: "Bob <bob@example.org>", subject: "Hi", body: code, auth });
    await nextMail(0, "bob@example.org");
    mail({ from: "Bob <bob@example.org>", subject: "Please", body: "/remember from bob", auth });
    const waiting = await nextMail(1, "bob@example.org");
    expect(waiting.data).toContain(
      "Waiting for approval: Bob <bob@example.org> on Email asks Pal to use memory_save: from bob. Answer it in OpenBot.",
    );
    const [card] = (await api("GET", "/api/approvals")).body;
    await api("PATCH", `/api/approvals/${card.id}`, { decision: "deny" });
    await app.runner.idle(bot.id);
    expect(app.store.memories(bot.id)).toEqual([]);
  });
});

describe("email helpers", () => {
  test("sender verification uses the topmost Authentication-Results", () => {
    const h = (...values: string[]) => values.map((value) => ({ key: "authentication-results", value }));
    expect(senderVerified(h("mx; dmarc=pass header.from=example.com"), "a@example.com")).toBe(true);
    expect(senderVerified(h("mx; dkim=pass header.d=mail.example.com"), "a@example.com")).toBe(true);
    expect(senderVerified(h("mx; dkim=pass header.d=other.test"), "a@example.com")).toBe(false);
    expect(senderVerified(h("mx; spf=pass smtp.mailfrom=bounce@example.com"), "a@example.com")).toBe(true);
    expect(senderVerified(h("mx; spf=fail", "forged; dmarc=pass"), "a@example.com")).toBe(false);
    expect(senderVerified([], "a@example.com")).toBe(false);
  });

  test("quoted history and signatures are trimmed", () => {
    expect(trimQuoted("yes please\n\nOn Tue, 1 Dec 2026, Pal <p@x>\nwrote:\n> old")).toBe("yes please");
    expect(trimQuoted("ok\n-----Original Message-----\nFrom: x")).toBe("ok");
    expect(trimQuoted("ok\n________________________________\nFrom: Pal")).toBe("ok");
    expect(trimQuoted("thanks\n-- \nAlice")).toBe("thanks");
    expect(trimQuoted("a\n> quoted\nb")).toBe("a\nb");
  });
});
