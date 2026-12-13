// What another app shared into OpenBot (PLAN 160h2, the canvas's "Sharing, dictation and shortcuts on a phone"):
// the system's share sheet hands it to the app (expo-share-intent), which keeps it until its screens can show and
// you are signed in, and the lock is gone; then Send to a bot opens on its own sheet (app/share.tsx).

import { router } from "expo-router";
import { type ShareIntent, useShareIntent } from "expo-share-intent";
import { useEffect } from "react";
import { afterUnlock } from "./lock.ts";

let held: ShareIntent | null = null;
/** What was shared, for Send to a bot. */
export const shared = () => held;
/** Sent or dropped. */
export const doneSharing = () => {
  held = null;
};

export function useSharing(ready: boolean, signedIn: boolean) {
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent();
  useEffect(() => {
    if (!ready || !signedIn || !hasShareIntent) return;
    held = shareIntent;
    resetShareIntent();
    afterUnlock(() => {
      router.dismissTo("/");
      router.push("/share");
    });
  }, [ready, signedIn, hasShareIntent, shareIntent, resetShareIntent]);
}
