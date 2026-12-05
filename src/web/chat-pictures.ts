// Pictures in a chat. A message only says where its pictures are; one is fetched when its
// place comes into view, shown as it comes, and kept on this device, so it is never fetched
// twice (the canvas's "A picture that is still loading" board). A text file of a message goes
// the same way, fetched when it is opened ("A file in a message").

import { useEffect, useSyncExternalStore } from "react";
import type { FileLink } from "../shared/message-files.ts";
import type { PictureLink } from "../shared/message-pictures.ts";
import { savedPictures } from "./history.ts";

/** A picture a chat shows: one of a message (fetched and kept), or one already here (a `data:` address). */
export interface ChatPicture {
  url: string;
  mediaType: string;
  bytes: number;
  width?: number;
  height?: number;
  /** Where this device keeps it; none for a picture that is not to be kept. */
  copy?: string;
}

export type PictureState =
  /** Nobody has looked at it yet. */
  | { status: "waiting" }
  /** On its way: how much has come, and since when (a quick one shows no word). */
  | { status: "loading"; got: number; since: number }
  | { status: "here"; src: string }
  | { status: "failed" };

const WAITING: PictureState = { status: "waiting" };
const states = new Map<string, PictureState>();
const listeners = new Set<() => void>();
const queue: ChatPicture[] = [];
const loads = new Map<string, AbortController>();

/**
 * Pictures fetched at a time. A browser opens six connections to a server; on a slow link a
 * picture holds one for a minute, and Stop, Allow and what you send must still get through.
 */
const AT_ONCE = 2;
/** No byte for this long: it gave up, and says so. */
const SILENCE_MS = 30_000;

const here = (url: string) => url.startsWith("data:") || url.startsWith("blob:");

export function pictureState(p: ChatPicture): PictureState {
  return here(p.url) ? { status: "here", src: p.url } : (states.get(p.url) ?? WAITING);
}

function set(url: string, state: PictureState) {
  states.set(url, state);
  for (const fn of listeners) fn();
}

/** A message's picture as the chat shows it. `list` is the chat's key on this device (none: it is not kept). */
export function chatPicture(link: PictureLink, list: string | null): ChatPicture {
  const at = /\/messages\/(\d+)\/pictures\/(\d+)$/.exec(link.url);
  return {
    url: link.url,
    mediaType: link.media_type,
    bytes: link.bytes,
    width: link.width,
    height: link.height,
    copy: list && at ? savedPictures.key(list, Number(at[1]), Number(at[2])) : undefined,
  };
}

/** A message's file as the chat opens it, kept like a picture. Its bytes come as a `blob:` address. */
export function chatFile(link: FileLink, list: string | null): ChatPicture {
  const at = /\/messages\/(\d+)\/files\/(\d+)$/.exec(link.url);
  return {
    url: link.url,
    mediaType: link.media_type,
    bytes: link.bytes,
    copy: list && at ? savedPictures.key(list, Number(at[1]), `f${at[2]}`) : undefined,
  };
}

async function load(p: ChatPicture) {
  const stop = new AbortController();
  loads.set(p.url, stop);
  let silence: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(() => stop.abort(), SILENCE_MS);
  };
  try {
    const kept = p.copy ? await savedPictures.get(p.copy) : undefined;
    let blob: Blob;
    if (kept) blob = new Blob([kept.bytes], { type: kept.type });
    else {
      heard();
      const res = await fetch(p.url, { credentials: "same-origin", signal: stop.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let got = 0;
      let told = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        heard();
        parts.push(value);
        got += value.length;
        // The line grows a few times a second, not with every packet.
        if (performance.now() - told > 150) {
          told = performance.now();
          const now = states.get(p.url);
          set(p.url, { status: "loading", got, since: now?.status === "loading" ? now.since : told });
        }
      }
      // A connection that broke on the way can end like a whole answer.
      if (got < p.bytes) throw new Error("cut short");
      blob = new Blob(parts, { type: p.mediaType });
      if (p.copy) void savedPictures.put(p.copy, { type: p.mediaType, bytes: await blob.arrayBuffer() });
    }
    if (loads.get(p.url) === stop) set(p.url, { status: "here", src: URL.createObjectURL(blob) });
  } catch {
    if (loads.get(p.url) === stop) set(p.url, { status: "failed" });
  } finally {
    clearTimeout(silence);
    if (loads.get(p.url) === stop) loads.delete(p.url);
    next();
  }
}

function next() {
  while (loads.size < AT_ONCE) {
    const p = queue.shift();
    if (!p) return;
    if (states.get(p.url)?.status === "loading" && !loads.has(p.url)) void load(p);
  }
}

/**
 * Somebody looks at it: it is fetched (in its turn), unless it is here or on its way. What
 * somebody opened by hand (a file) is fetched `atOnce`: it does not wait behind pictures.
 */
export function wantPicture(p: ChatPicture, atOnce = false) {
  if (here(p.url)) return;
  const now = states.get(p.url);
  if (now && now.status !== "waiting") return;
  set(p.url, { status: "loading", got: 0, since: performance.now() });
  if (atOnce) return void load(p);
  queue.push(p);
  next();
}

/** "Try again" on a picture or a file that could not load. */
export function retryPicture(p: ChatPicture, atOnce = false) {
  if (states.get(p.url)?.status !== "failed") return;
  states.delete(p.url);
  wantPicture(p, atOnce);
}

/** Keeps a picture this device already has (one from a chat copy of an older version). */
export function keepPicture(copy: string, mediaType: string, base64: string) {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return savedPictures.put(copy, { type: mediaType, bytes: bytes.buffer });
}

/** Signing out: nothing of the pictures stays in the page either. */
export function forgetPictures() {
  for (const stop of loads.values()) stop.abort();
  loads.clear();
  queue.length = 0;
  for (const s of states.values()) if (s.status === "here") URL.revokeObjectURL(s.src);
  states.clear();
  for (const fn of listeners) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** A picture's state; `wanted` (its place is in view) has it fetched, `atOnce` for what somebody opened. */
export function usePicture(p: ChatPicture, wanted: boolean, atOnce = false): PictureState {
  const local = here(p.url);
  const state = useSyncExternalStore(subscribe, () => (local ? WAITING : (states.get(p.url) ?? WAITING)));
  useEffect(() => {
    if (wanted) wantPicture(p, atOnce);
  }, [wanted, p, atOnce]);
  return local ? { status: "here", src: p.url } : state;
}

/** "120 of 300 KB": what has come of a picture and all of it. */
export function sizeText(got: number, bytes: number): string {
  const mb = bytes >= 1_000_000;
  const n = (b: number) => (mb ? (b / 1_000_000).toFixed(1) : String(Math.round(b / 1000)));
  return `${n(Math.min(got, bytes))} of ${n(bytes)} ${mb ? "MB" : "KB"}`;
}
