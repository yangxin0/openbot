// What a bot remembers (the canvas's "A bot's page on a phone", Memory): its facts as the web app lists them;
// hold one for the system's menu (Delete); the field under the list adds one.

import { Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { loadMemories, toast, useStore } from "../../../../../../src/client/store.ts";
import { HoldMenu } from "../../../hold-menu";
import { Card, Hint, Page, TextRow } from "../../../rows.tsx";
import { FONT, useColors } from "../../../theme.ts";

export default function Memory() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const memories = useStore((s) => s.memories[id]);
  const [text, setText] = useState("");
  useEffect(() => {
    loadMemories(id).catch((err) => toast(errorText(err)));
  }, [id]);

  /** `typed`: what the field holds on Return; its state may not have every key yet (letters were lost). */
  async function add(typed = text) {
    const fact = typed.trim();
    if (!fact) return;
    try {
      await api.post(`/api/bots/${id}/memories`, { text: fact });
      setText("");
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Memory" }} />
      <Page>
        <Card>
          {memories?.length ? (
            memories.map((m, i) => (
              <HoldMenu
                key={m.id}
                label={m.text}
                a11yRole="text"
                items={[
                  {
                    title: "Delete",
                    icon: "trash",
                    destructive: true,
                    onPress: () => void api.del(`/api/bots/${id}/memories/${m.id}`).catch((err) => toast(errorText(err))),
                  },
                ]}
              >
                <TextRow text={m.text} last={i === memories.length - 1} />
              </HoldMenu>
            ))
          ) : memories ? (
            <Text style={[styles.empty, { color: c.muted }]}>
              Nothing yet. The bot saves facts here when you ask it to remember something.
            </Text>
          ) : null}
        </Card>
        <Card>
          <View style={styles.add}>
            <TextInput
              accessibilityLabel="Add a fact the bot should know"
              placeholder="Add a fact the bot should know"
              placeholderTextColor={c.muted}
              selectionColor={c.focus}
              value={text}
              onChangeText={setText}
              onSubmitEditing={(e) => void add(e.nativeEvent.text)}
              returnKeyType="done"
              submitBehavior="submit"
              style={[styles.field, { color: c.text }]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add"
              disabled={!text.trim()}
              onPress={() => void add()}
              style={[styles.addButton, { backgroundColor: c.text, opacity: text.trim() ? 1 : 0.4 }]}
            >
              <Text style={[styles.addText, { color: c.main }]}>Add</Text>
            </Pressable>
          </View>
        </Card>
        {memories?.length ? <Hint>The bot saves facts here when you ask it to remember something. Hold a fact to delete it.</Hint> : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  empty: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 21, padding: 16 },
  add: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 50, paddingLeft: 16, paddingRight: 8 },
  field: { flex: 1, fontFamily: FONT.regular, fontSize: 16, paddingVertical: 12 },
  addButton: { height: 34, paddingHorizontal: 14, borderRadius: 17, justifyContent: "center" },
  addText: { fontFamily: FONT.semibold, fontSize: 14.5 },
});
