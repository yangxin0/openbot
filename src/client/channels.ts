// A bot's channels in the apps' words: each service's name and setup steps, how a channel stands, and what
// adding one sends. The web app's Channels and the phone's both say these.

import type { ChannelDTO, ChannelKind } from "../shared/api.ts";

export const KIND_LABEL: Record<ChannelKind, string> = { telegram: "Telegram", slack: "Slack", email: "Email", fake: "Test channel" };

/** Setup steps per service, shown when adding a channel. */
export const CHANNEL_GUIDE: Record<string, string[]> = {
  telegram: [
    "In Telegram, open @BotFather, send /newbot and follow the steps.",
    "Copy the token it gives you (it looks like 123456789:AA…) and paste it below.",
    "After adding, press “Link my account” and send the code to your new bot. In groups, add the bot and mention it.",
  ],
  slack: [
    "Create an app at api.slack.com/apps (from scratch) in your workspace.",
    "Socket Mode: turn it on and create an app-level token with connections:write (xapp-…).",
    "OAuth & Permissions: add the bot scopes app_mentions:read, chat:write, im:history, im:read, users:read, channels:read and files:read.",
    "Event Subscriptions: turn on and subscribe the bot to app_mention and message.im. Interactivity: turn on. App Home: allow messages.",
    "Install the app to your workspace and copy the bot token (xoxb-…).",
  ],
  email: [
    "Use a mailbox just for this bot. Most providers need an app password for IMAP and SMTP.",
    "Enter the IMAP (incoming) and SMTP (outgoing) settings from your provider.",
    "Your mail server must add Authentication-Results headers (Gmail, Fastmail, Microsoft 365 and most hosts do), so the bot knows who really wrote.",
  ],
};

export function channelStatus(c: ChannelDTO): string {
  return c.status === "connected" ? "Connected" : c.status === "error" ? "Not working" : c.status === "stopped" ? "Off" : "Connecting…";
}

/** What a one-time code is for, after the service's own hint. */
export const codeNote = (role: string) =>
  `The code works once, for 15 minutes${role === "guest" ? ", and links someone else as a guest" : ""}.`;

/** What adding a channel sends, from the fields typed (keyed as the server names them). */
export function channelBody(kind: ChannelKind, name: string, fields: Record<string, string>, botName: string) {
  const v = (key: string, fallback = "") => fields[key] ?? fallback;
  const body =
    kind === "telegram"
      ? { credentials: { token: v("token") } }
      : kind === "slack"
        ? { credentials: { botToken: v("botToken"), appToken: v("appToken") } }
        : {
            credentials: { password: v("password") },
            settings: {
              address: v("address"),
              ...(v("username") ? { username: v("username") } : {}),
              displayName: v("displayName", botName),
              imapHost: v("imapHost"),
              imapPort: Number(v("imapPort", "993")),
              imapSecurity: v("imapSecurity", "tls"),
              smtpHost: v("smtpHost"),
              smtpPort: Number(v("smtpPort", "465")),
              smtpSecurity: v("smtpSecurity", "tls"),
            },
          };
  return { kind, name: name.trim() || KIND_LABEL[kind], ...body };
}
