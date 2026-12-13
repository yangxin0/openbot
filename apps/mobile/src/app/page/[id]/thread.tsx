// Another of a bot's conversations, to read along (the canvas's "A bot's page on a phone"): what was asked
// (another bot's request in grey, under its name) and what the bot did, as in its chat with you; the web
// app's note where the composer would be.

import { LegendList } from "@legendapp/list/react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { loadEarlier, useStore } from "../../../../../../src/client/store.ts";
import { BotPicture } from "../../../bot-picture.tsx";
import { FOLLOW_END, TranscriptRow, useTranscript } from "../../../chat/transcript-view.tsx";
import { FONT, useColors } from "../../../theme.ts";

export default function Thread() {
  const { id, thread } = useLocalSearchParams<{ id: string; thread: string }>();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const top = useHeaderHeight();
  const { bot, ctx, rows, hasMore } = useTranscript(id, thread);
  const title = useStore((s) => s.threads[id]?.find((t) => t.id === thread)?.title);
  if (!bot || !ctx) return null;
  return (
    <View style={[styles.page, { backgroundColor: c.main }]}>
      <Stack.Screen
        options={{
          title: "",
          headerTitle: () => (
            <View style={styles.title} accessibilityRole="header" accessibilityLabel={`${bot.name}: ${title ?? ""}`}>
              <View style={styles.name}>
                <BotPicture bot={bot} size={24} />
                <Text style={[styles.nameText, { color: c.text }]} numberOfLines={1}>
                  {bot.name}
                </Text>
              </View>
              {title ? (
                <Text style={[styles.sub, { color: c.muted }]} numberOfLines={1}>
                  {title}
                </Text>
              ) : null}
            </View>
          ),
        }}
      />
      <LegendList
        data={rows}
        keyExtractor={(r) => r.key}
        renderItem={({ item: r }) => <TranscriptRow row={r} bot={bot} ctx={ctx} />}
        recycleItems={false}
        estimatedItemSize={72}
        initialScrollAtEnd
        maintainScrollAtEnd={FOLLOW_END}
        onStartReached={() => {
          if (hasMore) loadEarlier(id, thread);
        }}
        onStartReachedThreshold={0.5}
        // Its own room under the top bar, not the system's inset: a list opened at its end rested at 0, and a
        // short conversation began under the bar, over the bot's name.
        contentInsetAdjustmentBehavior="never"
        scrollIndicatorInsets={{ top }}
        contentContainerStyle={[styles.list, { paddingTop: top + 15 }]}
        style={styles.page}
        ListFooterComponent={
          <Text style={[styles.note, { color: c.muted, paddingBottom: insets.bottom + 16 }]}>
            {title ?? "Requests from another bot"}. The bot answers them here, and you can read along.
          </Text>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  list: { paddingHorizontal: 16, gap: 14 },
  title: { alignItems: "center", maxWidth: 240 },
  name: { flexDirection: "row", alignItems: "center", gap: 6 },
  nameText: { fontFamily: FONT.semibold, fontSize: 15 },
  sub: { fontFamily: FONT.regular, fontSize: 12 },
  note: { fontFamily: FONT.regular, fontSize: 13.5, lineHeight: 20, textAlign: "center", paddingTop: 16 },
});
