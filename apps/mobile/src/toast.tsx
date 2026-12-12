// What goes wrong, said as the web app says it (the store's toast): one short line in a pill under the top,
// for six seconds (the canvas's "Cards in a phone chat").

import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "../../../src/client/store.ts";
import { FONT, useColors } from "./theme.ts";

export function Toast() {
  const toast = useStore((s) => s.toast);
  const c = useColors();
  const insets = useSafeAreaInsets();
  if (!toast) return null;
  return (
    <View pointerEvents="none" style={[styles.place, { top: insets.top + 60 }]}>
      <View
        style={[styles.pill, { backgroundColor: c.raised, borderColor: c.line }]}
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
      >
        <Text style={[styles.text, { color: toast.kind === "error" ? c.danger : c.text }]}>{toast.text}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  pill: { borderRadius: 20, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 10, maxWidth: 360 },
  text: { fontFamily: FONT.medium, fontSize: 14, textAlign: "center" },
});
