// The OpenBot servers this app knows. Each server is a profile with its own
// Electron session (a persistent partition), so each keeps its own sign-in.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Profile {
  /** The server's origin, like https://bots.example.com. */
  url: string;
  name: string;
  /** The Electron session that keeps this server's cookies. */
  partition: string;
  addedAt: number;
  /**
   * Bots may not use this computer for this server. Unset by default: a
   * desktop app that is signed in is one of your computers.
   */
  computerOff?: boolean;
}

interface Saved {
  current: string | null;
  profiles: Profile[];
}

/** A server address as typed by a person: https unless http is given; only the origin is kept. */
export function normalizeServer(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export const partitionFor = (origin: string) => `persist:server-${createHash("sha256").update(origin).digest("hex").slice(0, 16)}`;

export class Profiles {
  private data: Saved = { current: null, profiles: [] };

  constructor(private file: string) {
    if (!existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Saved;
      const profiles = (Array.isArray(raw.profiles) ? raw.profiles : []).filter((p) => normalizeServer(p?.url ?? "") === p.url);
      this.data = {
        profiles: profiles.map((p) => ({ ...p, partition: partitionFor(p.url) })),
        current: profiles.some((p) => p.url === raw.current) ? raw.current : (profiles[0]?.url ?? null),
      };
    } catch {
      // A damaged file starts over: the person picks a server again.
    }
  }

  list(): Profile[] {
    return [...this.data.profiles];
  }

  get current(): Profile | null {
    return this.data.profiles.find((p) => p.url === this.data.current) ?? null;
  }

  /** Adds a server (or finds it) and makes it the current one. */
  add(raw: string, name?: string): Profile {
    const url = normalizeServer(raw);
    if (!url) throw new Error("That is not a server address.");
    let profile = this.data.profiles.find((p) => p.url === url);
    if (!profile) {
      profile = { url, name: (name ?? new URL(url).host).slice(0, 100), partition: partitionFor(url), addedAt: Date.now() };
      this.data.profiles.push(profile);
    }
    this.data.current = url;
    this.save();
    return profile;
  }

  use(url: string): Profile | null {
    if (!this.data.profiles.some((p) => p.url === url)) return null;
    this.data.current = url;
    this.save();
    return this.current;
  }

  setComputer(url: string, on: boolean) {
    const p = this.data.profiles.find((x) => x.url === url);
    if (!p) return;
    if (on) delete p.computerOff;
    else p.computerOff = true;
    this.save();
  }

  /** No current server: the picker shows (the known servers stay). */
  useNone() {
    this.data.current = null;
    this.save();
  }

  remove(url: string) {
    this.data.profiles = this.data.profiles.filter((p) => p.url !== url);
    if (this.data.current === url) this.data.current = this.data.profiles[0]?.url ?? null;
    this.save();
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    // Written next to the file, then moved, so a crash never leaves half a file.
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}

/** The route inside the web app for an openbot:// link (openbot://chats/abc → "chats/abc"). */
export function routeOfLink(link: string): string | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (u.protocol !== "openbot:") return null;
  const route = `${u.host}${u.pathname === "/" ? "" : u.pathname}${u.search}`.replace(/^\/+/, "");
  // Routes are plain paths and queries; anything else is ignored.
  return /^[\w\-./?=&%:@]*$/.test(route) ? route : null;
}
