// A chat on the phone (PLAN 160d, the canvas's Phone board, "A chat" and "Typing"). Back (with how many other
// chats wait unread), the bot, and ⋯ (the model and its effort) at the top, the system's own; the messages
// from the phone's copy at once, earlier ones as you scroll up; the composer rides on the keyboard while the
// messages shrink above it. Read marks, sends and the live words are the shared client's.

import { KeyboardAwareLegendList, useKeyboardChatComposerInset } from "@legendapp/list/keyboard";
import type { LegendListRef } from "@legendapp/list/react-native";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useCallback, useEffect, useMemo, useRef } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { errorText } from "../../../../../src/client/api.ts";
import { desktopIndexOf } from "../../../../../src/client/desktop-words.ts";
import { EFFORTS, modelWords } from "../../../../../src/client/models.ts";
import { unreadOf } from "../../../../../src/client/moods.ts";
import {
  chatOnScreen,
  chatOpened,
  loadEarlier,
  loadThread,
  MAIN,
  markRead,
  patchBot,
  tkey,
  toast,
  unmarkOpened,
  useStore,
} from "../../../../../src/client/store.ts";
import { doingLabel } from "../../../../../src/client/tool-words.ts";
import { type Item, itemsOf } from "../../../../../src/client/transcript.ts";
import { type YourRow, yourRows } from "../../../../../src/client/yours.ts";
import type { BotDTO, ModelOption } from "../../../../../src/shared/api.ts";
import { BotPicture } from "../../bot-picture.tsx";
import { Composer } from "../../chat/composer.tsx";
import { ChatItem, type ItemContext } from "../../chat/items.tsx";
import { Markdown } from "../../chat/markdown.tsx";
import { Yours } from "../../chat/yours.tsx";
import { FONT, useColors } from "../../theme.ts";

type Row =
  | { key: string; kind: "item"; item: Item }
  | { key: string; kind: "yours"; row: YourRow }
  | { key: string; kind: "streaming"; text: string }
  | { key: string; kind: "working"; doing: string };

/** The list follows its end while you are there: new words, new messages, a changed size. */
const FOLLOW_END = { animated: false, on: { dataChange: true, itemLayout: true, layout: true } };

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const k = tkey(id, MAIN);
  const c = useColors();
  const insets = useSafeAreaInsets();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const messages = useStore((s) => s.messages[k]);
  const hasMore = useStore((s) => s.hasMore[k]);
  const streaming = useStore((s) => s.streaming[k]);
  const allInbox = useStore((s) => s.inbox[id]);
  const outbox = useStore((s) => s.outbox);
  const models = useStore((s) => s.config?.models ?? NO_MODELS);
  const unreadElsewhere = useStore((s) => s.bots.filter((b) => b.id !== id && (b.markedUnread || unreadOf(b) !== null)).length);
  const list = useRef<LegendListRef>(null);
  const composer = useRef<ComponentRef<typeof View>>(null);
  const { contentInsetEndAdjustment, onComposerLayout } = useKeyboardChatComposerInset(list, composer, 56);

  useEffect(() => {
    loadThread(id, MAIN).catch((err) => toast(errorText(err)));
  }, [id]);
  useEffect(() => chatOnScreen(id, MAIN), [id]);
  // Replies are read while the chat is open and the app looked at; again when a new message comes.
  const lastAt = messages?.at(-1)?.createdAt ?? 0;
  useFocusEffect(
    // biome-ignore lint/correctness/useExhaustiveDependencies: marked read again when a new message arrives
    useCallback(() => {
      chatOpened(id);
      markRead(id);
      const back = AppState.addEventListener("change", (now) => now === "active" && markRead(id));
      return () => {
        chatOpened(null);
        back.remove();
      };
    }, [id, lastAt]),
  );
  // Opening a chat takes away a mark you set by hand ("Mark as unread").
  const known = !!bot;
  useEffect(() => {
    if (known) unmarkOpened(id);
  }, [id, known]);

  const results = useMemo(() => {
    const map = new Map<string, any>();
    for (const m of messages ?? []) if (m.role === "toolResult" && m.toolCallId) map.set(m.toolCallId, m);
    return map;
  }, [messages]);
  const allApprovals = useStore((s) => s.approvals);
  const allRequests = useStore((s) => s.vaultRequests);
  const computer = useStore((s) => s.computers.find((x) => x.id === bot?.computerId) ?? null);
  const ctx: ItemContext | null = useMemo(
    () =>
      bot
        ? {
            bot,
            results,
            desktop: desktopIndexOf(results.values()),
            approvalFor: new Map(allApprovals.filter((a) => a.botId === bot.id && a.threadId === MAIN).map((a) => [a.toolUseId, a])),
            vaultRequests: allRequests.filter((r) => r.botId === bot.id),
            computer,
          }
        : null,
    [bot, results, allApprovals, allRequests, computer],
  );
  const running = bot?.state === "running" && bot.activeThread === MAIN;
  const doing = running ? doingLabel(messages, streaming) : "";
  const rows = useMemo(() => {
    const out: Row[] = itemsOf(messages ?? [], results).map((item) => ({ key: item.key, kind: "item", item }));
    const inbox = (allInbox ?? []).filter((i) => i.threadId === MAIN);
    for (const row of yourRows(
      inbox,
      outbox.filter((o) => o.botId === id),
    ))
      out.push({ key: row.mine ? `mine-${row.mine.id}` : `waiting-${row.item?.id}`, kind: "yours", row });
    if (streaming?.text) out.push({ key: "streaming", kind: "streaming", text: streaming.text });
    else if (running) out.push({ key: "working", kind: "working", doing });
    return out;
  }, [messages, results, allInbox, outbox, id, streaming, running, doing]);

  if (!bot || !ctx) return null;
  const back = unreadElsewhere ? `Back to your bots, ${unreadElsewhere} unread` : "Back to your bots";
  return (
    <View style={[styles.page, { backgroundColor: c.main }]}>
      <Stack.Screen options={{ headerShown: true, title: "", headerTitle: () => <BotTitle bot={bot} /> }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="chevron.left" accessibilityLabel={back} onPress={() => router.back()}>
          {unreadElsewhere ? <Stack.Toolbar.Badge>{String(unreadElsewhere)}</Stack.Toolbar.Badge> : null}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">{modelMenu(bot, models)}</Stack.Toolbar>
      <KeyboardAwareLegendList
        ref={list}
        data={rows}
        keyExtractor={(r) => r.key}
        renderItem={({ item: r }) =>
          r.kind === "item" ? (
            <ChatItem item={r.item} ctx={ctx} />
          ) : r.kind === "yours" ? (
            <Yours bot={bot} row={r.row} />
          ) : r.kind === "streaming" ? (
            <View style={[styles.streaming, { backgroundColor: c.raised }]}>
              <Markdown text={r.text} color={c.text} />
            </View>
          ) : (
            <View style={styles.working} accessibilityLabel={`${bot.name}: ${r.doing}`}>
              <BotPicture bot={bot} size={28} />
              <Text style={[styles.doing, { color: c.muted }]}>{r.doing}</Text>
            </View>
          )
        }
        recycleItems={false}
        estimatedItemSize={72}
        initialScrollAtEnd
        maintainScrollAtEnd={FOLLOW_END}
        contentInsetEndAdjustment={contentInsetEndAdjustment}
        keyboardLiftBehavior="whenAtEnd"
        onStartReached={() => {
          if (hasMore) loadEarlier(id, MAIN);
        }}
        onStartReachedThreshold={0.5}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        style={styles.page}
      />
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }} style={styles.foot}>
        <View ref={composer} onLayout={onComposerLayout} style={[styles.composer, { paddingBottom: insets.bottom + 8 }]}>
          <Composer bot={bot} />
        </View>
      </KeyboardStickyView>
    </View>
  );
}

/** The bot at the top: its picture and name; its page opens from here (PLAN 160e). */
function BotTitle({ bot }: { bot: BotDTO }) {
  const c = useColors();
  return (
    <View style={styles.title} accessibilityRole="header" accessibilityLabel={bot.name}>
      <BotPicture bot={bot} size={30} />
      <Text style={[styles.titleText, { color: c.text }]} numberOfLines={1}>
        {bot.name}
      </Text>
    </View>
  );
}

const NO_MODELS: ModelOption[] = [];

/**
 * ⋯: the bot's model (each provider's under its name) and its effort, as the web app's model menu. Made by
 * a function, not a component: Stack.Toolbar reads its children's types and finds nothing in ours.
 */
function modelMenu(bot: BotDTO, models: ModelOption[]) {
  const current = models.find((m) => m.id === bot.model);
  const label = current ? current.provider : (bot.model.split("/").pop() ?? bot.model);
  const providers = [...new Set(models.map((m) => m.provider))];
  const choice = (m: ModelOption) => {
    const w = modelWords(m);
    return (
      <Stack.Toolbar.MenuAction
        key={m.id}
        isOn={m.id === bot.model}
        subtitle={w.note ?? undefined}
        onPress={() => void patchBot(bot, { model: m.id })}
      >
        {w.name}
      </Stack.Toolbar.MenuAction>
    );
  };
  return (
    <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel={`The model: ${label}`}>
      {providers.length > 1
        ? providers.map((p) => (
            <Stack.Toolbar.Menu key={p} inline title={p}>
              {models.filter((m) => m.provider === p).map(choice)}
            </Stack.Toolbar.Menu>
          ))
        : models.map(choice)}
      <Stack.Toolbar.Menu title="Effort" icon="gauge.with.dots.needle.50percent">
        {EFFORTS.map(([value, name]) => (
          <Stack.Toolbar.MenuAction key={value} isOn={bot.effort === value} onPress={() => void patchBot(bot, { effort: value })}>
            {name}
          </Stack.Toolbar.MenuAction>
        ))}
      </Stack.Toolbar.Menu>
    </Stack.Toolbar.Menu>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  list: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16, gap: 14 },
  foot: { position: "absolute", left: 0, right: 0, bottom: 0 },
  composer: { paddingHorizontal: 12, paddingTop: 8 },
  streaming: { alignSelf: "flex-start", maxWidth: "88%", paddingHorizontal: 16, paddingVertical: 12, borderRadius: 20 },
  working: { flexDirection: "row", alignItems: "center", gap: 10 },
  doing: { flex: 1, fontFamily: FONT.regular, fontSize: 14 },
  title: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: 220 },
  titleText: { fontFamily: FONT.semibold, fontSize: 16 },
});
