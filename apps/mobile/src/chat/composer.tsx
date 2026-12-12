// The composer at a chat's foot (the canvas's Phone board, "A chat" and "Typing"): what you write, and
// Send in your bot's colour, or Stop while the bot works and nothing is written. It rides on the keyboard
// (the chat screen holds it in a KeyboardStickyView).

import { SymbolView } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { MAIN, sendMessage, setState, stopBot, useStore } from "../../../../src/client/store.ts";
import { bubbleColors } from "../../../../src/client/transcript.ts";
import type { BotDTO } from "../../../../src/shared/api.ts";
import { FONT, useColors } from "../theme.ts";

export function Composer({ bot }: { bot: BotDTO }) {
  const c = useColors();
  const [text, setText] = useState("");
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  // A message the server refused, taken back to change it ("Edit").
  const editing = useStore((s) => (s.editing?.botId === bot.id ? s.editing : null));
  useEffect(() => {
    if (!editing) return;
    setText(editing.text);
    setState({ editing: null });
    field.current?.focus();
  }, [editing]);
  const stopping = useStore((s) => bot.id in s.stopping);
  // Running in this chat (its main one).
  const working = bot.state === "running" && bot.activeThread === MAIN;
  const own = bubbleColors(bot.color);
  const send = () => {
    const words = text.trim();
    if (!words) return;
    sendMessage(bot.id, { text: words });
    setText("");
  };
  const stop = working && !text.trim();
  return (
    <View style={[styles.box, { backgroundColor: c.raised, borderColor: c.line }]}>
      <TextInput
        ref={field}
        accessibilityLabel={`Message ${bot.name}`}
        placeholder={`Message ${bot.name}`}
        placeholderTextColor={c.muted}
        selectionColor={c.focus}
        value={text}
        onChangeText={setText}
        multiline
        style={[styles.input, { color: c.text }]}
      />
      {stop ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Stop ${bot.name}`}
          disabled={stopping}
          onPress={() => stopBot(bot.id)}
          style={[styles.round, { backgroundColor: c.text, opacity: stopping ? 0.5 : 1 }]}
        >
          <SymbolView name={{ ios: "stop.fill", android: "stop" }} tintColor={c.main} size={16} />
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send"
          disabled={!text.trim()}
          onPress={send}
          style={[styles.round, { backgroundColor: own.background, opacity: text.trim() ? 1 : 0.4 }]}
        >
          <SymbolView name={{ ios: "arrow.up", android: "arrow_upward" }} tintColor={own.color} size={18} weight="semibold" />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    minHeight: 56,
    borderRadius: 28,
    borderWidth: 1,
    paddingLeft: 18,
    paddingRight: 6,
    paddingVertical: 6,
  },
  input: { flex: 1, maxHeight: 140, paddingTop: 11, paddingBottom: 11, fontFamily: FONT.regular, fontSize: 16 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
});
