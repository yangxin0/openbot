// A bot's permissions (the canvas's "A bot's page on a phone", Permissions): Ask or Allow for each kind of
// step, chosen at once; the sites where its browser actions are always allowed, each with Stop allowing;
// then the web app's note.

import { Stack, useLocalSearchParams } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { patchBot, toast, useStore } from "../../../../../../src/client/store.ts";
import type { BotDTO, Permission } from "../../../../../../src/shared/api.ts";
import { Card, Hint, Label, Page, Row } from "../../../rows.tsx";
import { Segmented } from "../../../segmented";
import { FONT, useColors } from "../../../theme.ts";

const KINDS: { key: keyof BotDTO["permissions"]; label: string }[] = [
  { key: "shell", label: "Run commands and take screenshots" },
  { key: "write", label: "Change files" },
  { key: "browser", label: "Click and type in the browser" },
  { key: "desktop", label: "Use apps on the desktop" },
];
const CHOICES = [
  { value: "ask", title: "Ask" },
  { value: "allow", title: "Allow" },
] as const;

export default function Permissions() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  if (!bot) return null;
  return (
    <>
      <Stack.Screen options={{ title: "Permissions" }} />
      <Page>
        <Card>
          {KINDS.map((k, i) => (
            <View key={k.key}>
              <View style={styles.row}>
                <Text style={[styles.label, { color: c.text }]}>{k.label}</Text>
                <Segmented<Permission>
                  label={k.label}
                  options={CHOICES}
                  value={bot.permissions[k.key]}
                  onChange={(v) => void patchBot(bot, { permissions: { [k.key]: v } })}
                />
              </View>
              {i < KINDS.length - 1 ? <View style={[styles.line, { backgroundColor: c.line }]} /> : null}
            </View>
          ))}
        </Card>
        {bot.allowedSites.length ? (
          <>
            <Label>Always allowed in the browser</Label>
            <Card>
              {bot.allowedSites.map((site, i) => (
                <Row
                  key={site}
                  label={site}
                  last={i === bot.allowedSites.length - 1}
                  end={
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Stop allowing ${site}`}
                      hitSlop={8}
                      onPress={() =>
                        void api.del(`/api/bots/${bot.id}/site-grants/${encodeURIComponent(site)}`).catch((err) => toast(errorText(err)))
                      }
                    >
                      <Text style={[styles.stop, { color: c.text }]}>Stop allowing</Text>
                    </Pressable>
                  }
                />
              ))}
            </Card>
          </>
        ) : null}
        <Hint>
          Reading files and web pages is always allowed. With “Ask”, the bot waits for your approval in the chat, where you can allow once,
          for the rest of the task, or always.
        </Hint>
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 12, paddingVertical: 10, minHeight: 56 },
  label: { flex: 1, fontFamily: FONT.regular, fontSize: 15.5, lineHeight: 21 },
  line: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  stop: { fontFamily: FONT.semibold, fontSize: 15 },
});
