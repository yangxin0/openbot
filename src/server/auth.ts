import type { Store, UserRow } from "./db.ts";

export const SESSION_COOKIE = "openbot_session";
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,31}$/;

export function validateCredentials(username: unknown, password: unknown): string | null {
  if (typeof username !== "string" || !USERNAME_RE.test(username)) {
    return "The username must be 2-32 characters: letters, digits, '.', '_' or '-'.";
  }
  if (typeof password !== "string" || password.length < 8) {
    return "The password must have at least 8 characters.";
  }
  if (password.length > 256) return "The password is too long.";
  return null;
}

export function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id" });
}

export async function checkPassword(store: Store, username: string, password: string): Promise<UserRow | null> {
  const user = store.userByName(username);
  if (!user) {
    // Spend about the same time as a real check so names cannot be probed.
    await Bun.password.verify(password, DUMMY_HASH).catch(() => false);
    return null;
  }
  return (await Bun.password.verify(password, user.password_hash)) ? user : null;
}

const DUMMY_HASH = await Bun.password.hash("not-a-real-password", { algorithm: "argon2id" });

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

export function sessionCookie(token: string, secure: boolean): string {
  const attrs = [`${SESSION_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${SESSION_TTL_MS / 1000}`];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function sessionUser(store: Store, req: Request): UserRow | null {
  const token = readCookie(req, SESSION_COOKIE);
  return token ? store.userBySession(token) : null;
}

export function bearerToken(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (!h?.toLowerCase().startsWith("bearer ")) return null;
  return h.slice(7).trim() || null;
}

/**
 * Requests that change state must come from our own pages. Browsers always
 * send Origin on cross-site POST/PUT/DELETE and on WebSocket upgrades.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser clients (CLI, tests)
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
