import { type ReactNode, useCallback, useEffect, useState } from "react";
import type {
  AdminComputerDTO,
  AdminDataDTO,
  AdminModelsDTO,
  AdminProviderDTO,
  AdminPushDTO,
  AdminUserDTO,
  InviteDTO,
  ProviderTestDTO,
  ServerOverviewDTO,
} from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { toast, useStore } from "../store.ts";
import { AppMark, BotMark, copy, Menu, Modal, timeAgo, UserMark } from "../ui.tsx";
import { ProviderProxy, type ProxyDraft, ProxyWarning, proxyToSave } from "./ProviderProxy.tsx";

/** The console's sections; each item names its section in the hash route (#/server/<id>). */
export const CONSOLE_SECTIONS: { id: string; label: string; icon: string }[] = [
  { id: "overview", label: "Overview", icon: "gauge" },
  { id: "people", label: "People", icon: "users" },
  { id: "computers", label: "Computers", icon: "monitor" },
  { id: "models", label: "Models", icon: "sparkles" },
  { id: "push", label: "Push notifications", icon: "bell" },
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
            <strong>OpenBot Console</strong>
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
          <Icon name="arrow-left" size={18} />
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
          {current.id === "security" ? <Security /> : null}
        </div>
      </main>
    </div>
  );
}

/** The app icon: a violet bot on a dark tile. */
export function Head({ title, sub, note, actions }: { title: string; sub?: string; note?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="console-head">
      <div className="console-head-text">
        <h1>{title}</h1>
        {sub ? <p className="muted">{sub}</p> : null}
        {note ? <p className="muted head-note">{note}</p> : null}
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
              <a className="button" href={`#/server/${a.section}`}>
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
      <section className="card padded console-facts" aria-label="At a glance">
        <Fact
          label="People"
          value={o.counts.people}
          note={o.counts.invites ? `${o.counts.invites} invite${o.counts.invites === 1 ? "" : "s"} open` : "No open invites"}
        />
        <Fact
          label="Bots"
          value={o.counts.bots}
          note={
            o.counts.botsWorking ? (
              <>
                <span className="fact-stack">
                  {o.working.map((b) => (
                    <BotMark key={b.id} bot={b} size={22} mood="working" still decorative />
                  ))}
                </span>
                {o.counts.botsWorking} working
              </>
            ) : (
              "None working"
            )
          }
        />
        <Fact
          label="Computers"
          value={o.counts.computers}
          note={
            <>
              <span className={o.counts.computersOnline ? "led on" : "led"} aria-hidden="true" />
              {o.counts.computersOnline} online
            </>
          }
        />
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
          <a className="button" href="https://github.com/yangxin0/openbot#running-the-server" target="_blank" rel="noreferrer">
            How to update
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

function Fact({ label, value, note }: { label: string; value: number; note: ReactNode }) {
  return (
    <div className="fact">
      <span className="muted">{label}</span>
      <strong>{value.toLocaleString()}</strong>
      <span className="muted fact-note">{note}</span>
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
  const labels = new Map(data.models.map((m) => [m.id, m.label]));
  return (
    <>
      <Head
        title="Models"
        sub="Where bots get their models. People pick a model per bot from the ones you turn on."
        note={
          <>
            A card is a provider this server can really use: one with a key here or on the server. Its light, its models and its test come
            from asking it, never from a list of our own.{" "}
            <span className="light-key">
              <span className="led on" aria-hidden="true" /> Working
            </span>
            <span className="light-key">
              <span className="led error" aria-hidden="true" /> Not working
            </span>
            <span className="light-key">
              <span className="led" aria-hidden="true" /> Not tried yet
            </span>
          </>
        }
      />
      <section className="card padded setting-card" aria-label="Default for new bots">
        <span className="row-text">
          <strong>Default for new bots</strong>
          <span className="row-hint">People can change it per bot.</span>
        </span>
        {data.defaultModel.env ? (
          <EnvChip name={data.defaultModel.env} />
        ) : data.models.length === 0 ? (
          <span className="muted small-text">No model yet</span>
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
      {data.providers.length === 0 ? (
        <section className="card padded" aria-label="No provider yet">
          <h2 className="card-title">No provider yet</h2>
          <p className="muted">
            Bots cannot think without one. Add one below, or set a key on the server (<code>ANTHROPIC_API_KEY</code>,{" "}
            <code>OPENAI_API_KEY</code>, <code>XAI_API_KEY</code>) and start it again.
          </p>
        </section>
      ) : null}
      {data.providers.map((p) => (
        <ProviderCard
          key={p.id}
          provider={p}
          labels={labels}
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
        {data.models.length === 0 ? <p className="muted">None yet: models come from the providers above.</p> : null}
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

/** Up to three of a provider's models by name, and how many more: what it really offers. */
function offered(p: AdminProviderDTO, labels: Map<string, string>): string {
  // Anthropic names its models; the others give ids.
  const names = p.models.map((id) => (p.type === "anthropic" ? (labels.get(id) ?? id) : id.slice(p.id.length + 1)));
  if (names.length === 0) return "";
  const more = names.length - 3;
  return `${names.slice(0, 3).join(", ")}${more > 0 ? ` and ${more} more` : ""}${p.listed ? `, as ${p.label} lists them` : ""}.`;
}

/**
 * A provider this server can really use. Its light is how its last real call went, its
 * models are what it lists (or what an admin wrote), and Test asks one of them to answer.
 */
function ProviderCard({
  provider: p,
  labels,
  onChange,
}: {
  provider: AdminProviderDTO;
  labels: Map<string, string>;
  onChange: () => void;
}) {
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(p.baseUrl ?? "");
  const [proxy, setProxy] = useState<ProxyDraft | null>(null);
  /** Why it could not be saved. */
  const [problem, setProblem] = useState("");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const test = () => {
    setTesting(true);
    setResult(null);
    return api
      .post<ProviderTestDTO>(`/api/server/providers/${p.id}/tests`)
      .then((r) => {
        // What went wrong is the provider's own answer, on the card once it is loaded again.
        setResult(r.ok ? `Working: ${r.model} answered in ${(r.ms / 1000).toFixed(1)} s${r.proxied ? " through the proxy" : ""}.` : null);
        onChange();
      })
      .catch((err) => setResult(errorText(err)))
      .finally(() => setTesting(false));
  };
  const save = async () => {
    setProblem("");
    try {
      await api.patch(`/api/server/providers/${p.id}`, {
        ...(key ? { apiKey: key } : {}),
        ...(baseUrl !== (p.baseUrl ?? "") ? { baseUrl } : {}),
        ...(proxy ? { proxy: proxyToSave(proxy) } : {}),
      });
      setKey("");
      setProxy(null);
      await test();
    } catch (err) {
      setProblem(errorText(err));
    }
  };
  const changed = !!key || baseUrl !== (p.baseUrl ?? "") || !!proxy;
  const models = offered(p, labels);
  return (
    <section className={p.status === "error" ? "card padded provider-card failing" : "card padded provider-card"} aria-label={p.label}>
      <div className="provider-head">
        <span
          className={p.status === "ok" ? "led on" : p.status === "error" ? "led error" : "led"}
          role="img"
          aria-label={p.status === "ok" ? "Working" : p.status === "error" ? "Not working" : "Not tried yet"}
        />
        <h2 className="card-title">{p.label}</h2>
        <span className="head-spacer" />
        {p.type !== "anthropic" ? <span className="chip">OpenAI-compatible</span> : null}
        {p.env ? <EnvChip name={p.env} /> : null}
      </div>
      {models || p.env ? (
        <p className="muted">
          {models}
          {p.env ? `${models ? " " : ""}The key comes from the server's environment, so it is changed there.` : ""}
        </p>
      ) : null}
      {p.status === "error" ? (
        <p className="error-text">
          {p.models.length || !p.error?.startsWith(p.label) ? "" : "No models: "}
          {p.error}
          {p.error?.endsWith(".") ? "" : "."}
        </p>
      ) : null}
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
        </div>
      ) : null}
      <ProviderProxy proxy={p.proxy} draft={proxy} onDraft={setProxy} />
      <ProxyWarning baseUrl={p.baseUrl} proxied={proxy ? proxy.kind !== null : !!p.proxy} />
      {problem ? <p className="error-text">{problem}</p> : null}
      <div className="provider-test">
        <button type="button" className={changed && !testing ? "primary" : ""} disabled={testing} onClick={changed ? save : test}>
          {testing ? "Testing…" : changed ? "Save and test" : "Test"}
        </button>
        {proxy ? (
          <button
            type="button"
            className="ghost"
            onClick={() => {
              setProxy(null);
              setProblem("");
            }}
          >
            Cancel
          </button>
        ) : p.source === "console" ? (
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
        ) : null}
        {result && !proxy ? <span className="muted small-text">{result}</span> : null}
      </div>
    </section>
  );
}

function AddProvider({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setKey] = useState("");
  const [api2, setApi] = useState<"openai-chat" | "openai-responses">("openai-chat");
  const [proxy, setProxy] = useState<ProxyDraft | null>(null);
  const [error, setError] = useState("");
  return (
    <form
      className="card padded stack"
      aria-label="Add a provider"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api.post("/api/server/providers", {
            label: label.trim(),
            type: api2,
            baseUrl: baseUrl.trim(),
            apiKey: apiKey || undefined,
            ...(proxy ? { proxy: proxyToSave(proxy) } : {}),
          });
          onDone();
        } catch (err) {
          setError(errorText(err));
        }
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
      <ProviderProxy proxy={null} draft={proxy} onDraft={setProxy} />
      <ProxyWarning baseUrl={baseUrl} proxied={!!proxy?.kind} />
      {error ? <p className="error-text">{error}</p> : null}
      <div className="provider-add-end">
        <fieldset className="segmented">
          <legend className="sr-only">API</legend>
          <button type="button" aria-pressed={api2 === "openai-chat"} onClick={() => setApi("openai-chat")}>
            Chat Completions
          </button>
          <button type="button" aria-pressed={api2 === "openai-responses"} onClick={() => setApi("openai-responses")}>
            Responses
          </button>
        </fieldset>
        <span className="row-buttons">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!label.trim() || !baseUrl.trim()}>
            Add
          </button>
        </span>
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
