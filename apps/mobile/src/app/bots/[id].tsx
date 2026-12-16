// A chat on the phone (PLAN 160d, the canvas's Phone board, "A chat" and "Typing"). Back (with how many other
// chats wait unread), the bot (its picture and name in one pill, PLAN 182), and ⋯ (the model and its effort) at
// the top, the system's own, floating over the messages, which fade beneath them; the messages from the phone's
// copy at once, earlier ones as you scroll up; the composer rides on the keyboard while the
// messages shrink above it. Read marks, sends and the live words are the shared client's.

import { KeyboardAwareLegendList, useKeyboardChatComposerInset } from "@legendapp/list/keyboard";
import type { LegendListRef } from "@legendapp/list/react-native";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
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
import { GLASS, Pill } from "../../ui.tsx";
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
  const { contentInsetEndAdjustment, onComposerLayout } = useKeyboardChatComposerInset(list, composer, 50);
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
  // While it works, Watch: what it works on now, as the web app's Watch (in ⋯, and floating over the composer).
  const watchNow = bot.state === "running" && canWatch(computer) ? () => watch(bot.id, firstPart(computer, bot, runs ?? NO_RUNS)) : null;
  // The composer 30 from the bottom, as the board has it (the safe area there is 34), and 8 over the keyboard.
  const below = Math.max(insets.bottom - 4, 12);
  // The composer's holder begins 24 over the composer, or with Watch 8 over Watch (which is 18 over the composer).
  // From 24 over the composer down, the fade hides more than half of a row: nothing there takes a press but
  // Watch and the composer (a card's buttons under it, unseen, once did). The fade itself begins 64 over the
  // composer, and the chat's last row rests clear of it: never dimmed, and never where Watch was a moment ago
  // (a press meant for Watch could land on a card's Always allow).
  const room = watchNow ? 8 : 24;
  const fadeTop = watchNow ? -2 : -40;
  const shieldTop = watchNow ? 38 : 0;
  const restOver = watchNow ? 16 : 40;
  const back = unreadElsewhere ? `Back to your bots, ${unreadElsewhere} unread` : "Back to your bots";
  return (
    <View style={[styles.page, { backgroundColor: c.main }]}>
      <Stack.Screen options={{ headerShown: true, title: "", headerTitle: () => <BotTitle bot={bot} /> }} />
      <Stack.Toolbar placement="left">
        {/* Back as the board draws it: one pill, the arrow and how many other chats wait unread. */}
        <Stack.Toolbar.View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={back}
            onPress={() => router.back()}
            style={[styles.back, unreadElsewhere ? styles.backCounting : null]}
          >
            <SymbolView
              name={{ ios: "chevron.left", android: "chevron_left" }}
              tintColor={c.text}
              size={16}
              weight="medium"
              style={styles.backArrow}
            />
            {unreadElsewhere ? (
              <View style={[styles.count, { backgroundColor: c.text }]}>
                <Text style={[styles.countText, { color: c.main }]}>{unreadElsewhere}</Text>
              </View>
            ) : null}
          </Pressable>
        </Stack.Toolbar.View>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">{modelMenu(bot, models, watchNow)}</Stack.Toolbar>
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
        // Its own room at the top, not the system's inset: the keyboard's scroll view counts from 0, and a chat
        // that rested at the inset (-116) jumped up under the top when the keyboard opened, leaving a gap below.
        contentInsetAdjustmentBehavior="never"
        scrollIndicatorInsets={{ top: insets.top + 54 }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.list, { paddingTop: insets.top + 58, paddingBottom: restOver }]}
        style={styles.page}
      />
      <TopFade />
      <KeyboardStickyView offset={{ closed: 0, opened: below - 8 }} style={styles.foot} pointerEvents="box-none">
        {/* The chat's end rests over all of this: the composer, and Watch over it while it shows. */}
        <View
          ref={composer}
          onLayout={onComposerLayout}
          pointerEvents="box-none"
          style={[styles.composer, { paddingTop: room, paddingBottom: below }]}
        >
          {/* The board's fade at the bottom: messages thin out as they near the composer, and none shows under it. */}
          <View
            pointerEvents="none"
            style={[styles.fadeUp, { top: fadeTop, backgroundImage: `linear-gradient(to bottom, ${c.main}00 0%, ${c.main} 100%)` }]}
          />
          <View style={[styles.ground, { top: fadeTop + 81, backgroundColor: c.main }]} />
          <View style={[styles.shield, { top: shieldTop }]} />
          {watchNow ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Watch"
              onPress={watchNow}
              style={({ pressed }) => [styles.watch, { backgroundColor: c.float, borderColor: c.line }, pressed && { opacity: 0.6 }]}
            >
              <SymbolView name={{ ios: "eye", android: "visibility" }} tintColor={c.text} size={16} />
              <Text style={[styles.watchText, { color: c.text }]}>Watch</Text>
            </Pressable>
          ) : null}
          <Composer bot={bot} />
        </View>
      </KeyboardStickyView>
    </View>
  );
}

/**
 * The top of a chat as the board draws it: no bar, the page's ground behind the clock thinning to nothing under
 * the buttons, so messages pass beneath them and fade. The board's fade is the ground for 54 of its 130 points,
 * its buttons 54 down: here the same from the top of the buttons, which begin under the clock (the safe area).
 */
function TopFade() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const height = insets.top + 76;
  const ground = ((insets.top / height) * 100).toFixed(1);
  return (
    <View
      pointerEvents="none"
      style={[styles.fade, { height, backgroundImage: `linear-gradient(to bottom, ${c.main} 0%, ${c.main} ${ground}%, ${c.main}00 100%)` }]}
    />
  );
}

/**
 * The bot at the top, as the board draws it: its picture and its name in one pill, in the row of the buttons, as
 * high as they are and of their glass (so the name reads over the messages that fade beneath); a tap opens its
 * page (the canvas's "A bot's page on a phone").
 */
function BotTitle({ bot }: { bot: BotDTO }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bot.name}'s page`}
      onPress={() => router.push({ pathname: "/page/[id]", params: { id: bot.id } })}
      // The system's glass answers the touch itself; a flat pill dims.
      style={({ pressed }) => pressed && !GLASS && { opacity: 0.6 }}
    >
      <Pill height={44} touched style={styles.title} inside={styles.titleInside}>
        <BotPicture bot={bot} size={28} />
        <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>
          {bot.name}
        </Text>
      </Pill>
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
  // The first message 58 under the clock's area, as the board has it: 14 under the row of the buttons.
  list: { paddingHorizontal: 16, gap: 14 },
  fade: { position: "absolute", left: 0, right: 0, top: 0 },
  foot: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // 28 from the sides, where the list has its search field.
  composer: { paddingHorizontal: 28 },
  // From 64 over the composer's top to 17 into it, then the page's ground to the bottom.
  fadeUp: { position: "absolute", left: 0, right: 0, height: 81 },
  ground: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // Takes the presses that would else reach rows under the fade's dark part and the ground.
  shield: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // The board's Watch: a pill 36 high, 18 over the composer.
  watch: {
    alignSelf: "center",
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginBottom: 18,
  },
  watchText: { fontFamily: FONT.semibold, fontSize: 14 },
  // The board's back: 44 high, a circle alone, a pill with the count (4 between the arrow and it).
  back: { height: 44, minWidth: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  // The system's glass adds 4 on each side of it: 70 wide in all, as the board's.
  backCounting: { minWidth: 62, paddingLeft: 6, paddingRight: 10 },
  backArrow: { width: 20, height: 20 },
  count: { minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  countText: { fontFamily: FONT.semibold, fontSize: 12 },
  // The board's bot: one pill of 44, the picture (28) 10 from its edge, the name 8 after it.
  title: { maxWidth: 200 },
  titleInside: { paddingLeft: 10, paddingRight: 16, flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flexShrink: 1, fontFamily: FONT.medium, fontSize: 17 },
});
