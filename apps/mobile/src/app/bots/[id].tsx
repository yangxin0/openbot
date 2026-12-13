// A chat on the phone (PLAN 160d, the canvas's Phone board, "A chat" and "Typing"). Back (with how many other
// chats wait unread), the bot, and ⋯ (the model and its effort) at the top, the system's own, floating over the
// messages, which fade beneath them; the messages
// from the phone's copy at once, earlier ones as you scroll up; the composer rides on the keyboard while the
// messages shrink above it. Read marks, sends and the live words are the shared client's.

import { KeyboardAwareLegendList, useKeyboardChatComposerInset } from "@legendapp/list/keyboard";
import type { LegendListRef } from "@legendapp/list/react-native";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useCallback, useEffect, useRef } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { canWatch, firstPart } from "../../../../../src/client/computer-parts.ts";
import { EFFORTS, modelWords } from "../../../../../src/client/models.ts";
import { unreadOf } from "../../../../../src/client/moods.ts";
import { chatOpened, loadEarlier, MAIN, markRead, patchBot, unmarkOpened, useStore } from "../../../../../src/client/store.ts";
import type { AgentRunDTO, BotDTO, ModelOption } from "../../../../../src/shared/api.ts";
import { BotPicture } from "../../bot-picture.tsx";
import { Composer } from "../../chat/composer.tsx";
import { FOLLOW_END, TranscriptRow, useTranscript } from "../../chat/transcript-view.tsx";
import { useLeaveWhenGone } from "../../gone.ts";
import { FONT, useColors } from "../../theme.ts";
import { watch } from "../../watching.ts";

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { bot, ctx, rows, messages, hasMore } = useTranscript(id, MAIN);
  const models = useStore((s) => s.config?.models ?? NO_MODELS);
  const computer = useStore((s) => s.computers.find((x) => x.id === bot?.computerId) ?? null);
  const runs = useStore((s) => (computer ? s.agentRuns[computer.id] : undefined));
  const unreadElsewhere = useStore((s) => s.bots.filter((b) => b.id !== id && (b.markedUnread || unreadOf(b) !== null)).length);
  const list = useRef<LegendListRef>(null);
  const composer = useRef<ComponentRef<typeof View>>(null);
  const { contentInsetEndAdjustment, onComposerLayout } = useKeyboardChatComposerInset(list, composer, 56);
  useLeaveWhenGone(bot);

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
      <Stack.Toolbar placement="right">
        {modelMenu(
          bot,
          models,
          // While it works, Watch: what it works on now, as the web app's Watch.
          bot.state === "running" && canWatch(computer) ? () => watch(bot.id, firstPart(computer, bot, runs ?? NO_RUNS)) : null,
        )}
      </Stack.Toolbar>
      <KeyboardAwareLegendList
        ref={list}
        data={rows}
        keyExtractor={(r) => r.key}
        renderItem={({ item: r }) => <TranscriptRow row={r} bot={bot} ctx={ctx} />}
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
      <TopFade />
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }} style={styles.foot}>
        <View ref={composer} onLayout={onComposerLayout} style={[styles.composer, { paddingBottom: insets.bottom + 8 }]}>
          <Composer bot={bot} />
        </View>
      </KeyboardStickyView>
    </View>
  );
}

/**
 * The top of a chat as the board draws it: no bar, the page's ground behind the clock thinning to nothing under
 * the buttons, so messages pass beneath them and fade. The board's fade is the ground for 63 of its 150 points,
 * its buttons 54 down: here the same from the top of the buttons, which begin under the clock (the safe area).
 */
function TopFade() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const height = insets.top + 96;
  const ground = (((insets.top + 9) / height) * 100).toFixed(1);
  return (
    <View
      pointerEvents="none"
      style={[styles.fade, { height, backgroundImage: `linear-gradient(to bottom, ${c.main} 0%, ${c.main} ${ground}%, ${c.main}00 100%)` }]}
    />
  );
}

/** The bot at the top: its picture and name; a tap opens its page (the canvas's "A bot's page on a phone"). */
function BotTitle({ bot }: { bot: BotDTO }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bot.name}'s page`}
      onPress={() => router.push({ pathname: "/page/[id]", params: { id: bot.id } })}
      style={({ pressed }) => [styles.title, pressed && { opacity: 0.6 }]}
    >
      <BotPicture bot={bot} size={30} />
      <Text style={[styles.titleText, { color: c.text }]} numberOfLines={1}>
        {bot.name}
      </Text>
    </Pressable>
  );
}

const NO_MODELS: ModelOption[] = [];
const NO_RUNS: AgentRunDTO[] = [];

/**
 * ⋯: Watch while the bot works (the Phone board's "model, watch, threads"), then the bot's model (each
 * provider's under its name) and its effort, as the web app's model menu. Made by a function, not a component:
 * Stack.Toolbar reads its children's types and finds nothing in ours.
 */
function modelMenu(bot: BotDTO, models: ModelOption[], onWatch: (() => void) | null) {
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
      {onWatch ? (
        <Stack.Toolbar.Menu inline title="">
          <Stack.Toolbar.MenuAction icon="eye" onPress={onWatch}>
            Watch
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      ) : null}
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
  fade: { position: "absolute", left: 0, right: 0, top: 0 },
  foot: { position: "absolute", left: 0, right: 0, bottom: 0 },
  composer: { paddingHorizontal: 12, paddingTop: 8 },
  title: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: 220 },
  titleText: { fontFamily: FONT.semibold, fontSize: 16 },
});
