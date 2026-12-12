// Your bots (PLAN 160c builds this screen after the canvas's Phone board). For now their names, from
// what the phone saved, then the server's.

import { ScrollView, StyleSheet, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "../../../../src/client/store.ts";
import { FONT, useColors } from "../theme.ts";

export default function Bots() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const bots = useStore((s) => s.bots);
  return (
    <ScrollView style={{ backgroundColor: c.main }} contentContainerStyle={{ paddingTop: insets.top + 24, paddingHorizontal: 20, gap: 12 }}>
      {bots.map((b) => (
        <Text key={b.id} style={[styles.name, { color: c.text }]}>
          {b.name}
        </Text>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  name: { fontFamily: FONT.semibold, fontSize: 16 },
});
