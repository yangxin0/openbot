// Shortcuts (PLAN 160h4, the canvas's "Sharing, dictation and shortcuts on a phone"), as the old phone apps had them:
// a bot's shortcut on the Home Screen ("Ask Writer", the first four of your list, pinned and your sections first,
// none hidden; one opens its chat, after the lock), and Ask a bot in Shortcuts and Siri (app-intents/AskBotIntent.swift),
// which reads what is published here: your bots and the current server. Signed out, both are emptied.

import { requireOptionalNativeModule } from "expo";
import { setEntityCatalogAsync } from "expo-app-intents";
import * as QuickActions from "expo-quick-actions";
import { router } from "expo-router";
import { useEffect } from "react";
import { groupBots } from "../../../src/client/bot-list.ts";
import { useStore } from "../../../src/client/store.ts";
import { afterUnlock } from "./lock.ts";
import { currentServer } from "./servers.ts";

/** The app's own inline module (app-intents/AppIntentsSetup.swift), on iOS. */
const intents = requireOptionalNativeModule<{ botsChanged(): void }>("AppIntentsSetup");
const SHORTCUTS = 4;

/** A bot's shortcut, tapped: its chat, over your bots. */
function openShortcut(action: QuickActions.Action | null) {
  const botId = action?.params?.botId;
  if (typeof botId !== "string") return;
  afterUnlock(() => {
    router.dismissTo("/");
    router.push({ pathname: "/bots/[id]", params: { id: botId } });
  });
}

export function useShortcuts(ready: boolean, signedIn: boolean) {
  const bots = useStore((s) => s.bots);
  const sections = useStore((s) => s.sections);
  const user = useStore((s) => s.user);

  // What the shortcuts offer follows your bots; signed out, nothing.
  useEffect(() => {
    const yours = signedIn && user ? groupBots(bots, sections, () => false).flatMap((g) => (g.kind === "hidden" ? [] : g.bots)) : [];
    const server = currentServer();
    void QuickActions.setItems(
      yours.slice(0, SHORTCUTS).map((b) => ({ id: b.id, title: `Ask ${b.name}`, icon: "symbol:bubble.left", params: { botId: b.id } })),
    ).catch(() => {});
    void Promise.all([
      setEntityCatalogAsync("server", signedIn && server ? [{ id: server.origin, title: server.name }] : []),
      setEntityCatalogAsync(
        "bot",
        yours.map((b) => ({ id: b.id, title: b.name })),
      ),
    ])
      .then(() => intents?.botsChanged())
      .catch(() => {});
  }, [bots, sections, signedIn, user]);

  // The shortcut that opened the app, and those tapped while it runs, once its screens can show.
  useEffect(() => {
    if (!ready || !signedIn) return;
    openShortcut(QuickActions.initial ?? null);
    const sub = QuickActions.addListener(openShortcut);
    return () => sub.remove();
  }, [ready, signedIn]);
}
