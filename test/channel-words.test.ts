// What the apps say about a channel and what adding one sends (src/client/channels.ts), the same in the web
// app and on the phone.

import { describe, expect, test } from "bun:test";
import { channelBody, channelStatus, codeNote } from "../src/client/channels.ts";
import type { ChannelDTO } from "../src/shared/api.ts";

const channel = (status: string) => ({ status }) as ChannelDTO;

describe("a channel's words", () => {
  test("how it stands", () => {
    expect(["connected", "error", "stopped", "starting"].map((s) => channelStatus(channel(s)))).toEqual([
      "Connected",
      "Not working",
      "Off",
      "Connecting…",
    ]);
  });

  test("what a one-time code is for", () => {
    expect(codeNote("owner")).toBe("The code works once, for 15 minutes.");
    expect(codeNote("guest")).toBe("The code works once, for 15 minutes, and links someone else as a guest.");
  });

  test("adding one sends its service's fields, named by the service when left unnamed", () => {
    expect(channelBody("telegram", " ", { token: "1:AA" }, "Pal")).toEqual({
      kind: "telegram",
      name: "Telegram",
      credentials: { token: "1:AA" },
    });
    expect(channelBody("slack", "Work", { botToken: "xoxb-1", appToken: "xapp-1" }, "Pal")).toEqual({
      kind: "slack",
      name: "Work",
      credentials: { botToken: "xoxb-1", appToken: "xapp-1" },
    });
    // Email: the ports and security as typed, else the usual ones; the bot's name as the sender's.
    expect(
      channelBody(
        "email",
        "",
        { address: "pal@example.com", password: "pw", imapHost: "imap.x", smtpHost: "smtp.x", smtpPort: "587" },
        "Pal",
      ),
    ).toEqual({
      kind: "email",
      name: "Email",
      credentials: { password: "pw" },
      settings: {
        address: "pal@example.com",
        displayName: "Pal",
        imapHost: "imap.x",
        imapPort: 993,
        imapSecurity: "tls",
        smtpHost: "smtp.x",
        smtpPort: 587,
        smtpSecurity: "tls",
      },
    });
  });
});
