// Send to a bot (PLAN 160h2, the canvas's "Sharing, dictation and shortcuts on a phone"): the web app's Share page on
// a sheet of the system's, for what another app shared (sharing.ts). The message (its title, text and link, each
// once; you can change it), its pictures under it (four at most, as the composer takes them), then your bots, the
// first ticked. Send gives it to that bot and opens its chat; Cancel drops it.

import { Image } from "expo-image";
import { router, Stack } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, TextInput } from "react-native";
import { errorText } from "../../../../src/client/api.ts";
import { NO_BOTS_TO_SHARE, SHARE_TITLE, SHARED_FROM, sharedMessage } from "../../../../src/client/share.ts";
import { sendMessage, toast, useStore } from "../../../../src/client/store.ts";
import { MAX_PICTURES } from "../../../../src/shared/message-files.ts";
import { BotPicture } from "../bot-picture.tsx";
import { type Attachment, pictureOf } from "../chat/composer.tsx";
import { ACTION } from "../chrome.ts";
import { Card, Hint, Label, Page, Row } from "../rows.tsx";
import { doneSharing, shared } from "../sharing.ts";
import { FONT, useColors } from "../theme.ts";

export default function Share() {
  const c = useColors();
  const bots = useStore((s) => s.bots);
  const what = shared();
  const [text, setText] = useState(() => sharedMessage([what?.meta?.title, what?.text, what?.webUrl]));
  const [pictures, setPictures] = useState<Attachment[]>([]);
  const [botId, setBotId] = useState("");
  const chosen = botId || bots[0]?.id || "";

  // Its pictures, made as the composer makes them.
  useEffect(() => {
    const files = (what?.files ?? []).filter((f) => f.mimeType.startsWith("image/")).slice(0, MAX_PICTURES);
    if (!files.length) return;
    Promise.all(files.map((f) => pictureOf({ uri: f.path, width: f.width, height: f.height })))
      .then(setPictures)
      .catch((err) => toast(errorText(err)));
  }, [what]);
  // Gone with the sheet, however it closes (Cancel, a swipe down).
  useEffect(() => doneSharing, []);

  const ready = !!chosen && (!!text.trim() || pictures.length > 0);
  const send = () => {
    if (!ready) return;
    const images = pictures.flatMap((p) => (p.image ? [{ mediaType: p.image.mediaType, data: p.image.data }] : []));
    sendMessage(chosen, { text: text.trim(), images });
    router.dismissTo("/");
    router.push({ pathname: "/bots/[id]", params: { id: chosen } });
  };

  return (
    <>
      <Stack.Screen options={{ title: SHARE_TITLE }} />
      <Stack.Toolbar placement="left">
        {/* Cancel in words here, as its board has it: what was shared is dropped. */}
        <Stack.Toolbar.Button accessibilityLabel="Cancel" onPress={() => router.back()}>
          Cancel
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button variant="done" style={ACTION} accessibilityLabel="Send" disabled={!ready} onPress={send}>
          Send
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Page>
        {bots.length === 0 ? (
          <Hint>{NO_BOTS_TO_SHARE}</Hint>
        ) : (
          <>
            <Hint>{SHARED_FROM}</Hint>
            <Card>
              <TextInput
                accessibilityLabel="Message"
                value={text}
                onChangeText={setText}
                multiline
                selectionColor={c.focus}
                style={[styles.message, { color: c.text }]}
              />
            </Card>
            {pictures.length ? (
              <ScrollView horizontal contentContainerStyle={styles.pictures} showsHorizontalScrollIndicator={false}>
                {pictures.map((p) => (
                  <Image key={p.id} source={{ uri: p.image?.uri }} style={styles.picture} accessibilityLabel="Picture" />
                ))}
              </ScrollView>
            ) : null}
            <Label>Bot</Label>
            <Card>
              {bots.map((b, i) => (
                <Row
                  key={b.id}
                  label={b.name}
                  lead={<BotPicture bot={b} size={32} />}
                  height={56}
                  end={
                    b.id === chosen ? (
                      <SymbolView name={{ ios: "checkmark", android: "check" } as never} size={17} weight="semibold" tintColor={c.text} />
                    ) : undefined
                  }
                  last={i === bots.length - 1}
                  a11y={b.id === chosen ? `${b.name}, chosen` : b.name}
                  onPress={() => setBotId(b.id)}
                />
              ))}
            </Card>
          </>
        )}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  message: {
    minHeight: 120,
    maxHeight: 220,
    paddingHorizontal: 16,
    paddingVertical: 12,
    fontFamily: FONT.regular,
    fontSize: 16,
    lineHeight: 23,
  },
  pictures: { gap: 8 },
  picture: { width: 72, height: 72, borderRadius: 8 },
});
