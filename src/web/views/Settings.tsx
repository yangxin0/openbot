import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { NOTIFICATIONS_ABOUT, PUSH_KINDS } from "../../client/notifications.ts";
import { BOT_EYES, type BotEyes } from "../../client/picture-look.ts";
import { botGlyphSvg, stillPictureSvg } from "../../client/picture-svg.ts";
import { setBotEyes, setPictureSizes, setState, signOut as signOutOfServer, toast, useStore } from "../../client/store.ts";
import { timeAgo } from "../../client/transcript.ts";
import type { BotDTO, PushDeviceDTO, SessionDTO, UserDTO } from "../../shared/api.ts";
import { iconSvg, trayGlyphSvg } from "../../shared/brand.ts";
import { ALONE } from "../alone.ts";
import { Icon, type IconName } from "../icons.tsx";
import { usePhone } from "../phone.ts";
import { iconBot, iconChoices } from "../tray-bots.ts";
import { Field, UserMark } from "../ui.tsx";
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

/** The themes there are, with their names. */
const THEMES = [
  ["system", "Follow system"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const;

/** Signs this device out; the chat history it saved goes too. */
async function signOut() {
  await signOutOfServer();
  location.hash = "#/";
}

/**
 * You, on a phone (the canvas's Phone page, after Grok Bot's): your account, then rows for Settings' sections, the
 * theme, templates and this server; in the phone apps their lock and another server; and signing out.
 */
function You() {
  const user = useStore((s) => s.user);
  const computers = useStore((s) => s.computers);
  const theme = THEMES.find(([value]) => value === (localStorage.getItem("openbot.theme") ?? "system"))?.[1] ?? "";
  const [lock, setLock] = useState(!!phone?.requireBiometrics);
  const unlock = phone?.platform === "ios" ? "Face ID" : "your fingerprint or face";
  const row = (icon: IconName, label: string, href: string, value?: string) => (
    <a className="row-line" href={href}>
      <Icon name={icon} />
      <span className="row-line-label">{label}</span>
      {value ? <span className="row-line-value">{value}</span> : null}
      <Icon name="chevron" size={16} />
    </a>
  );
  return (
    <>
      <div className="row-card">
        <a className="row-line account-line" href="#/settings/general">
          <UserMark name={user?.username ?? ""} size={52} />
          <span className="row-line-label">
            <strong>{user?.username}</strong>
            <span className="row-hint">{user?.isAdmin ? "Admin · change password" : "Change password"}</span>
          </span>
          <Icon name="chevron" size={16} />
        </a>
      </div>
      <div className="row-card">
        {row("monitor", "Computers", "#/settings/computers", computers.length ? String(computers.length) : undefined)}
        {row("vault", "Vault", "#/settings/vault")}
        {row("bell", "Notifications", "#/settings/notifications")}
        {row("devices", "Devices", "#/settings/devices")}
      </div>
      <h3 className="row-card-label">App</h3>
      <div className="row-card">
        {row("sparkles", "Theme", "#/settings/general", theme)}
        {row("layers", "Templates", "#/templates")}
        {row("server", "This server", "#/settings/server")}
        {phone?.setRequireBiometrics ? (
          <label className="row-line">
            <Icon name="shield" />
            <span className="row-line-label">Lock with {unlock}</span>
            <input
              type="checkbox"
              checked={lock}
              onChange={(e) => {
                setLock(e.target.checked);
                phone?.setRequireBiometrics?.(e.target.checked);
              }}
            />
          </label>
        ) : null}
        {phone?.chooseServer ? (
          <button type="button" className="row-line" onClick={() => phone?.chooseServer?.()}>
            <Icon name="refresh" />
            <span className="row-line-label">Choose another server</span>
            <Icon name="chevron" size={16} />
          </button>
        ) : null}
      </div>
      <div className="row-card">
        <button type="button" className="row-line sign-out" onClick={signOut}>
          Sign out
        </button>
      </div>
    </>
  );
}

/** Light, dark or the system's choice; kept on this device. */
export function applyTheme(theme = localStorage.getItem("openbot.theme") ?? "system") {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  showThemeColor();
}

/** A phone colours its status bar with it: the page's own colour, in the theme shown. It changes nothing else. */
export function showThemeColor() {
  const chosen = document.documentElement.dataset.theme;
  const dark = chosen ? chosen === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#121212" : "#ffffff");
}

/**
 * Settings, like Grok Bot's: a large dialog over the app with sections on the
 * left and each section's settings in cards. `section` comes from the route
 * (#/settings/computers; #/computers opens the computers).
 */
export function Settings({ section: route, onClose }: { section?: string; onClose: () => void }) {
  /** "computers/<id>" opens that computer. */
  const [section, detail] = (route ?? "general").split("/");
  const user = useStore((s) => s.user);
  const ref = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const shown = SECTIONS.filter((s) => !("admin" in s) || user?.isAdmin);
  const current = shown.find((s) => s.id === section) ?? shown[0];
  // A phone shows you first (from your initial on your bots), then a section on its own (the canvas's Phone page).
  const narrow = usePhone() && !ALONE;
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // Start in the content, not on the first section link.
    content.current?.focus();
  }, []);

  if (narrow)
    return (
      <dialog
        ref={ref}
        className="settings-dialog phone-you"
        aria-label={route ? current.label : "You"}
        onClose={(e) => e.target === ref.current && onClose()}
      >
        <div className="phone-page-top">
          {route ? (
            <a className="float-btn" href="#/settings" aria-label="Back to you">
              <Icon name="back" />
            </a>
          ) : (
            <button type="button" className="float-btn" aria-label="Close settings" onClick={onClose}>
              <Icon name="close" />
            </button>
          )}
          {route ? <h2>{current.label}</h2> : null}
        </div>
        <div ref={content} className="phone-page-body" tabIndex={-1}>
          {!route ? <You /> : null}
          {route && current.id === "general" ? <General /> : null}
          {route && current.id === "computers" ? <ComputersPanel key={detail} open={detail} /> : null}
          {route && current.id === "notifications" ? <Notifications /> : null}
          {route && current.id === "devices" ? <Devices /> : null}
          {route && current.id === "vault" ? <VaultPage /> : null}
          {route && current.id === "server" ? <ThisServer /> : null}
        </div>
      </dialog>
    );

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog natively
    <dialog
      ref={ref}
      className="settings-dialog"
      aria-label="Settings"
      // React passes on the close of a dialog inside this one; only its own counts.
      onClose={(e) => e.target === ref.current && onClose()}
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
        {current.id === "computers" ? <ComputersPanel key={detail} open={detail} /> : null}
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
  const pictureSizes = useStore((s) => s.pictureSizes);
  const botEyes = useStore((s) => s.botEyes);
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
            {THEMES.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="card-row">
          <span className="row-text">Bots' eyes</span>
          <select value={botEyes} onChange={(e) => setBotEyes(e.target.value as BotEyes)}>
            {BOT_EYES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.title}
              </option>
            ))}
          </select>
        </label>
        <div className="card-row">
          <span className="row-text">Show sizes while pictures load</span>
          <button
            type="button"
            className="switch"
            role="switch"
            aria-checked={pictureSizes}
            aria-label="Show sizes while pictures load"
            onClick={() => setPictureSizes(!pictureSizes)}
          />
        </div>
      </div>

      <MenuBarIcon />
      <InstallApp />
      <PhoneApp />
    </>
  );
}

/** The desktop app's bridge, when this page runs in it: it says which system it is on. */
const desktopApp = (window as unknown as { openbotDesktop?: { platform?: string } }).openbotDesktop;
const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/**
 * The menu bar (tray) icon: the drop or one of your bots, drawn in one colour (the canvas's
 * "Menu bar icon: one of your bots" board). Saved on the server, so it follows you; only
 * the desktop app has one.
 */
function MenuBarIcon() {
  const user = useStore((s) => s.user);
  const bots = useStore((s) => s.bots);
  const botEyes = useStore((s) => s.botEyes);
  if (!desktopApp || !user) return null;
  const mac = desktopApp.platform === "darwin";
  const name = mac ? "Menu bar icon" : "Tray icon";
  const chosen = iconBot(bots, user.trayBot);
  const glyph = svgUrl(chosen ? botGlyphSvg(chosen, "ready", 20) : trayGlyphSvg("ready", 20));

  const choose = async (trayBot: string | null) => {
    setState({ user: { ...user, trayBot } });
    try {
      setState({ user: await api.patch<UserDTO>("/api/users/me", { trayBot }) });
    } catch (err) {
      setState({ user });
      toast(errorText(err));
    }
  };
  const choice = (id: string | null, label: string, picture: string, bot?: BotDTO) => (
    <button
      key={id ?? "drop"}
      type="button"
      className="tray-choice"
      aria-pressed={(chosen?.id ?? null) === id}
      title={bot ? `Show ${bot.name} as the icon` : "Show the usual icon"}
      onClick={() => void choose(id)}
    >
      <span className="tray-choice-face">
        <img src={picture} width={36} height={36} alt="" />
      </span>
      {label}
    </button>
  );

  return (
    <>
      <h3 className="card-head">{name}</h3>
      <div className="card">
        <div className="card-row tray-choices">
          {choice(null, "OpenBot", svgUrl(iconSvg("favicon", 36)))}
          {iconChoices(bots).map((b) => choice(b.id, b.name, svgUrl(stillPictureSvg(b, 36, false, botEyes)), b))}
        </div>
        <div className="card-row stack">
          <MenuBarPreview glyph={glyph} theme="light" />
          <MenuBarPreview glyph={glyph} theme="dark" />
          <span className="row-hint">How it looks on a light and a dark {mac ? "menu bar" : "taskbar"}.</span>
        </div>
      </div>
    </>
  );
}

/** A strip of a menu bar with the icon in it, black on a light bar and white on a dark one, as the system tints it. */
function MenuBarPreview({ glyph, theme }: { glyph: string; theme: "light" | "dark" }) {
  return (
    <div className={`menu-bar-preview ${theme}`} aria-hidden="true">
      <img className="menu-bar-glyph" src={glyph} width={20} height={20} alt="" />
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
        <path d="M3 9.5C8 4.8 16 4.8 21 9.5" />
        <path d="M6.6 13.4C9.7 10.6 14.3 10.6 17.4 13.4" />
        <circle cx="12" cy="17.6" r="1.4" fill="currentColor" stroke="none" />
      </svg>
      <svg viewBox="0 0 28 14" width="26" height="13">
        <rect x="1" y="1" width="22" height="12" rx="3.6" fill="none" stroke="currentColor" strokeOpacity=".5" />
        <rect x="3" y="3" width="14" height="8" rx="2" fill="currentColor" />
        <path d="M25 5v4c1-.3 1.6-1 1.6-2S26 5.3 25 5Z" fill="currentColor" fillOpacity=".5" />
      </svg>
      <span>Tue 9:41</span>
    </div>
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
            <span className="row-hint">People, computers, models, push, security and data.</span>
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
      <p className="muted">{NOTIFICATIONS_ABOUT}</p>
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
                {PUSH_KINDS.map((k) => (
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
