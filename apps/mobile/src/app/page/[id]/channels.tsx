// A bot's channels (the canvas's "A bot's page on a phone", Channels): each as in the web app, with its service,
// who it is there and whether it works; who may talk to the bot there (× removes them); Link my account and
// Invite a guest show a one-time code with Copy; ⋯ turns it off or removes it (asking first). Add a channel
// opens its sheet over the page.

import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { channelStatus, codeNote, KIND_LABEL } from "../../../../../../src/client/channels.ts";
import { loadChannels, toast, useStore } from "../../../../../../src/client/store.ts";
import type { ChannelDTO } from "../../../../../../src/shared/api.ts";
import { MoreMenu } from "../../../more-menu";
import { Card, Hint, Page, Row } from "../../../rows.tsx";
import { type Colors, FONT, MONO, useColors } from "../../../theme.ts";

export default function Channels() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const channels = useStore((s) => s.channels[id]);
  useEffect(() => {
    loadChannels(id).catch((err) => toast(errorText(err)));
  }, [id]);
  if (!bot) return null;
  return (
    <>
      <Stack.Screen options={{ title: "Channels" }} />
      <Page>
        {(channels ?? []).map((ch) => (
          <ChannelCard key={ch.id} channel={ch} />
        ))}
        <Card>
          <Row
            icon={{ ios: "plus", android: "add" }}
            label="Add a channel"
            chevron
            last
            onPress={() => router.push({ pathname: "/page/[id]/add-channel" as never, params: { id } })}
          />
        </Card>
        {channels && channels.length === 0 ? <Hint>Talk to {bot.name} from Telegram, Slack or email, as well as here.</Hint> : null}
      </Page>
    </>
  );
}

function statusColors(c: Colors, status: string) {
  if (status === "connected") return { color: c.on, backgroundColor: "rgba(60,207,122,0.15)" };
  if (status === "error") return { color: c.danger, backgroundColor: c.line };
  return { color: c.muted, backgroundColor: c.line };
}

function ChannelCard({ channel: ch }: { channel: ChannelDTO }) {
  const c = useColors();
  const [code, setCode] = useState<{ code: string; hint: string; role: string } | null>(null);
  const act = (p: Promise<unknown>) => void p.then(() => loadChannels(ch.botId)).catch((err) => toast(errorText(err)));
  const link = async (role: "owner" | "guest") => {
    try {
      setCode(await api.post(`/api/channels/${ch.id}/link-codes`, { role }));
    } catch (err) {
      toast(errorText(err));
    }
  };
  const kind = KIND_LABEL[ch.kind] ?? ch.kind;
  const about = [ch.name === kind ? "" : kind, ch.status === "connected" && ch.statusDetail ? `As ${ch.statusDetail}` : ""]
    .filter(Boolean)
    .join(", ");
  return (
    <Card>
      <View style={styles.body}>
        <View style={styles.head}>
          <Text style={[styles.name, { color: c.text }]} accessibilityRole="header">
            {ch.name}
          </Text>
          <Text style={[styles.about, { color: c.muted }]} numberOfLines={1}>
            {about}
          </Text>
          <Text style={[styles.chip, statusColors(c, ch.status)]}>{channelStatus(ch)}</Text>
        </View>
        {ch.status === "error" && ch.statusDetail ? <Text style={[styles.small, { color: c.danger }]}>{ch.statusDetail}</Text> : null}
        {ch.senders.length ? (
          ch.senders.map((s) => (
            <View key={s.externalId} style={styles.sender}>
              <Text style={[styles.senderText, { color: c.text }]}>
                {s.label} <Text style={[styles.small, { color: c.muted }]}>{s.isOwner ? "you" : "asks you before acting"}</Text>
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${s.label}`}
                hitSlop={10}
                onPress={() => act(api.del(`/api/channels/${ch.id}/senders/${encodeURIComponent(s.externalId)}`))}
              >
                <SymbolView name={{ ios: "xmark", android: "close" } as never} size={14} tintColor={c.muted} />
              </Pressable>
            </View>
          ))
        ) : (
          <Text style={[styles.small, { color: c.muted }]}>
            Nobody can talk to the bot here yet. Link your account first; messages from anyone else are ignored.
          </Text>
        )}
        {code ? (
          <>
            <View style={[styles.codeBox, { backgroundColor: c.main }]}>
              <Text style={[styles.code, { color: c.text }]} selectable>
                {code.code}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Copy the code"
                hitSlop={8}
                onPress={() => {
                  void Clipboard.setStringAsync(code.code);
                  toast("Code copied.", "info");
                }}
              >
                <Text style={[styles.copy, { color: c.text }]}>Copy</Text>
              </Pressable>
            </View>
            <Text style={[styles.small, { color: c.muted }]}>
              {code.hint} {codeNote(code.role)}
            </Text>
          </>
        ) : null}
        <View style={styles.buttons}>
          <Outline label="Link my account" onPress={() => void link("owner")} />
          <Outline label="Invite a guest" onPress={() => void link("guest")} />
          <View style={[styles.round, { borderColor: c.line }]}>
            <MoreMenu
              label={`More for ${ch.name}`}
              icon={{ ios: "ellipsis", android: "⋯" }}
              items={[
                {
                  title: ch.enabled ? "Turn off" : "Turn on",
                  onPress: () => act(api.patch(`/api/channels/${ch.id}`, { enabled: !ch.enabled })),
                },
                {
                  title: "Remove",
                  destructive: true,
                  onPress: () =>
                    Alert.alert(`Remove the channel ${ch.name}?`, "Its conversations stay in the bot's history.", [
                      { text: "Cancel", style: "cancel" },
                      { text: "Remove", style: "destructive", onPress: () => act(api.del(`/api/channels/${ch.id}`)) },
                    ]),
                },
              ]}
            />
          </View>
        </View>
      </View>
    </Card>
  );
}

/** A button with an outline, as wide as its share of the row. */
function Outline({ label, onPress }: { label: string; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.outline, { borderColor: c.line, opacity: pressed ? 0.6 : 1 }]}
    >
      <Text style={[styles.outlineText, { color: c.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingVertical: 14, gap: 10 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { fontFamily: FONT.semibold, fontSize: 16 },
  about: { flex: 1, fontFamily: FONT.regular, fontSize: 13.5 },
  chip: {
    fontFamily: FONT.semibold,
    fontSize: 12,
    lineHeight: 22,
    paddingHorizontal: 8,
    borderRadius: 11,
    overflow: "hidden",
  },
  small: { fontFamily: FONT.regular, fontSize: 13.5, lineHeight: 19 },
  sender: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 },
  senderText: { flex: 1, fontFamily: FONT.regular, fontSize: 15 },
  codeBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
  },
  code: { fontFamily: MONO, fontSize: 20, letterSpacing: 2 },
  copy: { fontFamily: FONT.semibold, fontSize: 15 },
  buttons: { flexDirection: "row", gap: 8 },
  outline: { flex: 1, height: 38, borderRadius: 19, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  outlineText: { fontFamily: FONT.semibold, fontSize: 14 },
  round: { width: 38, height: 38, borderRadius: 19, borderWidth: 1, alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
