import { type ReactNode, useCallback, useEffect, useState } from "react";
import type {
  AdminComputerDTO,
  AdminDataDTO,
  AdminModelsDTO,
  AdminProviderDTO,
  AdminPushDTO,
  AdminUserDTO,
  InviteDTO,
  ServerOverviewDTO,
} from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { toast, useStore } from "../store.ts";
import { BotMark, copy, Menu, Modal, timeAgo, UserMark } from "../ui.tsx";
import { OtherServers } from "./Settings.tsx";

/** The console's sections; each item names its section in the hash route (#/server/<id>). */
export const CONSOLE_SECTIONS: { id: string; label: string; icon: string }[] = [
  { id: "overview", label: "Overview", icon: "gauge" },
  { id: "people", label: "People", icon: "user" },
  { id: "computers", label: "Computers", icon: "monitor" },
  { id: "models", label: "Models", icon: "sparkles" },
  { id: "push", label: "Push notifications", icon: "bell" },
  { id: "servers", label: "Other servers", icon: "globe" },
  { id: "security", label: "Security and data", icon: "shield" },
];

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
          {current.id === "computers" ? <Computers /> : null}
          {current.id === "models" ? <Models onChange={reload} /> : null}
          {current.id === "push" ? <PushSection onChange={reload} /> : null}
          {current.id === "servers" ? (
            <>
              <Head title="Other servers" sub="Group chats with people and bots on other OpenBot servers." />
              {overview ? <FederationMode setting={overview.settings.federation} onChange={reload} /> : null}
              <OtherServers />
            </>
          ) : null}
          {current.id === "security" ? <Security /> : null}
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
      <div className="two-cards">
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
        <section className="card padded" aria-label="Tokens this month">
          <h2 className="card-title">Tokens this month</h2>
          {o.usage.length ? (
            o.usage.slice(0, 6).map((u) => (
              <div key={u.model} className="usage-row">
                <span className="usage-model">{u.model.split("/").pop()}</span>
                <span className="usage-bar">
                  <span style={{ width: `${Math.max(2, Math.round((u.tokens / o.usage[0].tokens) * 100))}%` }} />
                </span>
                <span className="muted">{tokens(u.tokens)}</span>
              </div>
            ))
          ) : (
            <p className="muted">No model calls this month yet.</p>
          )}
        </section>
      </div>
    </>
  );
}

/** 8.4M, 120K, 950. */
export function tokens(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);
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
          <span>This month</span>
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
      <span className="muted">{tokens(u.tokensThisMonth)}</span>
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

// ---------- computers ----------

const osName = (p: string | null) => (p === "darwin" ? "macOS" : p === "win32" ? "Windows" : p === "linux" ? "Linux" : (p ?? "Unknown"));

function Computers() {
  const [list, setList] = useState<AdminComputerDTO[] | null>(null);
  const load = useCallback(() => {
    api
      .get<AdminComputerDTO[]>("/api/server/computers")
      .then(setList)
      .catch((err) => toast(errorText(err)));
  }, []);
  useEffect(load, [load]);
  return (
    <>
      <Head
        title="Computers"
        sub="Every computer connected to this server, whose it is and which bots work on it. You never see their screens or files."
      />
      <section className="card computers-table" aria-label="Computers">
        <div className="computer-row head">
          <span>Computer</span>
          <span>Status</span>
          <span>Agent</span>
          <span>Bots on it</span>
          <span />
        </div>
        {(list ?? []).map((c) => (
          <div key={c.id} className="computer-row">
            <span className="person">
              <span className="row-icon">
                <Icon name={c.platform === "linux" && !c.release?.includes("desktop") ? "server" : "monitor"} size={18} />
              </span>
              <span>
                <strong>{c.name}</strong>
                <span className="muted">
                  {c.owner}, {osName(c.platform)}
                </span>
              </span>
            </span>
            <span className="status-cell">
              <span className={c.online ? "led on" : "led"} aria-hidden="true" />
              <span className="muted">{c.online ? "Online" : c.lastSeen ? `Offline since ${timeAgo(c.lastSeen)}` : "Never connected"}</span>
            </span>
            <span className="status-cell">
              <span className="muted">{c.agentVersion ?? "Unknown"}</span>
              {c.old ? <span className="wait-chip">Old agent</span> : null}
            </span>
            <span className="bot-stack">
              {c.bots.map((b) => (
                <BotMark key={b.id} bot={b} size={26} state={b.state} mood={c.online ? undefined : "offline"} decorative />
              ))}
              {c.bots.length ? null : <span className="muted">None</span>}
            </span>
            <span>
              {c.online ? (
                <button
                  type="button"
                  className="small ghost"
                  onClick={() =>
                    confirm(`Disconnect ${c.name}? Its owner can pair it again.`) &&
                    api
                      .del(`/api/server/computers/${c.id}/connection`)
                      .then(load)
                      .catch((err) => toast(errorText(err)))
                  }
                >
                  Disconnect
                </button>
              ) : null}
            </span>
          </div>
        ))}
        {list && list.length === 0 ? <p className="card-empty">No computers yet.</p> : null}
      </section>
      <p className="muted small-text">
        Desktop apps update their agent by themselves; a machine without a desktop keeps its agent until its owner installs the new one.
      </p>
    </>
  );
}

// ---------- models ----------

function Models({ onChange }: { onChange: () => void }) {
  const [data, setData] = useState<AdminModelsDTO | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    api
      .get<AdminModelsDTO>("/api/server/models")
      .then(setData)
      .catch((err) => toast(errorText(err)));
  }, []);
  useEffect(load, [load]);
  const patch = (body: Record<string, unknown>) =>
    api
      .patch<AdminModelsDTO>("/api/server/models", body)
      .then(setData)
      .catch((err) => toast(errorText(err)));
  if (!data) return <Head title="Models" />;
  const hidden = data.models.filter((m) => m.hidden).map((m) => m.id);
  return (
    <>
      <Head title="Models" sub="Where bots get their models. People pick a model per bot from the ones you turn on." />
      <section className="card padded setting-card" aria-label="Default for new bots">
        <span className="row-text">
          <strong>Default for new bots</strong>
          <span className="row-hint">People can change it per bot.</span>
        </span>
        {data.defaultModel.env ? (
          <EnvChip name={data.defaultModel.env} />
        ) : (
          <select
            aria-label="Default for new bots"
            value={data.defaultModel.value}
            onChange={(e) => patch({ defaultModel: e.target.value })}
          >
            {data.models.some((m) => m.id === data.defaultModel.value) ? null : (
              <option value={data.defaultModel.value}>{data.defaultModel.value}</option>
            )}
            {data.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        )}
      </section>
      {data.providers.map((p) => (
        <ProviderCard
          key={p.id}
          provider={p}
          onChange={() => {
            load();
            onChange();
          }}
        />
      ))}
      {adding ? (
        <AddProvider
          onDone={() => {
            setAdding(false);
            load();
            onChange();
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <button type="button" className="add-tile" onClick={() => setAdding(true)}>
          <Icon name="plus" size={18} /> Add a provider: any OpenAI-compatible service
        </button>
      )}
      <section className="card padded" aria-label="Models people can pick">
        <h2 className="card-title">Models people can pick</h2>
        {data.models.map((m) => (
          <div key={m.id} className="line-row">
            <span className="row-text">
              {m.label}
              <span className="row-hint">{m.id}</span>
            </span>
            <button
              type="button"
              className="switch"
              role="switch"
              aria-checked={!m.hidden}
              aria-label={`Offer ${m.label}`}
              onClick={() => patch({ hidden: m.hidden ? hidden.filter((h) => h !== m.id) : [...hidden, m.id] })}
            />
          </div>
        ))}
      </section>
    </>
  );
}

function ProviderCard({ provider: p, onChange }: { provider: AdminProviderDTO; onChange: () => void }) {
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(p.baseUrl ?? "");
  const [result, setResult] = useState<string | null>(null);
  const test = () =>
    api
      .post<{ ok: boolean; models: number; error: string | null }>(`/api/server/providers/${p.id}/tests`)
      .then((r) => {
        setResult(r.ok ? `Working: ${r.models} models.` : (r.error ?? "It failed."));
        onChange();
      })
      .catch((err) => setResult(errorText(err)));
  const save = () =>
    api
      .patch(`/api/server/providers/${p.id}`, { ...(key ? { apiKey: key } : {}), ...(baseUrl !== (p.baseUrl ?? "") ? { baseUrl } : {}) })
      .then(() => {
        setKey("");
        return test();
      })
      .catch((err) => toast(errorText(err)));
  return (
    <section className={p.status === "error" ? "card padded provider-card failing" : "card padded provider-card"} aria-label={p.label}>
      <div className="provider-head">
        <span className={p.status === "ok" ? "led on" : p.status === "error" ? "led error" : "led"} aria-hidden="true" />
        <h2 className="card-title">{p.label}</h2>
        {p.type !== "anthropic" ? <span className="chip">OpenAI-compatible</span> : null}
        <span className="head-spacer" />
        {p.env ? <EnvChip name={p.env} /> : null}
        {p.status === "error" ? <span className="error-text">{p.error}</span> : null}
      </div>
      <p className="muted">
        {p.models.length ? `${p.models.map((m) => m.split("/").pop()).join(", ")}.` : "No models listed."}
        {p.env ? " Its key comes from the server's environment, so it is changed there." : ""}
      </p>
      {p.source === "console" ? (
        <div className="provider-fields">
          {p.type !== "anthropic" ? (
            <label className="field">
              <span className="field-label">Address</span>
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} spellCheck={false} />
            </label>
          ) : null}
          <label className="field">
            <span className="field-label">Key</span>
            <input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={p.hasKey ? "Kept; type to replace" : "Paste a key"}
            />
          </label>
          <span className="row-buttons">
            <button
              type="button"
              className={key || baseUrl !== (p.baseUrl ?? "") ? "primary" : ""}
              onClick={key || baseUrl !== (p.baseUrl ?? "") ? save : test}
            >
              {key || baseUrl !== (p.baseUrl ?? "") ? "Save and test" : "Test"}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() =>
                confirm(`Remove ${p.label}? Bots on its models stop working until moved to another model.`) &&
                api
                  .del(`/api/server/providers/${p.id}`)
                  .then(onChange)
                  .catch((err) => toast(errorText(err)))
              }
            >
              Remove
            </button>
          </span>
        </div>
      ) : (
        <div className="row-buttons">
          <button type="button" onClick={test}>
            Test
          </button>
        </div>
      )}
      {result ? <p className="muted small-text">{result}</p> : null}
    </section>
  );
}

function AddProvider({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setKey] = useState("");
  const [api2, setApi] = useState<"openai-chat" | "openai-responses">("openai-chat");
  const [error, setError] = useState("");
  return (
    <form
      className="card padded stack"
      aria-label="Add a provider"
      onSubmit={(e) => {
        e.preventDefault();
        api
          .post("/api/server/providers", { label: label.trim(), type: api2, baseUrl: baseUrl.trim(), apiKey: apiKey || undefined })
          .then(onDone)
          .catch((err) => setError(errorText(err)));
      }}
    >
      <h2 className="card-title">Add a provider</h2>
      <div className="two">
        <label className="field">
          <span className="field-label">Name</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="DeepSeek" required />
        </label>
        <label className="field">
          <span className="field-label">Address</span>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.deepseek.com/v1"
            required
            spellCheck={false}
          />
        </label>
      </div>
      <label className="field">
        <span className="field-label">Key</span>
        <input type="password" value={apiKey} onChange={(e) => setKey(e.target.value)} placeholder="Paste a key" />
        <span className="field-hint">Sealed with the vault key. You can replace it later, never read it back.</span>
      </label>
      <fieldset className="segmented">
        <legend className="sr-only">API</legend>
        <button type="button" aria-pressed={api2 === "openai-chat"} onClick={() => setApi("openai-chat")}>
          Chat Completions
        </button>
        <button type="button" aria-pressed={api2 === "openai-responses"} onClick={() => setApi("openai-responses")}>
          Responses
        </button>
      </fieldset>
      {error ? <p className="error-text">{error}</p> : null}
      <div className="row-buttons end">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!label.trim() || !baseUrl.trim()}>
          Add
        </button>
      </div>
    </form>
  );
}

// ---------- push ----------

function PushSection({ onChange }: { onChange: () => void }) {
  const [data, setData] = useState<AdminPushDTO | null>(null);
  const load = useCallback(() => {
    api
      .get<AdminPushDTO>("/api/server/push")
      .then(setData)
      .catch((err) => toast(errorText(err)));
  }, []);
  useEffect(load, [load]);
  const done = () => {
    load();
    onChange();
  };
  if (!data) return <Head title="Push notifications" />;
  return (
    <>
      <Head title="Push notifications" sub="So approvals and replies reach people when the app is closed." />
      <section className="card padded" aria-label="Browsers and the web app">
        <div className="provider-head">
          <span className="led on" aria-hidden="true" />
          <h2 className="card-title">Browsers and the web app</h2>
          <span className="head-spacer" />
          <span className="muted">Ready</span>
        </div>
        <p className="muted">
          Web Push works on its own; this server made its keys. {data.webDevices} {data.webDevices === 1 ? "device is" : "devices are"}{" "}
          subscribed.
        </p>
      </section>
      <ApnsCard state={data.ios} onDone={done} />
      <FcmCard state={data.android} onDone={done} />
    </>
  );
}

function ApnsCard({ state, onDone }: { state: AdminPushDTO["ios"]; onDone: () => void }) {
  const [keyId, setKeyId] = useState("");
  const [teamId, setTeamId] = useState("");
  const [topic, setTopic] = useState("");
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  return (
    <section className={state.ready ? "card padded" : "card padded attention-card"} aria-label="iPhone app">
      <div className="provider-head">
        <span className={state.ready ? "led on" : "led attention"} aria-hidden="true" />
        <h2 className="card-title">iPhone app</h2>
        <span className="head-spacer" />
        {state.env ? <EnvChip name={state.env} /> : <span className="muted">{state.ready ? "Ready" : "Not set up"}</span>}
      </div>
      {state.env ? null : state.ready ? (
        <div className="row-buttons">
          <button
            type="button"
            className="ghost"
            onClick={() =>
              api
                .del("/api/server/push/ios")
                .then(onDone)
                .catch((err) => toast(errorText(err)))
            }
          >
            Remove
          </button>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            api
              .put("/api/server/push/ios", { key, keyId, teamId, topic })
              .then(onDone)
              .catch((err) => setError(errorText(err)));
          }}
        >
          <p className="muted">
            Without Apple's push key the iPhone app is notified only while it is open. Make an APNs key in your Apple developer account.
          </p>
          <div className="two">
            <label className="field">
              <span className="field-label">Key ID</span>
              <input value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="ABC123DEFG" required />
            </label>
            <label className="field">
              <span className="field-label">Team ID</span>
              <input value={teamId} onChange={(e) => setTeamId(e.target.value)} placeholder="TEAM123456" required />
            </label>
          </div>
          <label className="field">
            <span className="field-label">App's bundle id</span>
            <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="com.example.openbot" required />
          </label>
          <label className="field">
            <span className="field-label">Key (.p8)</span>
            <textarea
              rows={4}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="-----BEGIN PRIVATE KEY-----"
              spellCheck={false}
              required
            />
            <span className="field-hint">Sealed with the vault key.</span>
          </label>
          {error ? <p className="error-text">{error}</p> : null}
          <div className="row-buttons end">
            <button type="submit" className="primary">
              Save
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function FcmCard({ state, onDone }: { state: AdminPushDTO["android"]; onDone: () => void }) {
  const [account, setAccount] = useState("");
  const [error, setError] = useState("");
  return (
    <section className={state.ready ? "card padded" : "card padded attention-card"} aria-label="Android app">
      <div className="provider-head">
        <span className={state.ready ? "led on" : "led attention"} aria-hidden="true" />
        <h2 className="card-title">Android app</h2>
        <span className="head-spacer" />
        {state.env ? <EnvChip name={state.env} /> : <span className="muted">{state.ready ? "Ready" : "Not set up"}</span>}
      </div>
      {state.env ? null : state.ready ? (
        <div className="row-buttons">
          <button
            type="button"
            className="ghost"
            onClick={() =>
              api
                .del("/api/server/push/android")
                .then(onDone)
                .catch((err) => toast(errorText(err)))
            }
          >
            Remove
          </button>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            api
              .put("/api/server/push/android", { serviceAccount: account })
              .then(onDone)
              .catch((err) => setError(errorText(err)));
          }}
        >
          <p className="muted">Add a Firebase service account so Android phones wake for approvals and replies.</p>
          <label className="field">
            <span className="field-label">Service account (JSON)</span>
            <textarea
              rows={4}
              value={account}
              onChange={(e) => setAccount(e.target.value)}
              placeholder='{"type": "service_account", ...}'
              spellCheck={false}
              required
            />
            <span className="field-hint">Sealed with the vault key.</span>
          </label>
          {error ? <p className="error-text">{error}</p> : null}
          <div className="row-buttons end">
            <button type="submit" className="primary">
              Save
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

// ---------- other servers ----------

function FederationMode({ setting, onChange }: { setting: ServerOverviewDTO["settings"]["federation"]; onChange: () => void }) {
  const set = (federation: string) =>
    api
      .patch("/api/server", { federation })
      .then(onChange)
      .catch((err) => toast(errorText(err)));
  return (
    <section className="card padded setting-card" aria-label="Who may connect">
      <span className="row-text">
        <strong>Who may connect</strong>
        <span className="row-hint">Servers that ask wait for you until you allow them. Needs a public address.</span>
      </span>
      {setting.env ? (
        <EnvChip name={setting.env} />
      ) : (
        <fieldset className="segmented">
          <legend className="sr-only">Who may connect</legend>
          <button type="button" aria-pressed={setting.value === "off"} onClick={() => set("off")}>
            Nobody
          </button>
          <button type="button" aria-pressed={setting.value === "allowlist"} onClick={() => set("allowlist")}>
            Servers I allow
          </button>
          <button type="button" aria-pressed={setting.value === "open"} onClick={() => set("open")}>
            Any server
          </button>
        </fieldset>
      )}
    </section>
  );
}

// ---------- security and data ----------

function Security() {
  const [data, setData] = useState<AdminDataDTO | null>(null);
  const load = useCallback(() => {
    api
      .get<AdminDataDTO>("/api/server/data")
      .then(setData)
      .catch((err) => toast(errorText(err)));
  }, []);
  useEffect(load, [load]);
  if (!data) return <Head title="Security and data" />;
  const mb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
  return (
    <>
      <Head title="Security and data" sub="The vault key, backups and sign-ins, and what went wrong lately." />
      <section className="card padded setting-card" aria-label="Vault key">
        <span className="row-text">
          <strong>Vault key</strong>
          <span className="row-hint">Rotating re-encrypts every vault item, channel credential and key kept here.</span>
        </span>
        {data.vaultKey === "env" ? (
          <EnvChip name="OPENBOT_VAULT_KEY" />
        ) : (
          <button
            type="button"
            disabled={data.vaultKey !== "file"}
            onClick={() =>
              confirm("Rotate the vault key? Keep a new backup afterwards: older backups need the old key.") &&
              api
                .post<{ count: number }>("/api/server/vault-key-rotations")
                .then((r) => {
                  toast(`Rotated: ${r.count} vault items re-encrypted.`, "info");
                  load();
                })
                .catch((err) => toast(errorText(err)))
            }
          >
            Rotate key
          </button>
        )}
      </section>
      <section className="card padded setting-card" aria-label="Backup">
        <span className="row-text">
          <strong>Backup</strong>
          <span className="row-hint">The database and the vault key in one file. Anyone with it can read the vault; keep it safe.</span>
        </span>
        <a className="button" href="/api/server/backup" download>
          Download backup
        </a>
      </section>
      <section className="card padded" aria-label="Data">
        <h2 className="card-title">Data</h2>
        <div className="line-row">
          <span className="row-text">Folder</span>
          <code>{data.folder}</code>
        </div>
        <div className="line-row">
          <span className="row-text">Database</span>
          <span>{mb(data.databaseBytes)}</span>
        </div>
        <div className="line-row">
          <span className="row-text">Sign-ins</span>
          <span className="muted">{data.sessions === 1 ? "1 session" : `${data.sessions} sessions`}</span>
          <button
            type="button"
            className="danger-outline small"
            onClick={() =>
              confirm("Sign everyone out, you too? Every device has to sign in again.") &&
              api
                .del("/api/server/sessions")
                .then(() => location.reload())
                .catch((err) => toast(errorText(err)))
            }
          >
            Sign everyone out
          </button>
        </div>
      </section>
      <section className="card padded" aria-label="Recent problems">
        <h2 className="card-title">Recent problems</h2>
        {data.problems.length ? (
          data.problems.slice(0, 20).map((p) => (
            <div key={p.id} className="line-row problem-row">
              <span className="muted problem-time">{timeAgo(p.at)}</span>
              <span className="row-text">
                <strong>{p.source}</strong> {p.text}
              </span>
            </div>
          ))
        ) : (
          <p className="muted">Nothing went wrong lately.</p>
        )}
      </section>
    </>
  );
}
