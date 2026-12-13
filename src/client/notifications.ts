// Notifications in both apps (the web app's Settings, the phone app's You): what they say, the kinds a
// device may get, and where a notification leads (the server's link in it: notifier.ts).

import type { PushDeviceDTO } from "../shared/api.ts";

export const NOTIFICATIONS_ABOUT =
  "Get a notification when a bot needs your approval, even when OpenBot is closed. They never show secrets or tool output.";

/** What a device may be told, each on or off. */
export const PUSH_KINDS: { key: keyof PushDeviceDTO["prefs"]; label: string }[] = [
  { key: "approvals", label: "Approvals" },
  { key: "vaultRequests", label: "Vault requests" },
  { key: "replies", label: "Replies while OpenBot is closed" },
];

/** The chat a notification's link leads to (#/bots/<id>, or one of its other conversations), or none. */
export function notificationChat(url: unknown): { botId: string; threadId?: string } | null {
  if (typeof url !== "string") return null;
  const m = /^#\/bots\/([\w-]+)(?:\/threads\/([^/?#]+))?$/.exec(url);
  if (!m?.[1]) return null;
  let threadId: string | undefined;
  try {
    threadId = m[2] ? decodeURIComponent(m[2]) : undefined;
  } catch {
    return null;
  }
  return threadId && threadId !== "main" ? { botId: m[1], threadId } : { botId: m[1] };
}
