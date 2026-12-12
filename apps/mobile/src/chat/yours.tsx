// Your messages the bot has not read, at the end of a chat (the canvas's "A message on its way" board), as
// the web app shows them (src/client/yours.ts): one on its way is lighter, says "Sending…" after three
// seconds, and only a "no" from the server asks anything of you.

import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { api, errorText } from "../../../../src/client/api.ts";
import { editSend, removeSend, retrySend, toast } from "../../../../src/client/store.ts";
import { fileDay } from "../../../../src/client/transcript.ts";
import { SENDING_AFTER, waitingWith, type YourRow } from "../../../../src/client/yours.ts";
import type { BotDTO } from "../../../../src/shared/api.ts";
import { textBytes } from "../../../../src/shared/message-files.ts";
import { FONT, useColors } from "../theme.ts";
import { showFile, showPictures } from "../viewing.ts";
import { YourText } from "./items.tsx";
import { FileCard, MessagePicture } from "./pictures.tsx";

function Under({ text, wrong, actions }: { text: string; wrong?: boolean; actions?: [string, () => void][] }) {
  const c = useColors();
  return (
    <View style={styles.under} accessibilityRole={wrong ? "alert" : undefined}>
      <Text style={[styles.underText, { color: wrong ? c.danger : c.muted }]}>{text}</Text>
      {actions?.map(([label, act]) => (
        <Pressable key={label} accessibilityRole="button" onPress={act} hitSlop={8}>
          <Text style={[styles.underAction, { color: c.text }]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** A picture you are sending, from its bytes: it is already here. */
const notSent = (image: { mediaType: string; data: string }) => ({
  url: `data:${image.mediaType};base64,${image.data}`,
  mediaType: image.mediaType,
  bytes: Math.round(image.data.length * 0.75),
});

export function Yours({ bot, row: { item, mine, held } }: { bot: BotDTO; row: YourRow }) {
  const [, tick] = useState(0);
  const onTheWay = !!mine && !mine.sent && mine.refused === undefined;
  // "Sending…" comes once it has been on its way for three seconds.
  useEffect(() => {
    if (!onTheWay || !mine) return;
    const left = SENDING_AFTER - (Date.now() - mine.at);
    if (left <= 0) return;
    const t = setTimeout(() => tick((n) => n + 1), left + 50);
    return () => clearTimeout(t);
  }, [onTheWay, mine]);
  const unqueue = () => item && void api.del(`/api/bots/${bot.id}/inbox/${item.id}`).catch((err) => toast(errorText(err)));
  return (
    <View style={styles.yours}>
      {mine?.images?.map((image, n, images) => (
        <MessagePicture
          key={String(n)}
          picture={notSent(image)}
          onOpen={() =>
            showPictures({ pictures: images.map(notSent), first: n, caption: "Not sent yet", file: `picture-${fileDay(Date.now())}` })
          }
        />
      ))}
      {mine?.files?.map((file) => (
        <FileCard
          key={file.name}
          file={{ name: file.name, bytes: textBytes(file.text) }}
          onOpen={() => showFile({ file: { text: file.text }, name: file.name, caption: "Not sent yet" })}
        />
      ))}
      {mine ? (
        mine.text ? (
          <YourText text={mine.text} color={bot.color} lighter={!item && !mine.sent} />
        ) : null
      ) : item ? (
        <YourText text={item.text || waitingWith(item)} color={bot.color} />
      ) : null}
      {item ? (
        <Under text={`${bot.name} reads it next`} actions={[["Remove", unqueue]]} />
      ) : mine?.refused !== undefined ? (
        <Under
          wrong
          text={`Not sent: ${mine.refused}`}
          actions={[
            ["Try again", () => retrySend(mine.id)],
            ["Edit", () => editSend(mine.id)],
            ["Remove", () => removeSend(mine.id)],
          ]}
        />
      ) : held ? (
        <Under text="Waits for the message above" />
      ) : mine && onTheWay && Date.now() - mine.at >= SENDING_AFTER ? (
        <Under text="Sending…" />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  yours: { gap: 4, alignItems: "flex-end" },
  under: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 12, paddingRight: 4 },
  underText: { fontFamily: FONT.regular, fontSize: 13 },
  underAction: { fontFamily: FONT.semibold, fontSize: 13 },
});
