// A command to run there (the canvas's "You on a phone", A command to run there): what to run on a computer,
// seen from this phone, with Copy, on a sheet over the computer. A program is never added from far away.
// × closes it, and the computer looks again at what it has.

import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { api } from "../../../src/client/api.ts";
import { toast } from "../../../src/client/store.ts";
import { Page } from "./rows.tsx";
import { FONT, MONO, useColors } from "./theme.ts";

/** The sheet's params: what the command is, and the computer that looks again once it is closed. */
export type CommandParams = { title: string; text: string; command: string; computer: string };

export function CommandSheet() {
  const { title, text, command, computer } = useLocalSearchParams<CommandParams>();
  const c = useColors();
  const close = () => {
    router.back();
    void api.post(`/api/computers/${computer}/checks`, {}).catch(() => {});
  };
  return (
    <>
      <Stack.Screen options={{ title, headerBackVisible: false }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Close" onPress={close} />
      </Stack.Toolbar>
      <Page>
        <Text style={[styles.text, { color: c.text }]}>{text}</Text>
        <View style={[styles.line, { backgroundColor: c.raised }]}>
          <Text style={[styles.command, { color: c.text }]} selectable>
            {command}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Copy the command"
            hitSlop={8}
            onPress={() => {
              void Clipboard.setStringAsync(command);
              toast("Command copied.", "info");
            }}
          >
            <Text style={[styles.copy, { color: c.text }]}>Copy</Text>
          </Pressable>
        </View>
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  text: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 22.5, paddingHorizontal: 4, paddingTop: 4 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12 },
  command: { flex: 1, fontFamily: MONO, fontSize: 12.5, lineHeight: 19 },
  copy: { fontFamily: FONT.semibold, fontSize: 14.5 },
});
