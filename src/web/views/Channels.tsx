import { type FormEvent, useEffect, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { loadChannels, toast, useStore } from "../../client/store.ts";
import type { BotDTO, ChannelDTO, ChannelKind } from "../../shared/api.ts";
import { copy, Field, Modal } from "../ui.tsx";

const KIND_LABEL: Record<ChannelKind, string> = { telegram: "Telegram", slack: "Slack", email: "Email", fake: "Test channel" };

/** Setup steps per service, shown in the "Add a channel" dialog. */
const GUIDE: Record<string, string[]> = {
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

export function BotChannels({ bot }: { bot: BotDTO }) {
  const channels = useStore((s) => s.channels[bot.id]);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    loadChannels(bot.id).catch(() => {});
  }, [bot.id]);

  return (
    <section>
      <h2>Channels</h2>
      {channels?.length ? (
        <ul className="channel-list">
          {channels.map((c) => (
            <ChannelRow key={c.id} channel={c} />
          ))}
        </ul>
      ) : (
        <p className="field-hint">Talk to {bot.name} from Telegram, Slack or email, as well as here.</p>
      )}
      <button type="button" className="small" onClick={() => setAdding(true)}>
        Add a channel
      </button>
      {adding ? <AddChannel bot={bot} onClose={() => setAdding(false)} /> : null}
    </section>
  );
}

function ChannelRow({ channel: c }: { channel: ChannelDTO }) {
  const [code, setCode] = useState<{ code: string; hint: string; role: string } | null>(null);
  const act = (p: Promise<unknown>) => p.then(() => loadChannels(c.botId)).catch((err) => toast(errorText(err)));
  const link = async (role: "owner" | "guest") => {
    try {
      setCode(await api.post(`/api/channels/${c.id}/link-codes`, { role }));
    } catch (err) {
      toast(errorText(err));
    }
  };
  const status =
    c.status === "connected" ? "Connected" : c.status === "error" ? "Not working" : c.status === "stopped" ? "Off" : "Connecting…";
  return (
    <li className="channel">
      <div className="channel-head">
        <strong>{c.name}</strong>
        <span className="muted small-text">{KIND_LABEL[c.kind] ?? c.kind}</span>
        <span className={`cap channel-status ${c.status}`}>{status}</span>
      </div>
      {c.status === "error" && c.statusDetail ? <p className="error-text small-text">{c.statusDetail}</p> : null}
      {c.status === "connected" && c.statusDetail ? <p className="muted small-text">As {c.statusDetail}</p> : null}
      {c.senders.length ? (
        <ul className="memory-list">
          {c.senders.map((s) => (
            <li key={s.externalId}>
              <span>
                {s.label}
                {s.isOwner ? <span className="lead-tag"> you</span> : <span className="muted small-text"> asks you before acting</span>}
              </span>
              <button
                type="button"
                className="icon"
                aria-label={`Remove ${s.label}`}
                onClick={() => act(api.del(`/api/channels/${c.id}/senders/${encodeURIComponent(s.externalId)}`))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-hint">Nobody can talk to the bot here yet. Link your account first; messages from anyone else are ignored.</p>
      )}
      {code ? (
        <div className="link-code">
          <code>{code.code}</code>
          <button type="button" className="link" onClick={() => copy(code.code)}>
            Copy
          </button>
          <p className="small-text">
            {code.hint} The code works once, for 15 minutes{code.role === "guest" ? ", and links someone else as a guest" : ""}.
          </p>
        </div>
      ) : null}
      <div className="row-buttons">
        <button type="button" className="small" onClick={() => link("owner")}>
          Link my account
        </button>
        <button
          type="button"
          className="small"
          onClick={() => link("guest")}
          title="Someone else may talk to the bot; you approve anything it does for them"
        >
          Invite a guest
        </button>
        <button type="button" className="small" onClick={() => act(api.patch(`/api/channels/${c.id}`, { enabled: !c.enabled }))}>
          {c.enabled ? "Turn off" : "Turn on"}
        </button>
        <button
          type="button"
          className="danger-outline small"
          onClick={() =>
            confirm(`Remove the channel ${c.name}? Its conversations stay in the bot's history.`) && act(api.del(`/api/channels/${c.id}`))
          }
        >
          Remove
        </button>
      </div>
    </li>
  );
}

function AddChannel({ bot, onClose }: { bot: BotDTO; onClose: () => void }) {
  const [kinds, setKinds] = useState<{ kind: ChannelKind; label: string }[]>([]);
  const [kind, setKind] = useState<ChannelKind>("telegram");
  const [name, setName] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api
      .get<{ kind: ChannelKind; label: string }[]>("/api/channel-kinds")
      .then((k) => setKinds(k.filter((x) => x.kind !== "fake")))
      .catch((err) => setError(errorText(err)));
  }, []);
  const set = (key: string) => (e: { target: { value: string } }) => setFields({ ...fields, [key]: e.target.value });
  const v = (key: string, fallback = "") => fields[key] ?? fallback;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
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
                displayName: v("displayName", bot.name),
                imapHost: v("imapHost"),
                imapPort: Number(v("imapPort", "993")),
                imapSecurity: v("imapSecurity", "tls"),
                smtpHost: v("smtpHost"),
                smtpPort: Number(v("smtpPort", "465")),
                smtpSecurity: v("smtpSecurity", "tls"),
              },
            };
    try {
      await api.post(`/api/bots/${bot.id}/channels`, { kind, name: name.trim() || KIND_LABEL[kind], ...body });
      await loadChannels(bot.id);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const security = (key: string, def: string) => (
    <select value={v(key, def)} onChange={set(key)}>
      <option value="tls">TLS</option>
      <option value="starttls">STARTTLS</option>
      <option value="none">None (local servers only)</option>
    </select>
  );

  return (
    <Modal title={`Add a channel to ${bot.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit} autoComplete="off">
        <Field label="Service">
          <select value={kind} onChange={(e) => setKind(e.target.value as ChannelKind)}>
            {kinds.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
        </Field>
        <ol className="setup-guide">
          {(GUIDE[kind] ?? []).map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
        <Field label="Name" hint="Shown in the bot's settings and thread list.">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={KIND_LABEL[kind]} maxLength={64} />
        </Field>
        {kind === "telegram" ? (
          <Field label="Bot token">
            <input type="password" value={v("token")} onChange={set("token")} required autoComplete="off" placeholder="123456789:AA…" />
          </Field>
        ) : null}
        {kind === "slack" ? (
          <>
            <Field label="Bot token">
              <input type="password" value={v("botToken")} onChange={set("botToken")} required autoComplete="off" placeholder="xoxb-…" />
            </Field>
            <Field label="App-level token">
              <input type="password" value={v("appToken")} onChange={set("appToken")} required autoComplete="off" placeholder="xapp-…" />
            </Field>
          </>
        ) : null}
        {kind === "email" ? (
          <>
            <Field label="The bot's address">
              <input type="email" value={v("address")} onChange={set("address")} required placeholder="pal@example.com" />
            </Field>
            <Field label="Username" hint="Empty: the address.">
              <input value={v("username")} onChange={set("username")} autoComplete="off" />
            </Field>
            <Field label="Password">
              <input type="password" value={v("password")} onChange={set("password")} required autoComplete="new-password" />
            </Field>
            <div className="field-row">
              <Field label="IMAP server">
                <input value={v("imapHost")} onChange={set("imapHost")} required placeholder="imap.example.com" />
              </Field>
              <Field label="Port">
                <input value={v("imapPort", "993")} onChange={set("imapPort")} inputMode="numeric" />
              </Field>
              <Field label="Security">{security("imapSecurity", "tls")}</Field>
            </div>
            <div className="field-row">
              <Field label="SMTP server">
                <input value={v("smtpHost")} onChange={set("smtpHost")} required placeholder="smtp.example.com" />
              </Field>
              <Field label="Port">
                <input value={v("smtpPort", "465")} onChange={set("smtpPort")} inputMode="numeric" />
              </Field>
              <Field label="Security">{security("smtpSecurity", "tls")}</Field>
            </div>
          </>
        ) : null}
        <p className="field-hint">Tokens and passwords are encrypted on the server and never shown again.</p>
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Add channel
          </button>
        </div>
      </form>
    </Modal>
  );
}
