import { type FormEvent, useEffect, useState } from "react";
import { api, errorText } from "../api.ts";
import { disconnectLive, setState, toast, useStore } from "../store.ts";
import { Field } from "../ui.tsx";

export function Settings() {
  const user = useStore((s) => s.user);
  const config = useStore((s) => s.config);
  const [currentPassword, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const change = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      await api.patch("/api/users/me", { currentPassword, password });
      setCurrent("");
      setPassword("");
      toast("Password changed.", "info");
    } catch (err) {
      setError(errorText(err));
    }
  };

  const signOut = async () => {
    await api.del("/api/session").catch(() => {});
    disconnectLive();
    setState({ user: null, bots: [], computers: [], messages: {}, approvals: [] });
    location.hash = "#/";
  };

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">
            Signed in as <strong>{user?.username}</strong>
            {user?.isAdmin ? " (admin)" : ""}.
          </p>
        </div>
        <button type="button" onClick={signOut}>
          Sign out
        </button>
      </header>

      <section className="panel">
        <h2>Change password</h2>
        <form className="stack" onSubmit={change}>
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
          <div className="row-buttons">
            <button type="submit" className="primary">
              Change password
            </button>
          </div>
        </form>
      </section>

      <InstallApp />

      <section className="panel">
        <h2>This server</h2>
        <dl className="facts">
          <dt>Version</dt>
          <dd>{config?.version}</dd>
          <dt>Address</dt>
          <dd>
            <code>{config?.publicUrl}</code>
          </dd>
          <dt>Model providers</dt>
          <dd>{config?.providers.join(", ")}</dd>
        </dl>
        <p className="field-hint">The server admin sets API keys and providers with environment variables (see the README).</p>
      </section>
    </div>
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
