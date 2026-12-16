// Your bots (PLAN 160c, the canvas's Phone board, "Your bots"): those that need you, pinned, your sections,
// the other bots, and the hidden ones folded at the end; each with its picture, its last message or what it
// does now, and what waits for you. Three levels of text, so the eye lands on names first (PLAN 182): a name
// in the text's colour, its line and the sections soft, the time faint. Shown at once from what the phone
// saved (the store's loadSession), then
// the server's. The search field is the system's, at the bottom; holding a bot or a section opens its menu;
// your initial at the top opens You (app/you), + makes a new bot (app/new-bot.tsx).

import { router, Stack } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { type BotGroup, groupBots, shortTime, wantText } from "../../../../src/client/bot-list.ts";
import { type Mood, moodOf, unreadOf } from "../../../../src/client/moods.ts";
import { changeSection, deleteSection, keepBot, MAIN, tkey, useStore } from "../../../../src/client/store.ts";
import { doingLabel } from "../../../../src/client/tool-words.ts";
import type { BotDTO, SectionDTO } from "../../../../src/shared/api.ts";
import { clearChat, deleteBot, nameIt } from "../bot-actions.ts";
import { BotPicture } from "../bot-picture.tsx";
import type { HoldItem } from "../hold-items.ts";
import { HoldMenu } from "../hold-menu";
import { type Colors, FONT, useColors } from "../theme.ts";

type Line =
  | { kind: "head"; key: string; group: BotGroup; count?: number }
  | { kind: "bot"; key: string; bot: BotDTO; mood: Mood }
  | { kind: "hidden"; key: string; count: number; open: boolean };

export default function Bots() {
  const c = useColors();
  const user = useStore((s) => s.user);
  const bots = useStore((s) => s.bots);
  const sections = useStore((s) => s.sections);
  const approvals = useStore((s) => s.approvals);
  const vaultRequests = useStore((s) => s.vaultRequests);
  const [query, setQuery] = useState("");
  const [hiddenOpen, setHiddenOpen] = useState(false);

  const lines = useMemo(() => {
    const facts = { approvals, vaultRequests };
    const moods = new Map(bots.map((b) => [b.id, moodOf(b, facts)]));
    const q = query.trim().toLowerCase();
    const matching = q ? bots.filter((b) => b.name.toLowerCase().includes(q)) : bots;
    const out: Line[] = [];
    for (const g of groupBots(matching, sections, (b) => moods.get(b.id) === "waiting", q !== "")) {
      if (g.kind === "hidden") {
        const open = hiddenOpen || q !== "";
        out.push({ kind: "hidden", key: "hidden", count: g.bots.length, open });
        if (!open) continue;
      } else
        out.push({ kind: "head", key: `head-${g.section?.id ?? g.kind}`, group: g, count: g.kind === "needs" ? g.bots.length : undefined });
      for (const b of g.bots) out.push({ kind: "bot", key: b.id, bot: b, mood: moods.get(b.id) ?? "idle" });
    }
    return out;
  }, [bots, sections, approvals, vaultRequests, query, hiddenOpen]);

  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "" }} />
      <Stack.SearchBar placeholder="Search" onChangeText={(e) => setQuery(e.nativeEvent.text)} onCancelButtonPress={() => setQuery("")} />
      <Stack.Toolbar placement="left">
        {/* You as the board draws it: your initial in a circle of 44 (a button of words is a wider pill). */}
        <Stack.Toolbar.View>
          <Pressable accessibilityRole="button" accessibilityLabel="You" onPress={() => router.push("/you")} style={styles.you}>
            <Text style={[styles.youText, { color: c.text }]}>{(user?.username ?? "").charAt(0).toUpperCase()}</Text>
          </Pressable>
        </Stack.Toolbar.View>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="plus" accessibilityLabel="Create a bot" onPress={() => router.push("/new-bot")} />
      </Stack.Toolbar>
      <Stack.Toolbar>
        <Stack.Toolbar.SearchBarSlot />
      </Stack.Toolbar>
      <FlatList
        style={{ backgroundColor: c.main }}
        contentContainerStyle={styles.list}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        data={lines}
        keyExtractor={(l) => l.key}
        renderItem={({ item }) =>
          item.kind === "head" ? (
            <Head group={item.group} count={item.count} sections={sections} c={c} />
          ) : item.kind === "hidden" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Hidden, ${item.count}`}
              accessibilityState={{ expanded: item.open }}
              onPress={() => setHiddenOpen(!hiddenOpen)}
              style={styles.head}
            >
              <Text style={[styles.headText, { color: c.soft }]}>
                Hidden · {item.count} {item.open ? "⌄" : "›"}
              </Text>
            </Pressable>
          ) : (
            <Row bot={item.bot} mood={item.mood} sections={sections} c={c} />
          )
        }
      />
    </>
  );
}

/** A group's heading; holding one of your sections opens its menu. */
function Head({ group, count, sections, c }: { group: BotGroup; count?: number; sections: SectionDTO[]; c: Colors }) {
  const head = (
    <View style={styles.head}>
      <Text style={[styles.headText, { color: c.soft }]} accessibilityRole="header">
        {group.label}
      </Text>
      {count ? (
        <View style={[styles.chip, { backgroundColor: c.amberBg }]}>
          <Text style={[styles.chipText, { color: c.amber }]}>{count}</Text>
        </View>
      ) : null}
    </View>
  );
  const s = group.section;
  if (!s) return head;
  const at = sections.findIndex((x) => x.id === s.id);
  const items: HoldItem[] = [
    { title: "Rename…", icon: "pencil", onPress: () => nameIt({ kind: "section", id: s.id, name: s.name }) },
    ...(at > 0 ? [{ title: "Move up", icon: "arrow.up", onPress: () => void changeSection(s.id, { position: at - 1 }) }] : []),
    ...(at < sections.length - 1
      ? [{ title: "Move down", icon: "arrow.down", onPress: () => void changeSection(s.id, { position: at + 1 }) }]
      : []),
    { title: "Delete section…", icon: "trash", destructive: true, onPress: () => void deleteSection(s) },
  ];
  return (
    <HoldMenu label={s.name} items={items}>
      {head}
    </HoldMenu>
  );
}

/** A bot: its picture, name and time, then what waits for you, what it does, or its last message. */
function Row({ bot: b, mood, sections, c }: { bot: BotDTO; mood: Mood; sections: SectionDTO[]; c: Colors }) {
  const approvals = useStore((s) => s.approvals);
  const vaultRequests = useStore((s) => s.vaultRequests);
  const doing = useStore((s) => {
    if (mood !== "working") return "";
    const k = tkey(b.id, b.activeThread ?? MAIN);
    return doingLabel(s.messages[k], s.streaming[k]);
  });
  const unread = unreadOf(b);
  const waiting = mood === "waiting";
  const preview = waiting
    ? wantText(
        approvals.find((a) => a.botId === b.id),
        vaultRequests.find((r) => r.botId === b.id),
      )
    : mood === "working"
      ? doing
      : mood === "failed" && b.failure
        ? `Stopped: ${b.failure}`
        : b.preview
          ? `${b.preview.author === "you" ? "You: " : b.preview.author ? `${b.preview.author}: ` : ""}${b.preview.text}`
          : "No messages yet";
  const markedUnread = !unread && b.markedUnread;
  const isUnread = !!unread || b.markedUnread;
  const items: HoldItem[] = [
    { title: b.pinned ? "Unpin" : "Pin", icon: "pin", onPress: () => void keepBot(b.id, { pinned: !b.pinned }) },
    {
      title: "Move to",
      icon: "folder",
      items: [
        ...sections.map((s) => ({
          title: s.name,
          icon: "folder",
          on: b.sectionId === s.id,
          onPress: () => void keepBot(b.id, { sectionId: s.id }),
        })),
        { title: "Other bots", icon: "tray", on: !b.sectionId, onPress: () => void keepBot(b.id, { sectionId: null }) },
        { title: "New section…", icon: "folder.badge.plus", onPress: () => nameIt({ kind: "new-section", botId: b.id }) },
      ],
    },
    {
      title: isUnread ? "Mark as read" : "Mark as unread",
      icon: "message.badge",
      onPress: () => void keepBot(b.id, { unread: !isUnread }),
    },
    { title: "Rename…", icon: "pencil", onPress: () => nameIt({ kind: "bot", bot: b }) },
    {
      title: b.hidden ? "Show in the list" : "Hide from the list",
      icon: b.hidden ? "eye" : "eye.slash",
      onPress: () => void keepBot(b.id, { hidden: !b.hidden }),
    },
    { title: "Clear chat…", icon: "eraser", onPress: () => clearChat(b) },
    { title: "Delete bot…", icon: "trash", destructive: true, onPress: () => deleteBot(b) },
  ];
  return (
    <HoldMenu
      href={`/bots/${b.id}`}
      // What the row says, as one line: its name, what waits for you, its line, what is unread.
      label={[b.name, waiting ? "Asks you" : "", preview, unread ? `${unread} unread` : markedUnread ? "Marked as unread" : ""]
        .filter(Boolean)
        .join(", ")}
      items={items}
    >
      <View style={styles.row}>
        <BotPicture bot={b} size={52} />
        <View style={styles.rowText}>
          <View style={styles.line}>
            <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>
              {b.name}
            </Text>
            {b.preview && !waiting && mood !== "working" ? (
              <Text style={[styles.time, { color: c.faint }]}>{shortTime(b.preview.at)}</Text>
            ) : null}
          </View>
          <View style={styles.line}>
            {waiting ? (
              <View style={[styles.chip, { backgroundColor: c.amberBg }]}>
                <Text style={[styles.chipText, { color: c.amber }]}>Asks you</Text>
              </View>
            ) : null}
            <Text style={[styles.preview, { color: c.soft }]} numberOfLines={1}>
              {preview}
            </Text>
            {unread ? (
              <View style={[styles.badge, { backgroundColor: c.unread }]} accessibilityLabel={`${unread} unread`}>
                <Text style={styles.badgeText}>{unread}</Text>
              </View>
            ) : markedUnread ? (
              <View style={[styles.dot, { backgroundColor: c.unread }]} accessibilityLabel="Marked as unread" />
            ) : null}
          </View>
        </View>
      </View>
    </HoldMenu>
  );
}

const styles = StyleSheet.create({
  // 36 across: the system's glass adds 4 on each side, a circle of 44.
  you: { width: 36, height: 44, alignItems: "center", justifyContent: "center" },
  youText: { fontFamily: FONT.semibold, fontSize: 16 },
  // The first section 64 under the clock's area, as the board has it (10 under the top bar).
  list: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 24 },
  head: { height: 36, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 },
  headText: { fontFamily: FONT.regular, fontSize: 15 },
  chip: { height: 22, paddingHorizontal: 8, borderRadius: 11, justifyContent: "center" },
  chipText: { fontFamily: FONT.semibold, fontSize: 12 },
  row: { height: 76, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 4 },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flex: 1, fontFamily: FONT.medium, fontSize: 17 },
  time: { fontFamily: FONT.regular, fontSize: 13 },
  preview: { flex: 1, fontFamily: FONT.regular, fontSize: 15 },
  badge: { minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  badgeText: { color: "#fff", fontFamily: FONT.semibold, fontSize: 12 },
  dot: { width: 10, height: 10, borderRadius: 5 },
});
