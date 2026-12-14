// Notifications on the phone (PLAN 160h, the canvas's "You on a phone", Notifications): the server's own push
// to Apple or Google (native-push.ts) reaches this phone by its device token, kept on the server as one of
// your push subscriptions for this session. The system asks once, after signing in to a server that can
// notify the phone app; You's Notifications turns it on and off and says what it is told.
//
// A tap opens the chat. Held, an approval offers Allow and Deny: each opens the app at that chat and answers
// there (an action that stays in the background is lost while the app is closed: Expo's notifications run no
// code for it), so the card shows what was chosen.

import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";
import { api, errorText } from "../../../src/client/api.ts";
import { notificationChat } from "../../../src/client/notifications.ts";
import { toast, useStore } from "../../../src/client/store.ts";
import type { ConfigDTO, PushDeviceDTO } from "../../../src/shared/api.ts";
import { afterUnlock } from "./lock.ts";
import { APPROVAL_BUTTONS, answerOf } from "./notification-answers.ts";

/** How long the phone waits for its token from Apple or Google. */
const TOKEN_MS = 30_000;

const os = Platform.OS === "ios" ? "ios" : "android";
const device = Platform.OS === "ios" ? (Platform.isPad ? "iPad" : "iPhone") : "Android";

/** Before anything is drawn: how notifications show while the app is open, and the approvals' answers. */
export function setUpNotifications() {
  // While OpenBot is open they still show (the server sends replies only while no OpenBot is open).
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
  // An approval's buttons: Allow (once) and Deny, or on a desktop approval Allow for this task and Deny. One after
  // the other: each call reads the system's categories and writes them back with its own, so two at once kept only
  // the last (an approval's notification then had no buttons).
  void (async () => {
    for (const [category, buttons] of Object.entries(APPROVAL_BUTTONS))
      await Notifications.setNotificationCategoryAsync(
        category,
        buttons.map((b) => ({
          identifier: b.identifier,
          buttonTitle: b.buttonTitle,
          options: b.destructive
            ? { opensAppToForeground: true, isDestructive: true }
            : { opensAppToForeground: true, isAuthenticationRequired: true },
        })),
      ).catch(() => {});
  })();
}

/** Whether a server can notify this app (its admin set up push for it). */
export const serverCanNotify = (config: ConfigDTO | null) => !!config?.nativePush[os];

/** This copy was built without push (no Apple or Google project of its own): it cannot get a token. */
let unbuilt = false;
export const builtWithoutPush = () => unbuilt;

/**
 * Turns notifications on for this phone: the system's permission (asked if never asked), the device token,
 * and the server keeping it. "blocked": turned off in the phone's Settings; "unbuilt": this copy cannot.
 */
export async function turnOn(): Promise<"on" | "blocked" | "unbuilt"> {
  const allowed = await Notifications.requestPermissionsAsync();
  if (!allowed.granted) return "blocked";
  let token: string;
  try {
    const got = await Promise.race([
      Notifications.getDevicePushTokenAsync(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`No answer from ${os === "ios" ? "Apple" : "Google"}'s push service; try again later.`)),
          TOKEN_MS,
        ),
      ),
    ]);
    token = String(got.data);
  } catch (err) {
    // Apple's: no "aps-environment" entitlement; Google's: no Firebase project in the build.
    if (/aps-environment|FirebaseApp|Firebase/i.test(err instanceof Error ? err.message : String(err))) {
      unbuilt = true;
      return "unbuilt";
    }
    throw err;
  }
  await api.post("/api/push-subscriptions", { platform: os, token, label: `OpenBot app on ${device}` });
  return "on";
}

/** This phone's subscription on the current server, if it has one. */
export async function thisPhone(): Promise<PushDeviceDTO | null> {
  return (await api.get<PushDeviceDTO[]>("/api/push-subscriptions")).find((d) => d.thisDevice) ?? null;
}

/** Whether the phone's Settings let OpenBot notify ("denied": turned off there). */
export const permission = async () => (await Notifications.getPermissionsAsync()).status;

let signedInNow = false;
/** Signed in just now (the sign-in screen): the system asks once the server's settings are known. */
export const askAfterSigningIn = () => {
  signedInNow = true;
};

/** After signing in, a server that can notify the phone app gets this phone (the system asks the first time). */
export function useAskAfterSigningIn() {
  const config = useStore((s) => s.config);
  useEffect(() => {
    if (!config || !signedInNow) return;
    signedInNow = false;
    // Said no, or this copy cannot: You's Notifications says so; nothing is said here.
    if (serverCanNotify(config)) void turnOn().catch(() => {});
  }, [config]);
}

/** What the server put in a notification: its link and, for an approval, the approval's id. */
export function pushFields(request: Notifications.NotificationRequest): { url?: unknown; approvalId?: unknown } {
  const trigger = request.trigger as {
    type?: string;
    payload?: Record<string, unknown>;
    remoteMessage?: { data?: Record<string, unknown> };
  };
  // Apple's: beside "aps" in the payload; Google's: the message's data; else the notification's own data.
  return trigger?.payload ?? trigger?.remoteMessage?.data ?? (request.content.data as Record<string, unknown> | null) ?? {};
}

/** Where a phone goes for a notification's link: over your bots (whatever was open goes), the chat, then its
 * other conversation if it was about one. */
function open(url: unknown) {
  const chat = notificationChat(url);
  if (!chat) return;
  router.dismissTo("/");
  router.push({ pathname: "/bots/[id]", params: { id: chat.botId } });
  if (chat.threadId) router.push({ pathname: "/page/[id]/thread" as never, params: { id: chat.botId, thread: chat.threadId } });
}

/** The notifications already acted on (the hook gives the same one until it hears it was cleared). */
const handled = new WeakSet<Notifications.NotificationResponse>();

/**
 * A notification tapped or answered (also the one that started the app), once the app's screens can show and
 * who is signed in is known. An answer goes at once (the approvals may not be loaded yet); one that cannot be
 * taken (answered already elsewhere) says why.
 */
export function useNotificationAnswers(ready: boolean) {
  const last = Notifications.useLastNotificationResponse();
  const user = useStore((s) => s.user);
  useEffect(() => {
    if (!ready || !last || user === undefined || handled.has(last)) return;
    handled.add(last);
    Notifications.clearLastNotificationResponse();
    // Signed out: no chat to open and nothing to answer.
    if (!user) return;
    const { url, approvalId } = pushFields(last.notification.request);
    const answer = answerOf(last.actionIdentifier);
    if (answer && typeof approvalId === "string")
      void api.patch(`/api/approvals/${encodeURIComponent(approvalId)}`, { decision: answer }).catch((err) => toast(errorText(err)));
    afterUnlock(() => open(url));
  }, [ready, last, user]);
}
