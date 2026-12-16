// The composer at a chat's foot (the canvas's Phone board, "A chat" and "Typing"; "Cards in a phone chat"):
// on the floating ground, 50 high, + and Dictate in grey circles, its placeholder faint (PLAN 182).
// + (the system's menu: Photos, Camera, Files), what you write, Dictate (the phone's speech recognition, PLAN 160h3,
// as the web app's: src/client/dictation.ts), and Send in your bot's colour, or Stop while the bot works and nothing
// is written. What you add shows above the text before you send, with the web app's
// rules: pictures at most 1568 px on the long side (as JPEG), four at most; text files, 200 KB at most. It
// rides on the keyboard (the chat screen holds it in a KeyboardStickyView).

import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { Image } from "expo-image";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { ExpoSpeechRecognitionModule, ExpoWebSpeechRecognition } from "expo-speech-recognition";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { errorText } from "../../../../src/client/api.ts";
import { ALLOW_THE_MICROPHONE, dictationStopped, listenInto, notAllowed, type Recognition } from "../../../../src/client/dictation.ts";
import { MAIN, sendMessage, setState, stopBot, toast, useStore } from "../../../../src/client/store.ts";
import { bubbleColors } from "../../../../src/client/transcript.ts";
import type { BotDTO } from "../../../../src/shared/api.ts";
import { isTextFile, MAX_FILE_BYTES, MAX_PICTURES, textBytes } from "../../../../src/shared/message-files.ts";
import { MoreMenu } from "../more-menu";
import { FONT, useColors } from "../theme.ts";

/** Something added to a message: a picture or a text file. */
export interface Attachment {
  id: string;
  name: string;
  image?: { mediaType: "image/jpeg"; data: string; uri: string };
  text?: string;
}

const MAX_IMAGE_SIDE = 1568;
let made = 0;
const localId = () => `a${Date.now()}-${made++}`;

/**
 * A picked, taken or shared photo, made at most 1568 px on its long side, as JPEG. Its size is measured when not
 * known (a picture shared from another app may not say).
 */
export async function pictureOf(asset: { uri: string; width?: number | null; height?: number | null }): Promise<Attachment> {
  let { width, height } = asset;
  if (!width || !height) ({ width, height } = await ImageManipulator.manipulate(asset.uri).renderAsync());
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height));
  const edit = ImageManipulator.manipulate(asset.uri);
  if (scale < 1) edit.resize({ width: Math.round(width * scale) });
  const saved = await (await edit.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.85, base64: true });
  return { id: localId(), name: "Picture", image: { mediaType: "image/jpeg", data: saved.base64 ?? "", uri: saved.uri } };
}

export function Composer({ bot }: { bot: BotDTO }) {
  const c = useColors();
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  // A message the server refused, taken back to change it ("Edit").
  const editing = useStore((s) => (s.editing?.botId === bot.id ? s.editing : null));
  useEffect(() => {
    if (!editing) return;
    setText(editing.text);
    setFiles([
      ...(editing.images ?? []).map((p) => ({
        id: localId(),
        name: "Picture",
        image: { mediaType: "image/jpeg" as const, data: p.data, uri: `data:${p.mediaType};base64,${p.data}` },
      })),
      ...(editing.files ?? []).map((f) => ({ id: localId(), name: f.name, text: f.text })),
    ]);
    setState({ editing: null });
    field.current?.focus();
  }, [editing]);
  const stopping = useStore((s) => bot.id in s.stopping);
  // Running in this chat (its main one).
  const working = bot.state === "running" && bot.activeThread === MAIN;
  const own = bubbleColors(bot.color);
  const hasContent = !!text.trim() || files.length > 0;
  // Dictating: the phone's recognizer, while it listens. It stops when the chat goes.
  const recognition = useRef<Recognition | null>(null);
  const [listening, setListening] = useState(false);
  useEffect(() => () => recognition.current?.stop(), []);

  async function dictate() {
    if (recognition.current) return recognition.current.stop();
    try {
      if (!(await ExpoSpeechRecognitionModule.requestPermissionsAsync()).granted) return toast(ALLOW_THE_MICROPHONE);
    } catch (err) {
      return toast(errorText(err));
    }
    const rec = new ExpoWebSpeechRecognition() as unknown as Recognition;
    recognition.current = rec;
    setListening(true);
    listenInto(rec, {
      lang: Intl.DateTimeFormat().resolvedOptions().locale || "en-US",
      continuous: true,
      before: text,
      show: setText,
      // Stopped by itself: why ("no-speech", a pause, is no failure).
      failed: (error, message) => {
        if (notAllowed(error)) toast(ALLOW_THE_MICROPHONE);
        else if (error !== "no-speech" && error !== "aborted") toast(dictationStopped(error, message));
      },
      ended: () => {
        recognition.current = null;
        setListening(false);
      },
    });
  }

  async function addPictures(camera: boolean) {
    try {
      if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return;
      const room = MAX_PICTURES - files.filter((f) => f.image).length;
      if (room <= 0) return toast("Four pictures at most in one message.");
      const picked = camera
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1 })
        : await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ["images"],
            allowsMultipleSelection: true,
            selectionLimit: room,
            quality: 1,
          });
      if (picked.canceled) return;
      const added = await Promise.all(picked.assets.slice(0, room).map(pictureOf));
      setFiles((now) => [...now, ...added]);
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function addFiles() {
    try {
      const picked = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
      if (picked.canceled) return;
      const added: Attachment[] = [];
      for (const doc of picked.assets) {
        if (!isTextFile(doc.name, doc.mimeType ?? "")) {
          toast(`${doc.name}: only pictures and text files can be added.`);
          continue;
        }
        if ((doc.size ?? 0) > MAX_FILE_BYTES) {
          toast(`${doc.name} is too big to add (200 KB at most).`);
          continue;
        }
        added.push({ id: localId(), name: doc.name, text: await new File(doc.uri).text() });
      }
      setFiles((now) => [...now, ...added]);
    } catch (err) {
      toast(errorText(err));
    }
  }

  const send = () => {
    if (!hasContent) return;
    recognition.current?.stop();
    const images = files.flatMap((f) => (f.image ? [{ mediaType: f.image.mediaType, data: f.image.data }] : []));
    const sent = files.flatMap((f) => (f.text !== undefined ? [{ name: f.name, text: f.text }] : []));
    sendMessage(bot.id, { text: text.trim(), images, files: sent });
    setText("");
    setFiles([]);
  };
  const stop = working && !hasContent;
  return (
    <View style={[styles.box, { backgroundColor: c.float, borderColor: c.line }]}>
      {files.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.added}>
          {files.map((f) => (
            <View key={f.id} style={styles.addedItem}>
              {f.image ? (
                <Image source={{ uri: f.image.uri }} style={styles.thumb} accessibilityLabel={f.name} />
              ) : (
                <View style={[styles.fileChip, { backgroundColor: c.main }]} accessibilityLabel={f.name}>
                  <Text style={[styles.fileName, { color: c.text }]} numberOfLines={1}>
                    {f.name}
                  </Text>
                  <Text style={[styles.fileSize, { color: c.muted }]}>{Math.max(1, Math.round(textBytes(f.text ?? "") / 1000))} KB</Text>
                </View>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${f.name}`}
                onPress={() => setFiles((now) => now.filter((x) => x.id !== f.id))}
                style={[styles.remove, { backgroundColor: c.text }]}
                hitSlop={8}
              >
                <SymbolView name={{ ios: "xmark", android: "close" }} tintColor={c.main} size={10} weight="bold" />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}
      <View style={styles.row}>
        <View style={styles.round}>
          <View pointerEvents="none" style={[styles.circle, styles.under, { backgroundColor: c.sunk }]} />
          <MoreMenu
            label="Add"
            icon={{ ios: "plus", android: "+" }}
            items={[
              { title: "Photos", onPress: () => void addPictures(false) },
              { title: "Camera", onPress: () => void addPictures(true) },
              { title: "Files", onPress: () => void addFiles() },
            ]}
          />
        </View>
        <TextInput
          ref={field}
          accessibilityLabel={`Message ${bot.name}`}
          placeholder={listening ? "Listening…" : `Message ${bot.name}`}
          placeholderTextColor={c.faint}
          selectionColor={c.focus}
          value={text}
          onChangeText={setText}
          multiline
          style={[styles.input, { color: c.text }]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={listening ? "Stop dictating" : "Dictate"}
          accessibilityState={{ selected: listening }}
          onPress={() => void dictate()}
          style={styles.round}
        >
          <View style={[styles.circle, { backgroundColor: listening ? c.text : c.sunk }]}>
            <SymbolView name={{ ios: "mic", android: "mic" }} tintColor={listening ? c.main : c.muted} size={17} />
          </View>
        </Pressable>
        {stop ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Stop ${bot.name}`}
            disabled={stopping}
            onPress={() => stopBot(bot.id)}
            style={[styles.round, styles.last, { opacity: stopping ? 0.5 : 1 }]}
          >
            <View style={[styles.circle, { backgroundColor: c.text }]}>
              <SymbolView name={{ ios: "stop.fill", android: "stop" }} tintColor={c.main} size={13} />
            </View>
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send"
            disabled={!hasContent}
            onPress={send}
            style={[styles.round, styles.last, { opacity: hasContent ? 1 : 0.4 }]}
          >
            <View style={[styles.circle, { backgroundColor: own.background }]}>
              <SymbolView name={{ ios: "arrow.up", android: "arrow_upward" }} tintColor={own.color} size={16} weight="semibold" />
            </View>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // 50 high with one line, as the board's: each button takes a touch of 44 and draws a circle of 36 in it, so
  // a circle sits 7 from the edge (2 around the buttons, the edge's own 1, and 4 inside its touch).
  box: { borderRadius: 25, borderWidth: 1, padding: 2, gap: 6, boxShadow: "0 2px 14px rgba(0, 0, 0, 0.07)" },
  row: { flexDirection: "row", alignItems: "flex-end", minHeight: 44 },
  input: {
    flex: 1,
    maxHeight: 140,
    paddingTop: 11,
    paddingBottom: 11,
    paddingLeft: 6,
    paddingRight: 2,
    fontFamily: FONT.regular,
    fontSize: 16,
  },
  round: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  circle: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  // Behind the system's own + (its menu button draws no ground).
  under: { position: "absolute", left: 4, top: 4 },
  // Send and Stop: their circle 6 from Dictate's, as the board has them.
  last: { marginLeft: -2 },
  added: { gap: 8, paddingHorizontal: 10, paddingTop: 10 },
  addedItem: { position: "relative" },
  thumb: { width: 60, height: 60, borderRadius: 12 },
  fileChip: { height: 60, maxWidth: 170, borderRadius: 12, paddingHorizontal: 12, justifyContent: "center" },
  fileName: { fontFamily: FONT.semibold, fontSize: 13.5 },
  fileSize: { fontFamily: FONT.regular, fontSize: 12 },
  remove: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
});
