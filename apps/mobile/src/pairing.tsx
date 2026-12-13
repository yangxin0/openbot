// Add a computer (the canvas's "A bot's page on a phone", Add a computer, and "You on a phone", Computers): the
// web app's pairing on a sheet. A name first, then Create pairing code; then the one-time code and the commands
// to run on that computer, each with Copy. When it connects, the sheet says so, and a bot it was added for moves
// to it; Done closes it.

import * as Clipboard from "expo-clipboard";
import { router, Stack } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { api, errorText } from "../../../src/client/api.ts";
import { pairCommands } from "../../../src/client/computer-parts.ts";
import { patchBot, toast, useStore } from "../../../src/client/store.ts";
import { ACTION } from "./chrome.ts";
import { Hint, Label, Page, PageField } from "./rows.tsx";
import { FONT, MONO, useColors } from "./theme.ts";
import { MainButton, Wrong } from "./ui.tsx";

/** The pairing sheet; `botId`: the bot it is added for, which moves to it. */
export function Pairing({ botId }: { botId?: string }) {
  const c = useColors();
  const bot = useStore((s) => s.bots.find((b) => b.id === botId));
  const computers = useStore((s) => s.computers);
  const installer = useStore((s) => !!s.config?.installer);
  const [name, setName] = useState("");
  const [code, setCode] = useState<{ code: string; expiresAt: number; serverUrl: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const known = useRef(new Set(computers.map((x) => x.id)));
  const joined = useMemo(() => computers.find((x) => !known.current.has(x.id)), [computers]);
  const moved = useRef(false);
  useEffect(() => {
    if (!joined || !bot || moved.current) return;
    moved.current = true;
    void patchBot(bot, { computerId: joined.id });
  }, [joined, bot]);

  async function create() {
    setBusy(true);
    setError("");
    try {
      setCode(await api.post("/api/pairing-codes", { name: name.trim() || undefined }));
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  }

  if (botId && !bot) return null;
  return (
    <>
      <Stack.Screen options={{ title: "Add a computer", headerBackVisible: false }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Close" onPress={() => router.back()} />
      </Stack.Toolbar>
      {joined ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button variant="done" style={ACTION} accessibilityLabel="Done" onPress={() => router.back()}>
            Done
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      <Page>
        {joined ? (
          <>
            <Text style={[styles.joined, { color: c.text }]}>
              {joined.name} is connected.{bot ? ` ${bot.name} now works on it.` : ""}
            </Text>
            <Hint>
              To keep it connected after a restart, run <Text style={styles.mono}>openbot-computer install-service</Text> on it.
            </Hint>
          </>
        ) : !code ? (
          <>
            <Hint>
              You get a one-time code. Run one command on the computer you want to add; it connects to this server and appears here.
            </Hint>
            <Label>Name (optional)</Label>
            <PageField
              accessibilityLabel="Name (optional)"
              value={name}
              onChangeText={setName}
              placeholder="home-server"
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Hint>Defaults to the computer's host name.</Hint>
            {error ? <Wrong>{error}</Wrong> : null}
            <MainButton label="Create pairing code" busy={busy} onPress={() => void create()} />
          </>
        ) : (
          <>
            <Text style={[styles.code, { color: c.text }]} selectable accessibilityLabel={`Pairing code ${code.code}`}>
              {code.code}
            </Text>
            <Hint center>Valid for 15 minutes, for one computer. Waiting for it to connect…</Hint>
            {pairCommands(code.serverUrl, code.code, installer).map((cmd) => (
              <View key={cmd.label} style={styles.command}>
                <Label>{cmd.label}</Label>
                <View style={[styles.line, { backgroundColor: c.raised }]}>
                  <Text style={[styles.cmdText, { color: c.text }]} selectable>
                    {cmd.text}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Copy: ${cmd.label}`}
                    hitSlop={8}
                    onPress={() => {
                      void Clipboard.setStringAsync(cmd.text);
                      toast("Command copied.", "info");
                    }}
                  >
                    <Text style={[styles.copy, { color: c.text }]}>Copy</Text>
                  </Pressable>
                </View>
              </View>
            ))}
            <Hint>The agent runs bot commands as the user who starts it. Use a normal user account, not root.</Hint>
          </>
        )}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  joined: { fontFamily: FONT.semibold, fontSize: 17, lineHeight: 24, paddingHorizontal: 4, paddingTop: 8 },
  mono: { fontFamily: MONO, fontSize: 12.5 },
  code: { fontFamily: MONO, fontSize: 30, letterSpacing: 3, textAlign: "center", marginTop: 6 },
  command: { gap: 10 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12 },
  cmdText: { flex: 1, fontFamily: MONO, fontSize: 12.5, lineHeight: 19 },
  copy: { fontFamily: FONT.semibold, fontSize: 14.5 },
});
