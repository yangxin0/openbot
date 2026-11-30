// Fake IMAP and SMTP servers for tests: just enough of each protocol for
// imapflow and nodemailer (LOGIN, SELECT, UID FETCH with literals, IDLE with
// EXISTS pushes, NOOP; EHLO, AUTH PLAIN, MAIL, RCPT, DATA). No TLS.

import type { Socket, TCPSocketListener } from "bun";

export interface StoredMail {
  uid: number;
  raw: string;
  seen: boolean;
}

export class FakeImap {
  mailbox: StoredMail[] = [];
  commands: string[] = [];
  private nextUid = 1;
  private idlers = new Set<{ socket: Socket<unknown>; tag: string }>();
  /** How many messages each client has been told about. */
  private known = new WeakMap<object, number>();
  private server: TCPSocketListener<unknown> | null = null;
  supportsIdle = true;

  constructor(
    readonly user: string,
    readonly pass: string,
  ) {}

  get port(): number {
    return this.server?.port ?? 0;
  }

  start(): this {
    const buffers = new WeakMap<object, string>();
    this.server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (s) => {
          s.write(`* OK [CAPABILITY ${this.caps()}] Fake IMAP ready\r\n`);
        },
        data: (s, data) => {
          let buf = (buffers.get(s) ?? "") + data.toString();
          let nl = buf.indexOf("\r\n");
          while (nl >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 2);
            this.command(s, line);
            nl = buf.indexOf("\r\n");
          }
          buffers.set(s, buf);
        },
        close: (s) => {
          for (const i of this.idlers) if (i.socket === s) this.idlers.delete(i);
        },
      },
    });
    return this;
  }

  stop() {
    this.server?.stop(true);
  }

  /** A message arrives: stored, and every IDLE-ing client hears about it. */
  deliver(raw: string) {
    this.mailbox.push({ uid: this.nextUid++, raw: raw.replace(/\r?\n/g, "\r\n"), seen: false });
    for (const i of this.idlers) this.announce(i.socket);
  }

  /** Like real servers, a client hears of new mail during IDLE or with its next command. */
  private announce(s: Socket<unknown>) {
    if ((this.known.get(s) ?? -1) < 0 || this.known.get(s) === this.mailbox.length) return;
    this.known.set(s, this.mailbox.length);
    s.write(`* ${this.mailbox.length} EXISTS\r\n`);
  }

  private caps() {
    return `IMAP4rev1 UIDPLUS${this.supportsIdle ? " IDLE" : ""}`;
  }

  private command(s: Socket<unknown>, line: string) {
    // DONE ends an IDLE.
    if (line.toUpperCase() === "DONE") {
      for (const i of this.idlers) {
        if (i.socket === s) {
          this.idlers.delete(i);
          s.write(`${i.tag} OK IDLE terminated\r\n`);
        }
      }
      return;
    }
    this.commands.push(line.replace(/LOGIN (\S+) .+/i, "LOGIN $1 ***"));
    const m = /^(\S+) (UID )?(\S+) ?(.*)$/i.exec(line);
    if (!m) return;
    const [, tag, uidPrefix, verbRaw, args] = m;
    const verb = verbRaw.toUpperCase();
    const ok = (text = "completed") => {
      this.announce(s);
      s.write(`${tag} OK ${text}\r\n`);
    };
    switch (verb) {
      case "CAPABILITY":
        s.write(`* CAPABILITY ${this.caps()}\r\n`);
        return ok();
      case "LOGIN": {
        const [user, pass] = args.split(" ").map((x) => x.replace(/^"|"$/g, ""));
        if (user !== this.user || pass !== this.pass) return s.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
        return ok(`[CAPABILITY ${this.caps()}] Logged in`);
      }
      case "ID":
        s.write("* ID NIL\r\n");
        return ok();
      case "ENABLE":
      case "NOOP":
      case "CHECK":
        return ok();
      case "NAMESPACE":
        s.write('* NAMESPACE (("" "/")) NIL NIL\r\n');
        return ok();
      case "LIST":
      case "LSUB":
        s.write('* LIST () "/" INBOX\r\n');
        return ok();
      case "SELECT":
      case "EXAMINE":
        s.write("* FLAGS (\\Seen \\Answered)\r\n");
        s.write(`* ${this.mailbox.length} EXISTS\r\n* 0 RECENT\r\n`);
        this.known.set(s, this.mailbox.length);
        s.write("* OK [UIDVALIDITY 7] UIDs valid\r\n");
        s.write(`* OK [UIDNEXT ${this.nextUid}] Predicted next UID\r\n`);
        s.write("* OK [PERMANENTFLAGS (\\Seen \\Answered \\*)] Limited\r\n");
        return ok(`[READ-WRITE] ${verb} completed`);
      case "STATUS":
        s.write(`* STATUS INBOX (MESSAGES ${this.mailbox.length} UIDNEXT ${this.nextUid} UIDVALIDITY 7)\r\n`);
        return ok();
      case "SEARCH": {
        const unseen = /UNSEEN/i.test(args);
        const hits = this.mailbox.filter((x) => !unseen || !x.seen).map((x, i) => (uidPrefix ? x.uid : i + 1));
        s.write(`* SEARCH${hits.length ? ` ${hits.join(" ")}` : ""}\r\n`);
        return ok();
      }
      case "FETCH": {
        const [range] = args.split(" ");
        for (const [i, mail] of this.mailbox.entries()) {
          if (!inRange(range, uidPrefix ? mail.uid : i + 1, uidPrefix ? this.nextUid - 1 : this.mailbox.length)) continue;
          const wantsBody = /BODY(\.PEEK)?\[\]/i.test(args);
          const body = wantsBody ? ` BODY[] {${Buffer.byteLength(mail.raw)}}\r\n${mail.raw}` : "";
          s.write(`* ${i + 1} FETCH (UID ${mail.uid} FLAGS (${mail.seen ? "\\Seen" : ""})${body})\r\n`);
          if (/BODY\[\]/i.test(args) && !/PEEK/i.test(args)) mail.seen = true;
        }
        return ok();
      }
      case "STORE": {
        const [range] = args.split(" ");
        for (const [i, mail] of this.mailbox.entries()) {
          if (inRange(range, uidPrefix ? mail.uid : i + 1, uidPrefix ? this.nextUid - 1 : this.mailbox.length) && /\\Seen/i.test(args))
            mail.seen = true;
        }
        return ok();
      }
      case "IDLE":
        if (!this.supportsIdle) return s.write(`${tag} BAD IDLE not supported\r\n`);
        this.idlers.add({ socket: s, tag });
        s.write("+ idling\r\n");
        return this.announce(s);
      case "LOGOUT":
        s.write("* BYE logging out\r\n");
        ok();
        return s.end();
      default:
        return s.write(`${tag} BAD unknown command\r\n`);
    }
  }
}

/** "1:*", "3", "2:4,7" against one number. */
function inRange(range: string, n: number, max: number): boolean {
  return range.split(",").some((part) => {
    const [a, b] = part.split(":");
    const lo = a === "*" ? max : Number(a);
    const hi = b === undefined ? lo : b === "*" ? Math.max(max, lo) : Number(b);
    return n >= Math.min(lo, hi) && n <= Math.max(lo, hi);
  });
}

export interface SentMail {
  from: string;
  to: string[];
  data: string;
}

export class FakeSmtp {
  sent: SentMail[] = [];
  private server: TCPSocketListener<unknown> | null = null;

  constructor(
    readonly user: string,
    readonly pass: string,
  ) {}

  get port(): number {
    return this.server?.port ?? 0;
  }

  start(): this {
    const state = new WeakMap<object, { buf: string; data: boolean; from: string; to: string[]; body: string[] }>();
    this.server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: (s) => {
          state.set(s, { buf: "", data: false, from: "", to: [], body: [] });
          s.write("220 fake.smtp ESMTP ready\r\n");
        },
        data: (s, chunk) => {
          const st = state.get(s)!;
          st.buf += chunk.toString();
          let nl = st.buf.indexOf("\r\n");
          while (nl >= 0) {
            const line = st.buf.slice(0, nl);
            st.buf = st.buf.slice(nl + 2);
            this.line(s, st, line);
            nl = st.buf.indexOf("\r\n");
          }
        },
      },
    });
    return this;
  }

  stop() {
    this.server?.stop(true);
  }

  private line(s: Socket<unknown>, st: { data: boolean; from: string; to: string[]; body: string[] }, line: string) {
    if (st.data) {
      if (line === ".") {
        st.data = false;
        this.sent.push({ from: st.from, to: st.to, data: st.body.join("\r\n") });
        st.body = [];
        st.to = [];
        return s.write("250 OK queued\r\n");
      }
      st.body.push(line.startsWith("..") ? line.slice(1) : line);
      return;
    }
    const verb = line.split(" ")[0].toUpperCase();
    if (verb === "EHLO") return s.write("250-fake.smtp\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
    if (verb === "HELO") return s.write("250 fake.smtp\r\n");
    if (verb === "AUTH") {
      const plain = Buffer.from(line.split(" ")[2] ?? "", "base64")
        .toString()
        .split("\0");
      return s.write(
        plain[1] === this.user && plain[2] === this.pass ? "235 Authentication successful\r\n" : "535 Authentication failed\r\n",
      );
    }
    if (verb === "MAIL") {
      st.from = /<([^>]*)>/.exec(line)?.[1] ?? "";
      return s.write("250 OK\r\n");
    }
    if (verb === "RCPT") {
      st.to.push(/<([^>]*)>/.exec(line)?.[1] ?? "");
      return s.write("250 OK\r\n");
    }
    if (verb === "DATA") {
      st.data = true;
      return s.write("354 End data with <CR><LF>.<CR><LF>\r\n");
    }
    if (verb === "RSET" || verb === "NOOP") return s.write("250 OK\r\n");
    if (verb === "QUIT") {
      s.write("221 Bye\r\n");
      return s.end();
    }
    return s.write("502 Not implemented\r\n");
  }
}
