// The lock (the canvas's "You on a phone", Locked): with it on, OpenBot asks for Face ID or the phone's
// passcode when it opens and when it comes back after a minute away, as the iPhone app did. A phone with
// neither set up opens as it is. The lock is a screen of its own over everything (app/locked.tsx).

import * as LocalAuthentication from "expo-local-authentication";
import { router } from "expo-router";
import Storage from "expo-sqlite/kv-store";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";

const KEY = "openbot.lock";
/** Away longer than this, it locks again. */
const AWAY_MS = 60_000;

/** What unlocks it, in the web app's words. */
export const UNLOCK_WITH = Platform.OS === "ios" ? "Face ID" : "your fingerprint or face";

export const lockOn = () => Storage.getItemSync(KEY) === "1";
export const setLock = (on: boolean) => Storage.setItemSync(KEY, on ? "1" : "0");

let shown = false;
/** What waits for the lock to go (a chat a notification opens). */
let waiting: (() => void)[] = [];
function show() {
  if (shown) return;
  shown = true;
  router.push("/locked");
}

/** Locks at the app's start and after a minute away, once its screens can be shown (`ready`). */
export function useLock(ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    if (lockOn()) show();
    let away: number | null = null;
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "background") away = Date.now();
      else if (s === "active") {
        if (lockOn() && away !== null && Date.now() - away > AWAY_MS) show();
        away = null;
      }
    });
    return () => sub.remove();
  }, [ready]);
}

/** Asks for Face ID or the passcode; unlocked, the lock goes. Cancelled, it stays, with Unlock to ask again. */
export async function unlock() {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  const ok =
    level === LocalAuthentication.SecurityLevel.NONE ||
    (await LocalAuthentication.authenticateAsync({ promptMessage: "Unlock OpenBot" })).success;
  if (!ok) return;
  shown = false;
  router.back();
  const now = waiting;
  waiting = [];
  for (const fn of now) fn();
}

/** Runs `fn` now, or once unlocked: nothing opens over the lock. */
export function afterUnlock(fn: () => void) {
  if (shown) waiting.push(fn);
  else fn();
}
