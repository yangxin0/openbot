import { type FormEvent, useEffect, useRef, useState } from "react";
import type { FederatedServerDTO, PushDeviceDTO, ServersDTO, SessionDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { Icon } from "../icons.tsx";
import { disconnectLive, forgetDevice, setState, toast, useStore } from "../store.ts";
import { Field, timeAgo, UserMark } from "../ui.tsx";
import { ComputersPanel } from "./Computers.tsx";
import { VaultPage } from "./Vault.tsx";

const SECTIONS = [
  { id: "general", label: "General", icon: "gear" },
  { id: "computers", label: "Computers", icon: "monitor" },
  { id: "notifications", label: "Notifications", icon: "bell" },
  { id: "devices", label: "Devices", icon: "devices" },
  { id: "vault", label: "Vault", icon: "vault" },
  { id: "server", label: "This server", icon: "server" },
] as const;

/** Light, dark or the system's choice; kept on this device. */
export function applyTheme(theme = localStorage.getItem("openbot.theme") ?? "system") {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

/**
 * Settings, like Grok Bot's: a large dialog over the app with sections on the
 * left and each section's settings in cards. `section` comes from the route
 * (#/settings/computers; #/computers opens the computers).
 */
export function Settings({ section = "general", onClose }: { section?: string; onClose: () => void }) {
  const user = useStore((s) => s.user);
  const ref = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const shown = SECTIONS.filter((s) => !("admin" in s) || user?.isAdmin);
  const current = shown.find((s) => s.id === section) ?? shown[0];
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // Start in the content, not on the first section link.
    content.current?.focus();
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog natively
    <dialog
      ref={ref}
      className="settings-dialog"
      aria-label="Settings"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <nav className="settings-nav" aria-label="Settings sections">
        <h1>Settings</h1>
        {shown.map((s) => (
          <a
            key={s.id}
            href={`#/settings/${s.id}`}
            className={s.id === current.id ? "active" : undefined}
            aria-current={s.id === current.id ? "page" : undefined}
          >
            <Icon name={s.icon} size={20} /> {s.label}
          </a>
        ))}
      </nav>
      <div ref={content} className="settings-content" tabIndex={-1}>
        <button type="button" className="round-icon plain dialog-close" aria-label="Close settings" title="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
        <h2 className="settings-title">{current.label}</h2>
        {current.id === "general" ? <General /> : null}
        {current.id === "computers" ? <ComputersPanel /> : null}
        {current.id === "notifications" ? <Notifications /> : null}
        {current.id === "devices" ? <Devices /> : null}
        {current.id === "vault" ? <VaultPage /> : null}
        {current.id === "server" ? <ThisServer /> : null}
      </div>
    </dialog>
  );
}

function General() {
  const user = useStore((s) => s.user);
  const [theme, setTheme] = useState(() => localStorage.getItem("openbot.theme") ?? "system");
  const [currentPassword, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [changing, setChanging] = useState(false);

  const change = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      await api.patch("/api/users/me", { currentPassword, password });
      setCurrent("");
      setPassword("");
      setChanging(false);
      toast("Password changed.", "info");
    } catch (err) {
      setError(errorText(err));
    }
  };

  const signOut = async () => {
    await api.del("/api/session").catch(() => {});
    disconnectLive();
    // The chat history this device saved goes too.
    await forgetDevice();
    setState({ user: null });
    location.hash = "#/";
  };

  return (
    <>
      <h3 className="card-head">Account</h3>
      <div className="card account-card">
        <div className="card-row">
          <UserMark name={user?.username ?? ""} size={48} />
          <span className="row-text">
            <strong>{user?.username}</strong>
            <span className="row-hint">{user?.isAdmin ? "Admin of this server" : "Member of this server"}</span>
          </span>
          <button type="button" onClick={() => setChanging(!changing)}>
            Change password
          </button>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
        {changing ? (
          <form className="card-row stack" onSubmit={change}>
            <Field label="Current password">
              <input
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrent(e.target.value)}
                required
              />
            </Field>
            <Field label="New password" hint="At least 8 characters.">
              <input
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </Field>
            {error ? <p className="error-text">{error}</p> : null}
            <div className="row-buttons end">
              <button type="submit" className="primary">
                Change password
              </button>
            </div>
          </form>
        ) : null}
      </div>

      <h3 className="card-head">Appearance</h3>
      <div className="card">
        <label className="card-row">
          <span className="row-text">Theme</span>
          <select
            value={theme}
            onChange={(e) => {
              setTheme(e.target.value);
              localStorage.setItem("openbot.theme", e.target.value);
              applyTheme(e.target.value);
            }}
          >
            <option value="system">Follow system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      </div>

      <InstallApp />
      <PhoneApp />
    </>
  );
}

function ThisServer() {
  const config = useStore((s) => s.config);
  const user = useStore((s) => s.user);
  return (
    <>
      {user?.isAdmin ? (
        <div className="card padded console-entry">
          <span className="row-text">
            <strong>Server console</strong>
            <span className="row-hint">People, computers, models, push, other servers, security and data.</span>
          </span>
          <a className="button primary" href="#/server">
            Open
          </a>
        </div>
      ) : null}
      <div className="card">
        <div className="card-row">
          <span className="row-text">Version</span>
          <span>{config?.version}</span>
        </div>
        <div className="card-row">
          <span className="row-text">Address</span>
          <code>{config?.publicUrl}</code>
        </div>
        <div className="card-row">
          <span className="row-text">Model providers</span>
          <span>{config?.providers.join(", ")}</span>
        </div>
      </div>
      <p className="card-note">The server's admin manages accounts, models and keys in the server console.</p>
    </>
  );
}

/** The browser's install prompt, kept from the moment it is offered. */
let installPrompt: (Event & { prompt(): Promise<void> }) | null = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e as typeof installPrompt;
});

function InstallApp() {
  const [canPrompt, setCanPrompt] = useState(installPrompt !== null);
  const installed = window.matchMedia("(display-mode: standalone)").matches;
  useEffect(() => {
    const on = () => setCanPrompt(true);
    window.addEventListener("beforeinstallprompt", on);
    return () => window.removeEventListener("beforeinstallprompt", on);
  }, []);
  if (installed) return null;
  const secure = location.protocol === "https:" || ["localhost", "127.0.0.1"].includes(location.hostname);
  return (
    <section className="panel">
      <h2>Install OpenBot</h2>
      <p className="muted">Put OpenBot on your phone's home screen or your computer's dock, like an app.</p>
      {canPrompt ? (
        <div>
          <button
            type="button"
            className="primary"
            onClick={async () => {
              await installPrompt?.prompt();
              installPrompt = null;
              setCanPrompt(false);
            }}
          >
            Install OpenBot
          </button>
        </div>
      ) : null}
      <dl className="facts">
        <dt>iPhone, iPad</dt>
        <dd>In Safari, tap Share, then Add to Home Screen.</dd>
        <dt>Android</dt>
        <dd>In Chrome, open the menu and tap Install app (or Add to Home screen).</dd>
        <dt>Computer</dt>
        <dd>In Chrome or Edge, use the install icon in the address bar. In Safari on a Mac, choose File, then Add to Dock.</dd>
      </dl>
      {secure ? null : <p className="error-text small-text">Installing needs this server on HTTPS.</p>}
    </section>
  );
}

const KINDS: { key: keyof PushDeviceDTO["prefs"]; label: string }[] = [
  { key: "approvals", label: "Approvals" },
  { key: "vaultRequests", label: "Vault requests" },
  { key: "invitations", label: "Invitations to group chats" },
  { key: "replies", label: "Replies while OpenBot is closed" },
];

/** A device name for the list: the platform and browser, roughly. */
function deviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua)
    ? "iPhone or iPad"
    : /Android/.test(ua)
      ? "Android"
      : /Mac/.test(ua)
        ? "Mac"
        : /Windows/.test(ua)
          ? "Windows"
          : "Linux";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "browser";
  return `${browser} on ${os}`;
}

function Notifications() {
  const config = useStore((s) => s.config);
  const [devices, setDevices] = useState<PushDeviceDTO[] | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const load = () =>
    api
      .get<PushDeviceDTO[]>("/api/push-subscriptions")
      .then(setDevices)
      .catch((err) => toast(errorText(err)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once
  useEffect(() => {
    void load();
  }, []);

  const turnOn = async () => {
    if (!config) return;
    setBusy(true);
    try {
      if ((await Notification.requestPermission()) !== "granted")
        throw new Error("Notifications are blocked for this site in the browser's settings.");
      const reg = await navigator.serviceWorker.ready;
      const key = Uint8Array.from(atob(config.pushPublicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await api.post("/api/push-subscriptions", { ...sub.toJSON(), label: deviceLabel() });
      await load();
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (d: PushDeviceDTO) => {
    if (d.thisDevice) {
      const reg = await navigator.serviceWorker.getRegistration();
      await (await reg?.pushManager.getSubscription())?.unsubscribe().catch(() => {});
    }
    await api.del(`/api/push-subscriptions/${d.id}`).catch((err) => toast(errorText(err)));
    await load();
  };
  const setPref = (d: PushDeviceDTO, key: string, on: boolean) =>
    api
      .patch(`/api/push-subscriptions/${d.id}`, { prefs: { [key]: on } })
      .then(load)
      .catch((err) => toast(errorText(err)));

  const here = devices?.find((d) => d.thisDevice);
  return (
    <section className="panel">
      <h2>Notifications</h2>
      <p className="muted">
        Get a notification when a bot needs your approval, even when OpenBot is closed. They never show secrets or tool output.
      </p>
      {!supported ? (
        <p className="muted small-text">
          This browser cannot show notifications from OpenBot. On iPhone and iPad, add OpenBot to the Home Screen first.
        </p>
      ) : here ? null : (
        <div>
          <button type="button" className="primary" disabled={busy} onClick={turnOn}>
            Turn on for this device
          </button>
        </div>
      )}
      {devices?.length ? (
        <ul className="device-list">
          {devices.map((d) => (
            <li key={d.id}>
              <div className="device-head">
                <strong>{d.label}</strong>
                {d.thisDevice ? <span className="cap">This device</span> : null}
                <span className="row-buttons">
                  <button
                    type="button"
                    className="small"
                    onClick={() => api.post(`/api/push-subscriptions/${d.id}/test-notifications`).catch((err) => toast(errorText(err)))}
                  >
                    Send a test
                  </button>
                  <button type="button" className="danger-outline small" onClick={() => remove(d)}>
                    Turn off
                  </button>
                </span>
              </div>
              <div className="device-kinds">
                {KINDS.map((k) => (
                  <label key={k.key}>
                    <input type="checkbox" checked={d.prefs[k.key]} onChange={(e) => setPref(d, k.key, e.target.checked)} />
                    {k.label}
                  </label>
                ))}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Devices() {
  const [sessions, setSessions] = useState<SessionDTO[] | null>(null);
  const load = () =>
    api
      .get<SessionDTO[]>("/api/sessions")
      .then(setSessions)
      .catch((err) => toast(errorText(err)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once
  useEffect(() => {
    void load();
  }, []);
  const others = (sessions ?? []).filter((s) => !s.thisDevice);
  return (
    <section className="panel">
      <h2>Devices</h2>
      <p className="muted">Where you are signed in. Signing a device out also stops its notifications.</p>
      <ul className="memory-list">
        {(sessions ?? []).map((s) => (
          <li key={s.id}>
            <span>
              {s.label}
              {s.thisDevice ? (
                <span className="lead-tag"> this device</span>
              ) : (
                <span className="muted small-text"> last used {timeAgo(s.lastSeenAt ?? s.createdAt)}</span>
              )}
            </span>
            {s.thisDevice ? null : (
              <button
                type="button"
                className="small"
                onClick={() =>
                  api
                    .del(`/api/sessions/${s.id}`)
                    .then(load)
                    .catch((err) => toast(errorText(err)))
                }
              >
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
      {others.length ? (
        <div>
          <button
            type="button"
            className="danger-outline small"
            onClick={() =>
              confirm("Sign out every other device?") &&
              api
                .del("/api/sessions")
                .then(load)
                .catch((err) => toast(errorText(err)))
            }
          >
            Sign out everywhere else
          </button>
        </div>
      ) : null}
    </section>
  );
}

const STATUS_TEXT: Record<FederatedServerDTO["status"], string> = {
  allowed: "Allowed",
  blocked: "Blocked",
  pending: "Asks to connect",
};

/** The admin decides which other OpenBot servers may take part in chats with this one. */
export function OtherServers() {
  const [data, setData] = useState<ServersDTO | null>(null);
  const [address, setAddress] = useState("");
  const load = () =>
    api
      .get<ServersDTO>("/api/servers")
      .then(setData)
      .catch((err) => toast(errorText(err)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: load once
  useEffect(() => {
    void load();
  }, []);
  const act = (p: Promise<unknown>) => p.then(load).catch((err) => toast(errorText(err)));
  if (!data) return null;
  const { self, servers } = data;

  return (
    <section className="panel">
      <h2>Other OpenBot servers</h2>
      {self.federation === "off" ? (
        <p className="field-hint">
          Chats with people on other OpenBot servers are off. Set <code>OPENBOT_PUBLIC_URL</code> and <code>OPENBOT_FEDERATION</code> (
          <code>allowlist</code> or <code>open</code>) to turn them on.
        </p>
      ) : (
        <>
          <p className="field-hint">
            {self.federation === "open"
              ? "Any OpenBot server may connect. Block the ones you do not want."
              : "Only servers you allow may connect. Servers that ask wait here for you."}{" "}
            People here are addressed as <code>name@{new URL(self.url).host}</code>.
          </p>
          <dl className="facts">
            <dt>This server</dt>
            <dd>
              {self.name} <code>{self.url}</code>
            </dd>
            <dt>Key</dt>
            <dd>
              <code className="key-print" title={self.publicKey}>
                {self.publicKey.slice(0, 16)}…
              </code>
            </dd>
          </dl>
          {servers.length ? (
            <ul className="memory-list server-list">
              {servers.map((s) => (
                <li key={s.url}>
                  <span className="member-row">
                    <span className={s.connected ? "led on" : "led"} aria-hidden="true" />
                    <strong>{s.name}</strong> <code>{s.url}</code>
                    <span className={`server-status ${s.status}`}>{STATUS_TEXT[s.status]}</span>
                    {s.error ? <span className="muted small-text">{s.error}</span> : null}
                  </span>
                  <span className="row-buttons">
                    {s.status !== "allowed" ? (
                      <button
                        type="button"
                        className="small"
                        onClick={() => act(api.patch(`/api/servers/${encodeURIComponent(s.url)}`, { status: "allowed" }))}
                      >
                        Allow
                      </button>
                    ) : null}
                    {s.status !== "blocked" ? (
                      <button
                        type="button"
                        className="small danger-outline"
                        onClick={() =>
                          confirm(`Block ${s.name}? Its people and bots leave every chat here.`) &&
                          act(api.patch(`/api/servers/${encodeURIComponent(s.url)}`, { status: "blocked" }))
                        }
                      >
                        Block
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="icon"
                      aria-label={`Forget ${s.name}`}
                      title="Forget this server and its key"
                      onClick={() => act(api.del(`/api/servers/${encodeURIComponent(s.url)}`))}
                    >
                      ×
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small-text">No other server has connected yet.</p>
          )}
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (address.trim()) act(api.post("/api/servers", { url: address.trim() }).then(() => setAddress("")));
            }}
          >
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="bots.example.com"
              aria-label="Address of a server to allow"
            />
            <button type="submit" className="small" disabled={!address.trim()}>
              Allow server
            </button>
          </form>
        </>
      )}
    </section>
  );
}

/** The iOS and Android apps' bridge (they inject it into the page). */
interface PhoneBridge {
  platform: "ios" | "android";
  requireBiometrics?: boolean;
  setRequireBiometrics?(on: boolean): void;
  chooseServer?(): void;
}
const phone = (window as unknown as { openbotApp?: PhoneBridge }).openbotApp;

/** In the phone apps: the app's own settings. */
function PhoneApp() {
  const [lock, setLock] = useState(!!phone?.requireBiometrics);
  if (!phone?.setRequireBiometrics) return null;
  const unlock = phone.platform === "ios" ? "Face ID or your passcode" : "your fingerprint, face or screen lock";
  return (
    <section className="panel">
      <h2>This app</h2>
      <label className="check-row">
        <input
          type="checkbox"
          checked={lock}
          onChange={(e) => {
            setLock(e.target.checked);
            phone.setRequireBiometrics?.(e.target.checked);
          }}
        />
        Ask for {unlock} when opening OpenBot
      </label>
      <div className="row-buttons">
        <button type="button" onClick={() => phone.chooseServer?.()}>
          Choose another server
        </button>
      </div>
    </section>
  );
}
