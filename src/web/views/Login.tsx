import { type FormEvent, useState } from "react";
import type { UserDTO } from "../../shared/api.ts";
import { api, errorText } from "../api.ts";
import { loadAll, setState, useStore } from "../store.ts";

export function Login() {
  const signupOpen = useStore((s) => s.signupOpen);
  const [mode, setMode] = useState<"signin" | "signup">(signupOpen ? "signup" : "signin");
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
      const { user } = await api.post<{ user: UserDTO }>(path, { username, password });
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
        <h1 className="wordmark">OpenBot</h1>
        <p className="login-lede">Bots that work on your own computers.</p>
        {mode === "signup" && signupOpen ? <p className="note">Create the first account. It becomes the admin of this server.</p> : null}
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
        {signupOpen ? (
          <button type="button" className="link" onClick={() => setMode(mode === "signup" ? "signin" : "signup")}>
            {mode === "signup" ? "I have an account" : "Create an account"}
          </button>
        ) : null}
      </form>
    </main>
  );
}
