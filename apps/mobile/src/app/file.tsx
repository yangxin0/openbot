// A file (the canvas's "Pictures and files on a phone", A file): its text on a sheet, as the web app shows it;
// its name and where it came from at the top, × to close, Share to save it to Files or send it elsewhere. A
// file still on its way says how much has come.

import { File } from "expo-file-system";
import { router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { sizeText, usePicture } from "../../../../src/client/chat-pictures.ts";
import { toast } from "../../../../src/client/store.ts";
import { FONT, MONO, useColors } from "../theme.ts";
import { share, shown } from "../viewing.ts";

const NOT_A_PICTURE = { url: "", mediaType: "text/plain", bytes: 0 };

export default function FileScreen() {
  const c = useColors();
  const what = shown().file;
  const kept = what && !("text" in what.file) ? what.file : null;
  const state = usePicture(kept ?? NOT_A_PICTURE, !!kept, true);
  const [text, setText] = useState<string | null>(what && "text" in what.file ? what.file.text : null);
  const src = state.status === "here" ? state.src : null;
  useEffect(() => {
    if (!src || !kept) return;
    let gone = false;
    new File(src)
      .text()
      .then((t) => !gone && setText(t))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [src, kept]);
  if (!what) return null;

  return (
    <>
      <Stack.Screen
        options={{
          headerTitle: () => (
            <View style={styles.title}>
              <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>
                {what.name}
              </Text>
              <Text style={[styles.caption, { color: c.muted }]} numberOfLines={1}>
                {what.caption}
              </Text>
            </View>
          ),
        }}
      />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Close" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon="square.and.arrow.up"
          accessibilityLabel="Share"
          disabled={text === null}
          onPress={() =>
            void share({ text: text ?? "", name: what.name, type: kept?.mediaType ?? "text/plain" }).catch((err) =>
              toast(String(err?.message ?? err)),
            )
          }
        />
      </Stack.Toolbar>
      <ScrollView style={{ backgroundColor: c.main }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page}>
        {text !== null ? (
          <Text style={[styles.text, { color: c.text }]} selectable>
            {text}
          </Text>
        ) : (
          <Text style={[styles.waiting, { color: c.muted }]}>
            {state.status === "failed"
              ? "This file can’t be shown."
              : state.status === "loading"
                ? sizeText(state.got, kept?.bytes ?? 0)
                : ""}
          </Text>
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  title: { alignItems: "center", maxWidth: 240 },
  name: { fontFamily: FONT.semibold, fontSize: 16 },
  caption: { fontFamily: FONT.regular, fontSize: 12.5 },
  page: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 40 },
  text: { fontFamily: MONO, fontSize: 12.5, lineHeight: 20 },
  waiting: { fontFamily: FONT.regular, fontSize: 15, textAlign: "center", paddingTop: 40 },
});
