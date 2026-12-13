// Your server (the canvas's "Signing in on a phone"): its address, then Connect, which asks it whether
// OpenBot answers before signing in; Your servers opens one you signed in to on this phone.

import { router } from "expo-router";
import { useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { serverOrigin } from "../address.ts";
import { chooseServer, type Server, useServers } from "../servers.ts";
import { FONT, useColors } from "../theme.ts";
import { Field, MainButton, Note, Wrong } from "../ui.tsx";

/** How long a server may take to say it is OpenBot. */
const ASK_MS = 10_000;

/** Whether an OpenBot server answers at this address (its /healthz). */
async function answers(origin: string): Promise<boolean> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ASK_MS);
  try {
    const res = await fetch(`${origin}/healthz`, { signal: stop.signal, credentials: "omit" });
    return res.ok && (await res.json())?.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export default function ServerScreen() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { servers } = useServers();
  const [address, setAddress] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** `typed`: what the field holds on Return; its state may not have every key yet. */
  async function connect(typed = address) {
    const origin = serverOrigin(typed);
    if (!origin) return setWrong("That is not a server address.");
    setBusy(true);
    setWrong(null);
    const ok = await answers(origin);
    setBusy(false);
    if (!ok) return setWrong(`No OpenBot server answers at ${origin}.`);
    router.push({ pathname: "/sign-in", params: { origin } });
  }

  const open = (s: Server) => (s.signedIn ? chooseServer(s.origin) : router.push({ pathname: "/sign-in", params: { origin: s.origin } }));

  return (
    <ScrollView
      style={{ backgroundColor: c.main }}
      contentContainerStyle={[styles.page, { paddingTop: insets.top + 64, paddingBottom: insets.bottom + 24 }]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <View style={styles.mark}>
        <Image source={require("../../assets/icon.png")} style={styles.icon} accessibilityIgnoresInvertColors />
        <Text style={[styles.title, { color: c.text }]}>OpenBot</Text>
        <Text style={[styles.subtitle, { color: c.muted }]}>Bots that work on your own computers.</Text>
      </View>
      <View style={styles.form}>
        <Field
          label="Server address"
          placeholder="bots.example.com"
          value={address}
          onChangeText={(t) => {
            setAddress(t);
            setWrong(null);
          }}
          wrong={!!wrong}
          keyboardType="url"
          textContentType="URL"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={(e) => void connect(e.nativeEvent.text)}
        />
        {wrong ? <Wrong>{wrong}</Wrong> : null}
        <Note>OpenBot runs on a server you or your team host. You sign in on the next screen.</Note>
        {/* Ready with the field empty too, as its board has it: Connect then says what is missing. */}
        <MainButton label={busy ? "Connecting…" : "Connect"} busy={busy} onPress={() => void connect()} />
      </View>
      {servers.length ? (
        <View style={styles.known}>
          <Text style={[styles.label, { color: c.muted }]}>Your servers</Text>
          <View style={[styles.card, { backgroundColor: c.raised }]}>
            {servers.map((s, i) => (
              <Pressable
                key={s.origin}
                accessibilityRole="button"
                accessibilityLabel={s.name}
                onPress={() => open(s)}
                style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
              >
                <Text style={[styles.rowText, { color: c.text }]}>{s.name}</Text>
                <Text style={{ color: c.muted, fontSize: 18 }}>›</Text>
                {i < servers.length - 1 ? <View style={[styles.rowLine, { backgroundColor: c.line }]} /> : null}
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // The mark 64 under the clock's area, and 48 from it to the form, as the board has them.
  page: { paddingHorizontal: 16, gap: 48 },
  mark: { alignItems: "center", gap: 12 },
  icon: { width: 88, height: 88, borderRadius: 20 },
  title: { fontFamily: FONT.semibold, fontSize: 28, letterSpacing: -0.6 },
  subtitle: { fontFamily: FONT.regular, fontSize: 15 },
  form: { gap: 10 },
  // Your servers 116 under Connect.
  known: { gap: 8, marginTop: 68 },
  label: { fontFamily: FONT.regular, fontSize: 14, paddingHorizontal: 4 },
  card: { borderRadius: 16, overflow: "hidden" },
  row: { height: 52, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 12 },
  rowText: { flex: 1, fontFamily: FONT.regular, fontSize: 16 },
  // The line between two servers begins where their names do.
  rowLine: { position: "absolute", left: 16, right: 0, bottom: 0, height: StyleSheet.hairlineWidth },
});
