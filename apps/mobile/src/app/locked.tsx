// Locked (the canvas's "You on a phone", Locked): over everything until Face ID or the passcode unlocks it.
// It asks at once; Unlock asks again. Neither a swipe nor Android's back takes it away.

import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { BackHandler, StyleSheet, Text, View } from "react-native";
import { unlock } from "../lock.ts";
import { FONT, useColors } from "../theme.ts";
import { MainButton } from "../ui.tsx";

export default function Locked() {
  const c = useColors();
  useEffect(() => {
    void unlock();
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, []);
  return (
    <View style={[styles.page, { backgroundColor: c.main }]}>
      <SymbolView name={{ ios: "lock", android: "lock" } as never} size={40} tintColor={c.text} />
      <Text style={[styles.title, { color: c.text }]}>OpenBot is locked</Text>
      <View style={styles.button}>
        <MainButton label="Unlock" onPress={() => void unlock()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  title: { fontFamily: FONT.semibold, fontSize: 17 },
  // As wide as its word and 28 on each side, as the board has it.
  button: { minWidth: 110, marginTop: 4 },
});
