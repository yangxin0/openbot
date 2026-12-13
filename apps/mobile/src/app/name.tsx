// Naming on a small sheet of the system's (the canvas's Phone board, "Your bots"): a bot, one of your
// sections, or a new section a bot goes into. The field, and Save at the sheet's top.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { api, errorText } from "../../../../src/client/api.ts";
import { changeSection, createSection, keepBot, toast } from "../../../../src/client/store.ts";
import { useColors } from "../theme.ts";
import { Field } from "../ui.tsx";

const TITLES = { bot: "Rename bot", section: "Rename section", "new-section": "New section" } as const;

export default function NameSheet() {
  const { kind, id, name } = useLocalSearchParams<{ kind: keyof typeof TITLES; id?: string; name?: string }>();
  const c = useColors();
  const [text, setText] = useState(name ?? (kind === "new-section" ? "New section" : ""));

  /** `typed`: what the field holds on Return; its state may not have every key yet. */
  async function save(typed = text) {
    const named = typed.trim();
    if (!named) return;
    router.back();
    if (kind === "bot" && id) await api.patch(`/api/bots/${id}`, { name: named }).catch((err) => toast(errorText(err)));
    else if (kind === "section" && id) await changeSection(id, { name: named });
    else if (kind === "new-section") {
      const made = await createSection(named);
      if (made && id) await keepBot(id, { sectionId: made.id });
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: TITLES[kind] ?? "Name" }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button accessibilityLabel="Save" disabled={!text.trim()} onPress={() => void save()}>
          Save
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <View style={[styles.page, { backgroundColor: c.main }]}>
        <Field
          label="Name"
          value={text}
          onChangeText={setText}
          autoFocus
          selectTextOnFocus
          returnKeyType="done"
          onSubmitEditing={(e) => void save(e.nativeEvent.text)}
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 16, paddingTop: 16 },
});
