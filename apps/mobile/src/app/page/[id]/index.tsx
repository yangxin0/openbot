// A bot's page (the canvas's "A bot's page on a phone"): × and ⋯ at the top, the system's own; its picture,
// name and Edit; its computer, memory and conversations; then its model, permissions, routines and channels.
// ⋯ holds the web app's items: pin, mark unread, hide, copy its ID, save as template, clear chat, delete.

import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { unreadOf } from "../../../../../../src/client/moods.ts";
import { keepBot, loadChannels, loadMemories, loadRoutines, loadThreads, toast, useStore } from "../../../../../../src/client/store.ts";
import type { BotDTO } from "../../../../../../src/shared/api.ts";
import { clearChat, deleteBot } from "../../../bot-actions.ts";
import { BotPicture } from "../../../bot-picture.tsx";
import { useLeaveWhenGone } from "../../../gone.ts";
import { Card, count, Label, Page, Row } from "../../../rows.tsx";
import { FONT, useColors } from "../../../theme.ts";

export default function BotPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const computer = useStore((s) => s.computers.find((x) => x.id === bot?.computerId));
  const model = useStore((s) => s.config?.models.find((m) => m.id === bot?.model));
  const memories = useStore((s) => s.memories[id]);
  const routines = useStore((s) => s.routines[id]);
  const channels = useStore((s) => s.channels[id]);
  const threads = useStore((s) => s.threads[id]);
  useLeaveWhenGone(bot);
  useEffect(() => {
    for (const load of [loadMemories, loadRoutines, loadChannels, loadThreads]) load(id).catch(() => {});
  }, [id]);
  if (!bot) return null;

  const open = (part: string) => router.push({ pathname: `/page/[id]/${part}` as never, params: { id } });
  return (
    <>
      <Stack.Screen options={{ title: "" }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Close" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">{moreMenu(bot)}</Stack.Toolbar>
      {/* The bot's picture 44 under the sheet's top, between the two buttons, as the board has it. */}
      <Page top={36}>
        <View style={styles.hero}>
          <BotPicture bot={bot} size={96} />
          <Text style={[styles.name, { color: c.text }]} accessibilityRole="header">
            {bot.name}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Edit"
            onPress={() => open("edit")}
            style={({ pressed }) => [styles.edit, { backgroundColor: c.raised, borderColor: c.line, opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.editText, { color: c.text }]}>Edit</Text>
          </Pressable>
        </View>
        <Card>
          <Row
            icon={{ ios: "desktopcomputer", android: "computer" }}
            label="Computer"
            value={computer?.name ?? "None"}
            chevron
            onPress={() => open("computer")}
          />
          <Row
            icon={{ ios: "sparkle", android: "auto_awesome" }}
            label="Memory"
            value={memories ? count(memories.length, "fact") : ""}
            chevron
            onPress={() => open("memory")}
            last={!threads || threads.length < 2}
          />
          {threads && threads.length > 1 ? (
            <Row
              icon={{ ios: "bubble.left", android: "chat_bubble" }}
              label="Conversations"
              value={String(threads.length)}
              chevron
              onPress={() => open("conversations")}
              last
            />
          ) : null}
        </Card>
        <Label>Configure bot</Label>
        <Card>
          <Row
            icon={{ ios: "cpu", android: "memory" }}
            label="Model"
            value={model?.provider ?? bot.model.split("/").pop() ?? ""}
            chevron
            onPress={() => open("model")}
          />
          <Row icon={{ ios: "shield", android: "shield" }} label="Permissions" chevron onPress={() => open("permissions")} />
          <Row
            icon={{ ios: "clock", android: "schedule" }}
            label="Routines"
            value={routines ? `${routines.filter((r) => r.enabled).length} on` : ""}
            chevron
            onPress={() => open("routines")}
          />
          <Row
            icon={{ ios: "paperplane", android: "send" }}
            label="Channels"
            value={channels?.length ? String(channels.length) : ""}
            chevron
            onPress={() => open("channels")}
            last
          />
        </Card>
      </Page>
    </>
  );
}

/** ⋯: made by a function, not a component (Stack.Toolbar reads its children's types). */
function moreMenu(bot: BotDTO) {
  const unread = bot.markedUnread || unreadOf(bot) !== null;
  return (
    <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel={`More for ${bot.name}`}>
      <Stack.Toolbar.MenuAction icon="pin" onPress={() => void keepBot(bot.id, { pinned: !bot.pinned })}>
        {bot.pinned ? "Unpin" : "Pin"}
      </Stack.Toolbar.MenuAction>
      <Stack.Toolbar.MenuAction
        icon={unread ? "envelope.open" : "envelope.badge"}
        onPress={() => void keepBot(bot.id, { unread: !unread })}
      >
        {unread ? "Mark as read" : "Mark as unread"}
      </Stack.Toolbar.MenuAction>
      <Stack.Toolbar.MenuAction icon={bot.hidden ? "eye" : "eye.slash"} onPress={() => void keepBot(bot.id, { hidden: !bot.hidden })}>
        {bot.hidden ? "Show in the list" : "Hide from the list"}
      </Stack.Toolbar.MenuAction>
      <Stack.Toolbar.MenuAction
        icon="doc.on.doc"
        onPress={() => {
          void Clipboard.setStringAsync(bot.id);
          toast("ID copied.", "info");
        }}
      >
        Copy ID
      </Stack.Toolbar.MenuAction>
      <Stack.Toolbar.MenuAction
        icon="square.on.square"
        onPress={() => router.push({ pathname: "/page/[id]/template" as never, params: { id: bot.id } })}
      >
        Save as template
      </Stack.Toolbar.MenuAction>
      <Stack.Toolbar.Menu inline title="">
        <Stack.Toolbar.MenuAction icon="eraser" onPress={() => clearChat(bot)}>
          Clear chat…
        </Stack.Toolbar.MenuAction>
        <Stack.Toolbar.MenuAction icon="trash" destructive onPress={() => deleteBot(bot)}>
          Delete bot…
        </Stack.Toolbar.MenuAction>
      </Stack.Toolbar.Menu>
    </Stack.Toolbar.Menu>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", gap: 10, paddingTop: 8, paddingBottom: 14 },
  name: { fontFamily: FONT.semibold, fontSize: 28, letterSpacing: -0.6 },
  edit: { height: 36, paddingHorizontal: 16, borderRadius: 18, borderWidth: 1, justifyContent: "center" },
  editText: { fontFamily: FONT.semibold, fontSize: 15 },
});
