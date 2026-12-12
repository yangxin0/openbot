// What a bot's menu does on the phone that needs asking first (clear its chat, delete it), in the system's
// own alert, with the web app's words; and naming things, on a sheet of its own (app/name.tsx).

import { router } from "expo-router";
import { Alert } from "react-native";
import { api, errorText } from "../../../src/client/api.ts";
import { toast } from "../../../src/client/store.ts";
import type { BotDTO } from "../../../src/shared/api.ts";

export function clearChat(bot: BotDTO) {
  Alert.alert(`Clear the conversation with ${bot.name}?`, "Memories and routines stay.", [
    { text: "Cancel", style: "cancel" },
    {
      text: "Clear chat",
      style: "destructive",
      onPress: () => void api.del(`/api/bots/${bot.id}/messages`).catch((err) => toast(errorText(err))),
    },
  ]);
}

export function deleteBot(bot: BotDTO) {
  Alert.alert(`Delete ${bot.name}?`, "Its conversation, memories and routines go with it.", [
    { text: "Cancel", style: "cancel" },
    { text: "Delete bot", style: "destructive", onPress: () => void api.del(`/api/bots/${bot.id}`).catch((err) => toast(errorText(err))) },
  ]);
}

/** Names a bot, a section, or a new section a bot goes into (the sheet app/name.tsx). */
export function nameIt(
  what: { kind: "bot"; bot: BotDTO } | { kind: "section"; id: string; name: string } | { kind: "new-section"; botId?: string },
) {
  if (what.kind === "bot") router.push({ pathname: "/name", params: { kind: "bot", id: what.bot.id, name: what.bot.name } });
  else if (what.kind === "section") router.push({ pathname: "/name", params: { kind: "section", id: what.id, name: what.name } });
  else router.push({ pathname: "/name", params: { kind: "new-section", id: what.botId ?? "" } });
}
