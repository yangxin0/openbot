import { type FormEvent, useEffect, useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { loadAll, setState, useStore } from "../../client/store.ts";
import type { UserDTO } from "../../shared/api.ts";
import { AppMark } from "../ui.tsx";

/** Sign in, create the first account, or sign up with an invitation link (`invite`). */
export function Login({ invite }: { invite?: string }) {
  const signupOpen = useStore((s) => s.signupOpen);
  const [mode, setMode] = useState<"signin" | "signup">(signupOpen || invite ? "signup" : "signin");
  const [inviteState, setInviteState] = useState<"checking" | "ok" | "gone" | null>(invite ? "checking" : null);
  useEffect(() => {
    if (!invite) return;
    api
      .get(`/api/invite-links/${invite}`)
      .then(() => setInviteState("ok"))
      .catch(() => setInviteState("gone"));
  }, [invite]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const path = mode === "signup" ? "/api/users" : "/api/session";
      const { user } = await api.post<{ user: UserDTO }>(path, {
        username,
        password,
        ...(mode === "signup" && inviteState === "ok" ? { invite } : {}),
      });
      if (invite) location.hash = "#/";
      setState({ user });
      await loadAll();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <form className="login-card" onSubmit={submit}>
        <AppMark size={52} />
        <h1 className="wordmark">OpenBot</h1>
        <p className="login-lede">Bots that work on your own computers.</p>
        {inviteState === "ok" && mode === "signup" ? <p className="note">You are invited. Choose a name and a password.</p> : null}
        {inviteState === "gone" ? (
          <p className="note">This invitation was used already or has expired. Ask for a new one, or sign in.</p>
        ) : null}
        {mode === "signup" && signupOpen && !invite ? (
          <p className="note">Create an account on this server. The first one becomes its admin.</p>
        ) : null}
        <label className="field">
          <span className="field-label">Username</span>
          <input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input
            type="password"
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={mode === "signup" ? 8 : undefined}
            required
          />
        </label>
        {error ? <p className="error-text">{error}</p> : null}
        <button className="primary" type="submit" disabled={busy}>
          {mode === "signup" ? "Create account" : "Sign in"}
        </button>
        {signupOpen || inviteState === "ok" ? (
          <button type="button" className="link" onClick={() => setMode(mode === "signup" ? "signin" : "signup")}>
            {mode === "signup" ? "I have an account" : "Create an account"}
          </button>
        ) : null}
      </form>
    </main>
  );
}
