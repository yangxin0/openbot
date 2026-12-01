import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { AdminUserDTO, InviteDTO, ServerOverviewDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { toast, useStore } from "../store.ts";
import { BotMark, copy, Menu, Modal, timeAgo, UserMark } from "../ui.tsx";
import { OtherServers } from "./Settings.tsx";

/** The console's sections; each item names its section in the hash route (#/server/<id>). */
export const CONSOLE_SECTIONS: { id: string; label: string; icon: string }[] = [
  { id: "overview", label: "Overview", icon: "gauge" },
  { id: "people", label: "People", icon: "user" },
  { id: "servers", label: "Other servers", icon: "globe" },
];

/** Extra sections, added by later parts of the console. */
export const MORE_SECTIONS: Record<string, () => ReactNode> = {};

/**
 * The server console: its own page for admins, with the server's sections on
 * the left. Admins see accounts, computers, bots' names and states, usage and
 * health; never anyone's chats.
 */
export function ServerConsole({ section }: { section: string }) {
  const user = useStore((s) => s.user);
  const [overview, setOverview] = useState<ServerOverviewDTO | null>(null);
  const reload = useCallback(() => {
    api
      .get<ServerOverviewDTO>("/api/server")
      .then(setOverview)
      .catch((err) => toast(errorText(err)));
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload when the section changes
  useEffect(reload, [section]);
  if (!user?.isAdmin) return <div className="empty-main">Only the server's admin can open the server console.</div>;
  const current = CONSOLE_SECTIONS.find((s) => s.id === section) ?? CONSOLE_SECTIONS[0];
  const flagged = new Set(overview?.attention.map((a) => a.section));

  return (
    <div className="console">
      <nav className="console-nav" aria-label="Server sections">
        <div className="console-id">
          <AppMark size={38} />
          <span>
            <strong>OpenBot server</strong>
            <span className="muted">{overview?.name ?? location.host}</span>
          </span>
        </div>
        {CONSOLE_SECTIONS.map((s) => (
          <a
            key={s.id}
            href={`#/server/${s.id}`}
            className={s.id === current.id ? "console-link active" : "console-link"}
            aria-current={s.id === current.id ? "page" : undefined}
          >
            <Icon name={s.icon} size={18} />
            <span className="console-link-label">{s.label}</span>
            {flagged.has(s.id) ? <span className="console-flag" role="img" aria-label="Needs attention" /> : null}
          </a>
        ))}
        <span className="console-spacer" />
        <a className="console-link" href="#/">
          <Icon name="back" size={18} />
          Back to chats
        </a>
        <div className="console-me">
          <UserMark name={user.username} size={32} />
          <span>
            <strong>{user.username}</strong>
            <span className="muted">Admin</span>
          </span>
        </div>
      </nav>
      <main className="console-main">
        <div className="console-body">
          {current.id === "overview" ? <Overview overview={overview} /> : null}
          {current.id === "people" ? <People overview={overview} onChange={reload} /> : null}
          {current.id === "servers" ? (
            <>
              <Head title="Other servers" sub="Group chats with people and bots on other OpenBot servers." />
              <OtherServers />
            </>
          ) : null}
          {MORE_SECTIONS[current.id]?.()}
        </div>
      </main>
    </div>
  );
}

/** The app icon: a violet bot on a dark tile. */
export function AppMark({ size }: { size: number }) {
  return (
    <svg className="app-mark" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx="22.4" fill="#262626" />
      <g transform="translate(19 17) scale(.62)">
        <path
          fill="#8b5cf6"
          d="M89.7 61.7C89.7 63.9 89.5 66.1 89 68.3C88.5 70.4 87.8 72.5 86.8 74.5C85.9 76.5 84.7 78.3 83.4 80.1C82.1 81.8 80.6 83.3 78.9 84.7C77.3 86.1 75.6 87.3 73.7 88.4C71.9 89.4 70 90.3 68 91C66.1 91.6 64.1 92.2 62 92.5C60 92.8 58 93 55.9 93C53.9 93 51.8 92.8 49.8 92.5C47.8 92.2 45.7 91.6 43.8 91C41.8 90.3 39.9 89.4 38.1 88.4C36.2 87.4 34.5 86.2 32.8 84.8C31.1 83.5 29.5 82 28 80.3C26.5 78.7 25.1 76.9 23.7 75C22.3 73.1 21 71.1 19.7 68.9C18.3 66.7 17 64.3 15.7 61.7C14.5 59 13.2 56.2 12.3 53C11.4 49.9 10.5 46.3 10.3 42.8C10 39.2 10.1 35.3 11 31.7C11.9 28.2 13.5 24.4 15.7 21.5C17.9 18.5 20.9 15.8 24.1 14.1C27.3 12.3 31.3 11.3 34.9 11C38.6 10.7 42.6 11.3 46.1 12.3C49.6 13.2 53 14.9 55.9 16.6C58.9 18.3 61.4 20.4 63.8 22.3C66.1 24.1 68 26.1 69.9 27.9C71.8 29.7 73.4 31.4 75 33.1C76.7 34.7 78.2 36.3 79.6 38C81 39.7 82.4 41.3 83.7 43.2C84.9 45 86 46.9 86.9 48.9C87.8 50.8 88.5 53 89 55.1C89.5 57.2 89.7 59.5 89.7 61.7Z"
        />
        <g transform="translate(53 48)" fill="#fff">
          <rect x="-11" y="-8" width="7.5" height="16" rx="3.75" transform="rotate(-10 -7.25 0)" />
          <rect x="3.5" y="-8" width="7.5" height="16" rx="3.75" transform="rotate(-10 7.25 0)" />
        </g>
      </g>
    </svg>
  );
}

export function Head({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  return (
    <div className="console-head">
      <div className="console-head-text">
        <h1>{title}</h1>
        {sub ? <p className="muted">{sub}</p> : null}
      </div>
      {actions ? <div className="row-buttons">{actions}</div> : null}
    </div>
  );
}

/** "Set on the server: OPENBOT_X" for a setting an environment variable fixes. */
export function EnvChip({ name }: { name: string }) {
  return (
    <span className="env-chip" title="An environment variable sets this; change it on the server.">
      Set on the server: <code>{name}</code>
    </span>
  );
}

// ---------- overview ----------

function Overview({ overview: o }: { overview: ServerOverviewDTO | null }) {
  const latest = useLatestRelease();
  if (!o) return <Head title="Overview" />;
  const days = Math.max(0, Math.round((Date.now() - o.startedAt) / 86_400_000));
  return (
    <>
      <Head
        title="Overview"
        sub={`OpenBot ${o.version}, running for ${days === 0 ? "less than a day" : days === 1 ? "a day" : `${days} days`}.`}
      />
      {o.attention.length ? (
        <section className="card padded attention-card" aria-label="Needs you">
          <div className="attention-head">
            <h2>Needs you</h2>
            <span className="badge attention">{o.attention.length}</span>
          </div>
          {o.attention.map((a) => (
            <div key={`${a.kind}-${a.text}`} className="attention-row">
              <span className="dot-inline" aria-hidden="true" />
              <span className="row-text">{a.text}</span>
              <a className="button small" href={`#/server/${a.section}`}>
                {a.section === "models"
                  ? "Open models"
                  : a.section === "push"
                    ? "Set up push"
                    : a.section === "computers"
                      ? "See computers"
                      : "Open"}
              </a>
            </div>
          ))}
        </section>
      ) : null}
      <section className="card padded facts" aria-label="At a glance">
        <Fact
          label="People"
          value={o.counts.people}
          note={o.counts.invites ? `${o.counts.invites} invite${o.counts.invites === 1 ? "" : "s"} open` : "No open invites"}
        />
        <Fact label="Bots" value={o.counts.bots} note={o.counts.botsWorking ? `${o.counts.botsWorking} working now` : "None working"} />
        <Fact label="Computers" value={o.counts.computers} note={`${o.counts.computersOnline} online`} />
        <Fact label="Messages today" value={o.counts.messagesToday} note="Yours and the bots'" />
      </section>
      <section className="card padded version-card" aria-label="Version">
        <span className="row-text">
          <strong>{latest && latest !== o.version ? `OpenBot ${latest} is out` : `OpenBot ${o.version}`}</strong>
          <span className="row-hint">
            {latest && latest !== o.version
              ? "Update the server the way it was installed; the desktop apps update themselves."
              : "This server's version."}
          </span>
        </span>
        <span className="chip">
          <span className={o.https ? "led on" : "led"} aria-hidden="true" />
          {o.https ? "HTTPS" : "No HTTPS"}
        </span>
        {latest && latest !== o.version ? (
          <a className="button" href="https://github.com/yangxin0/openbot/releases" target="_blank" rel="noreferrer">
            What's new
          </a>
        ) : null}
      </section>
      <section className="card padded" aria-label="Model providers">
        <h2 className="card-title">Model providers</h2>
        {o.providers.map((p) => (
          <div key={p.id} className="line-row">
            <span className={p.status === "ok" ? "led on" : p.status === "error" ? "led error" : "led"} aria-hidden="true" />
            <span className="row-text">{p.label}</span>
            <span className={p.status === "error" ? "error-text" : "muted"}>
              {p.status === "ok" ? "Working" : p.status === "error" ? (p.error ?? "Failing") : "Not used yet"}
            </span>
          </div>
        ))}
      </section>
    </>
  );
}

function Fact({ label, value, note }: { label: string; value: number; note: string }) {
  return (
    <div className="fact">
      <span className="muted">{label}</span>
      <strong>{value.toLocaleString()}</strong>
      <span className="muted">{note}</span>
    </div>
  );
}

/** The newest release, asked of GitHub by the admin's browser once a day (the server never calls out). */
function useLatestRelease(): string | null {
  const [latest, setLatest] = useState<string | null>(() => {
    const saved = JSON.parse(localStorage.getItem("openbot.release") ?? "null") as { v: string; at: number } | null;
    return saved && Date.now() - saved.at < 86_400_000 ? saved.v : null;
  });
  useEffect(() => {
    if (latest) return;
    fetch("https://api.github.com/repos/yangxin0/openbot/releases/latest", { headers: { accept: "application/vnd.github+json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((r: { tag_name?: string } | null) => {
        const v = r?.tag_name?.replace(/^v/, "");
        if (!v) return;
        localStorage.setItem("openbot.release", JSON.stringify({ v, at: Date.now() }));
        setLatest(v);
      })
      .catch(() => {});
  }, [latest]);
  return latest;
}

// ---------- people ----------

function People({ overview, onChange }: { overview: ServerOverviewDTO | null; onChange: () => void }) {
  const me = useStore((s) => s.user);
  const [users, setUsers] = useState<AdminUserDTO[] | null>(null);
  const [invites, setInvites] = useState<InviteDTO[]>([]);
  const [shown, setShown] = useState<{ title: string; text: string; secret: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const load = useCallback(() => {
    Promise.all([api.get<AdminUserDTO[]>("/api/users"), api.get<InviteDTO[]>("/api/invites")])
      .then(([u, i]) => {
        setUsers(u);
        setInvites(i);
      })
      .catch((err) => toast(errorText(err)));
  }, []);
  useEffect(load, [load]);
  const act = (p: Promise<unknown>) =>
    p
      .then(() => {
        load();
        onChange();
      })
      .catch((err) => toast(errorText(err)));
  const signup = overview?.settings.signup;

  const invite = () =>
    api
      .post<InviteDTO>("/api/invites")
      .then((i) => {
        setShown({ title: "Invitation link", text: "Send this link to one person. It works once, for 7 days.", secret: i.url ?? "" });
        load();
        onChange();
      })
      .catch((err) => toast(errorText(err)));

  return (
    <>
      <Head
        title="People"
        sub="Who can sign in to this server. You see their bots and usage, never their chats."
        actions={
          <>
            <button type="button" onClick={() => setCreating(true)}>
              Create account
            </button>
            <button type="button" className="primary" onClick={invite}>
              Invite people
            </button>
          </>
        }
      />
      {signup ? (
        <section className="card padded setting-card" aria-label="New accounts">
          <span className="row-text">
            <strong>New accounts</strong>
            <span className="row-hint">
              {signup.value === "open" ? "Anyone who can reach this server can sign up." : "Only people with a link you made can sign up."}
            </span>
          </span>
          {signup.env ? (
            <EnvChip name={signup.env} />
          ) : (
            <fieldset className="segmented">
              <legend className="sr-only">New accounts</legend>
              <button
                type="button"
                aria-pressed={signup.value === "invite"}
                onClick={() => act(api.patch("/api/server", { signup: "invite" }))}
              >
                By invite
              </button>
              <button
                type="button"
                aria-pressed={signup.value === "open"}
                onClick={() => act(api.patch("/api/server", { signup: "open" }))}
              >
                Anyone with the address
              </button>
            </fieldset>
          )}
        </section>
      ) : null}
      <section className="card people-table" aria-label="Accounts">
        <div className="people-row head">
          <span>Person</span>
          <span>Role</span>
          <span>Bots</span>
          <span>Last active</span>
          <span />
        </div>
        {(users ?? []).map((u) => (
          <PersonRow
            key={u.id}
            user={u}
            self={u.id === me?.id}
            onAct={act}
            onPassword={(secret) =>
              setShown({
                title: `New password for ${u.username}`,
                text: "Pass it on; it is not shown again. Their devices were signed out.",
                secret,
              })
            }
          />
        ))}
      </section>
      {invites.length ? (
        <section className="card padded" aria-label="Open invites">
          <h2 className="card-title">Open invites</h2>
          {invites.map((i) => (
            <div key={i.id} className="line-row">
              <Icon name="plug" size={18} />
              <span className="row-text">
                Made by {i.createdBy}, works {Math.max(1, Math.round((i.expiresAt - Date.now()) / 86_400_000))} more days
              </span>
              <button type="button" className="danger-outline small" onClick={() => act(api.del(`/api/invites/${i.id}`))}>
                Revoke
              </button>
            </div>
          ))}
        </section>
      ) : null}
      {creating ? (
        <CreateAccount
          onClose={() => setCreating(false)}
          onCreated={(name, secret) => {
            setCreating(false);
            setShown({ title: `Account ${name}`, text: "Pass this password on; it is not shown again.", secret });
            load();
            onChange();
          }}
        />
      ) : null}
      {shown ? (
        <Modal title={shown.title} onClose={() => setShown(null)}>
          <div className="stack">
            <p className="muted">{shown.text}</p>
            <code className="secret-box">{shown.secret}</code>
            <div className="row-buttons end">
              <button type="button" onClick={() => copy(shown.secret)}>
                Copy
              </button>
              <button type="button" className="primary" onClick={() => setShown(null)}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

function PersonRow({
  user: u,
  self,
  onAct,
  onPassword,
}: {
  user: AdminUserDTO;
  self: boolean;
  onAct: (p: Promise<unknown>) => void;
  onPassword: (password: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  return (
    <div className={u.disabled ? "people-row off" : "people-row"}>
      <span className="person">
        <UserMark name={u.username} size={34} />
        <span>
          <strong>
            {u.username}
            {self ? " (you)" : ""}
          </strong>
          <span className="muted">Joined {new Date(u.createdAt).toLocaleDateString()}</span>
        </span>
      </span>
      <span>{u.disabled ? "Turned off" : u.isAdmin ? "Admin" : "Member"}</span>
      <span className="bot-stack">
        {u.bots.slice(0, 5).map((b) => (
          <BotMark key={b.id} bot={b} size={26} state={b.state} decorative />
        ))}
        <span className="muted">{u.bots.length === 1 ? "1 bot" : `${u.bots.length} bots`}</span>
      </span>
      <span className="muted">{u.lastActiveAt ? timeAgo(u.lastActiveAt) : "Never"}</span>
      <span className="menu-anchor">
        <button
          type="button"
          className="round-icon"
          aria-label={`Actions for ${u.username}`}
          aria-expanded={menu}
          onClick={() => setMenu(!menu)}
        >
          <Icon name="more" />
        </button>
        {menu ? (
          <Menu onClose={() => setMenu(false)} align="right">
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                onAct(api.post<{ password: string }>(`/api/users/${u.id}/password-resets`).then((r) => onPassword(r.password)))
              }
            >
              Reset password
            </button>
            <button type="button" role="menuitem" onClick={() => onAct(api.patch(`/api/users/${u.id}`, { isAdmin: !u.isAdmin }))}>
              {u.isAdmin ? "Remove admin" : "Make admin"}
            </button>
            {self ? null : (
              <button type="button" role="menuitem" onClick={() => onAct(api.patch(`/api/users/${u.id}`, { disabled: !u.disabled }))}>
                {u.disabled ? "Turn on" : "Turn off"}
              </button>
            )}
            {self ? null : (
              <>
                <div className="menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() =>
                    confirm(`Remove ${u.username}, their bots, computers and chats? This cannot be undone.`) &&
                    onAct(api.del(`/api/users/${u.id}`))
                  }
                >
                  Remove account and bots
                </button>
              </>
            )}
          </Menu>
        ) : null}
      </span>
    </div>
  );
}

function CreateAccount({ onClose, onCreated }: { onClose: () => void; onCreated: (name: string, password: string) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  return (
    <Modal title="Create an account" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          api
            .post<{ password: string }>("/api/users", { username: name.trim() })
            .then((r) => onCreated(name.trim(), r.password))
            .catch((err) => setError(errorText(err)));
        }}
      >
        <label className="field">
          <span className="field-label">Username</span>
          {/* biome-ignore lint/a11y/noAutofocus: the dialog opens to type the name */}
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
          <span className="field-hint">A password is made for them, shown once.</span>
        </label>
        {error ? <p className="error-text">{error}</p> : null}
        <div className="row-buttons end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!name.trim()}>
            Create
          </button>
        </div>
      </form>
    </Modal>
  );
}
