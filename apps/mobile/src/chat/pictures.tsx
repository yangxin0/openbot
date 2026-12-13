// Pictures and files in a phone chat (PLAN 160d2, the canvas's "Cards in a phone chat"): a message only says
// where they are; each is fetched when it comes into view and kept on the phone (src/client/chat-pictures.ts),
// shown as it comes; one that could not come says so, with Try again.

import { Image } from "expo-image";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type ChatPicture, retryPicture, sizeText, usePicture } from "../../../../src/client/chat-pictures.ts";
import type { LinkedFile } from "../../../../src/shared/message-files.ts";
import { FONT, useColors } from "../theme.ts";

/** At most this wide, keeping its shape. */
const WIDTH = 220;

/** A picture of a message; once here, a tap opens it full screen (`onOpen`, PLAN 160g). */
export function MessagePicture({ picture, onOpen }: { picture: ChatPicture; onOpen?: () => void }) {
  const c = useColors();
  const state = usePicture(picture, true);
  const ratio = picture.width && picture.height ? picture.height / picture.width : 0.68;
  const box = { width: WIDTH, height: Math.round(Math.min(WIDTH * ratio, WIDTH * 1.6)) };
  if (state.status === "here")
    return (
      <Pressable accessibilityRole="imagebutton" accessibilityLabel="Picture" disabled={!onOpen} onPress={onOpen}>
        <Image source={{ uri: state.src }} style={[styles.picture, box]} contentFit="cover" />
      </Pressable>
    );
  return (
    <View style={[styles.picture, box, styles.waiting, { backgroundColor: c.raised }]} accessibilityLabel="Picture">
      {state.status === "failed" ? (
        <Pressable accessibilityRole="button" onPress={() => retryPicture(picture)} hitSlop={8}>
          <Text style={[styles.note, { color: c.text }]}>Try again</Text>
        </Pressable>
      ) : state.status === "loading" && Date.now() - state.since > 800 ? (
        <Text style={[styles.note, { color: c.muted }]}>{sizeText(state.got, picture.bytes)}</Text>
      ) : null}
    </View>
  );
}

/** A file of a message: its kind, name and size; a tap opens its text (`onOpen`, PLAN 160g). */
export function FileCard({ file, onOpen }: { file: Pick<LinkedFile, "name" | "bytes">; onOpen?: () => void }) {
  const c = useColors();
  const kind = (file.name.split(".").pop() ?? "").slice(0, 4).toUpperCase() || "FILE";
  const size = file.bytes >= 1_000_000 ? `${(file.bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(file.bytes / 1000))} KB`;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={!onOpen}
      onPress={onOpen}
      style={({ pressed }) => [styles.file, { backgroundColor: c.card, borderColor: c.cardEdge, opacity: pressed ? 0.7 : 1 }]}
      accessibilityLabel={`${file.name}, ${size}`}
    >
      <View style={[styles.kind, { backgroundColor: c.main }]}>
        <Text style={[styles.kindText, { color: c.muted }]}>{kind}</Text>
      </View>
      <View style={styles.fileWords}>
        <Text style={[styles.fileName, { color: c.text }]} numberOfLines={1}>
          {file.name}
        </Text>
        <Text style={[styles.note, { color: c.muted }]}>{size}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  picture: { borderRadius: 16, overflow: "hidden" },
  waiting: { alignItems: "center", justifyContent: "center" },
  note: { fontFamily: FONT.regular, fontSize: 13 },
  // White with an edge in the light theme, as the boards' cards are.
  file: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 11,
    width: 240,
  },
  kind: { width: 36, height: 44, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  kindText: { fontFamily: FONT.semibold, fontSize: 11 },
  fileWords: { flex: 1, gap: 2 },
  fileName: { fontFamily: FONT.semibold, fontSize: 15 },
});
