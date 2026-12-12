// The web app's platform (src/client/platform.ts), in a browser and in the desktop app: the page is
// on the server and its cookie says who you are; the copy is in IndexedDB. main.tsx imports this
// first, so the client has it before any of its code runs.

import { setPlatform } from "../client/platform.ts";
import { ALONE } from "./alone.ts";
import { idbCopy, idbPictures } from "./idb-copy.ts";
import { checkWay, checkWays, forgetWays } from "./ways.ts";

/** The desktop app's bridge (apps/desktop/src/preload.ts), when OpenBot runs inside it (the tray: desktop.ts). */
interface DesktopBridge {
  notify(n: { title: string; body: string; url?: string; tag?: string }): void;
  onPresence?(fn: (active: boolean) => void): void;
}
const desktop = (window as unknown as { openbotDesktop?: DesktopBridge }).openbotDesktop;

/** The iOS and Android apps' bridge: they offer "Ask <bot>" shortcuts for your bots. */
const phoneApp = (window as unknown as { openbotApp?: { setBots(bots: { id: string; name: string }[]): void } }).openbotApp;

setPlatform({
  fetch: (path, init) => fetch(path, { ...init, credentials: "same-origin" }),
  socket: () => ({ url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws` }),
  copy: idbCopy,
  pictures: idbPictures,
  setting(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setSetting(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Without storage it holds until the page is closed.
    }
  },
  looked: () => document.visibilityState === "visible",
  onBack(fn) {
    document.addEventListener("visibilitychange", fn);
    window.addEventListener("online", fn);
  },
  onNetwork(fn) {
    window.addEventListener("online", fn);
    (navigator as Navigator & { connection?: EventTarget }).connection?.addEventListener("change", fn);
  },
  // On plain HTTP too (crypto.randomUUID is not).
  random: (count) => crypto.getRandomValues(new Uint8Array(count)),
  show: async (bytes, type) => URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type })),
  unshow(src) {
    if (src.startsWith("blob:")) URL.revokeObjectURL(src);
  },
  alone: ALONE,
  ways: { check: checkWay, checkAll: checkWays, forget: forgetWays },
  notify: desktop ? (n) => desktop.notify(n) : undefined,
  onPresence: desktop?.onPresence ? (fn) => desktop.onPresence?.(fn) : undefined,
  botsChanged: phoneApp ? (bots) => phoneApp.setBots(bots) : undefined,
});
