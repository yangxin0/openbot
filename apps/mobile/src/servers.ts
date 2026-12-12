// The servers this phone signed in to, and the session for each (PLAN 160b, the canvas's "Signing in on
// a phone"). The list is kept in the app's small storage, each session in the keychain, never leaving
// this phone; one server is the current one, which the client asks (platform.ts).

import * as SecureStore from "expo-secure-store";
import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import { serverName } from "./address.ts";

export interface Server {
  origin: string;
  name: string;
  /** A session is kept for it: opening it needs no signing in. */
  signedIn: boolean;
}

const LIST = "openbot.servers";
const CURRENT = "openbot.server";
const listeners = new Set<() => void>();

/** The keychain's name for a server's session (letters, digits, dots, dashes and underscores only). */
const sessionKey = (origin: string) => `session.${origin.replace(/[^A-Za-z0-9._-]/g, "_")}`;
const keychain = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

function origins(): string[] {
  try {
    const list = JSON.parse(Storage.getItemSync(LIST) ?? "[]");
    return Array.isArray(list) ? list.filter((o): o is string => typeof o === "string") : [];
  } catch {
    return [];
  }
}

/** The session kept for a server, if any. */
export function sessionOf(origin: string): string | null {
  return SecureStore.getItem(sessionKey(origin), keychain);
}

let snapshot: { servers: Server[]; current: Server | null; session: string | null } | null = null;

function read() {
  snapshot ??= (() => {
    const sessions = new Map(origins().map((origin) => [origin, sessionOf(origin)]));
    const servers = [...sessions].map(([origin, session]) => ({ origin, name: serverName(origin), signedIn: !!session }));
    const current = servers.find((s) => s.origin === Storage.getItemSync(CURRENT)) ?? null;
    return { servers, current, session: current ? (sessions.get(current.origin) ?? null) : null };
  })();
  return snapshot;
}

function changed() {
  snapshot = null;
  for (const fn of listeners) fn();
}

/** The servers you signed in to on this phone, and the one the app shows. */
export const knownServers = () => read().servers;
export const currentServer = () => read().current;
/** The current server's session, read from the keychain once per change. */
export const currentSession = () => read().session;

export function useServers() {
  return useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, read);
}

/** The app shows this server now (one you signed in to before, or one you are about to). */
export function chooseServer(origin: string) {
  const list = origins();
  if (!list.includes(origin)) Storage.setItemSync(LIST, JSON.stringify([...list, origin]));
  Storage.setItemSync(CURRENT, origin);
  changed();
}

/** Signed in: the session is kept, and the server is the current one. */
export function keepSession(origin: string, token: string) {
  SecureStore.setItem(sessionKey(origin), token, keychain);
  chooseServer(origin);
}

/** Signed out (by you, or the server no longer knows the session): its session goes. */
export async function dropSession(origin: string) {
  await SecureStore.deleteItemAsync(sessionKey(origin), keychain);
  changed();
}

/** Leaves the server the app shows: your servers show, each keeping its session and its copy. */
export function leaveCurrent() {
  Storage.removeItemSync(CURRENT);
  changed();
}
