// A picture (the canvas's "Pictures and files on a phone", A picture): over everything on black, with the web
// app's caption; × and Share float at the top; a message's other pictures are a swipe away, and "2 of 3" says
// where. Each picture comes as in the chat (fetched once, kept on the phone); one that cannot says so.

import { Image } from "expo-image";
import { router, Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type ChatPicture, retryPicture, sizeText, usePicture } from "../../../../src/client/chat-pictures.ts";
import { toast } from "../../../../src/client/store.ts";
import { FONT } from "../theme.ts";
import { share, shown } from "../viewing.ts";
import { Zoomable } from "../zoomable.tsx";

export default function PictureScreen() {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const what = shown().pictures;
  const [n, setN] = useState(what?.first ?? 0);
  const [zoomed, setZoomed] = useState(false);
  const fade = useSharedValue(1);
  const ground = useAnimatedStyle(() => ({ opacity: fade.value }));
  if (!what) return null;
  const list = what.pictures;
  const current = list[n];
  const close = () => router.back();

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ headerShown: false }} />
      <StatusBar style="light" />
      <Animated.View style={[StyleSheet.absoluteFill, styles.black, ground]} />
      <FlatList
        horizontal
        pagingEnabled
        data={list}
        keyExtractor={(p) => p.url}
        initialScrollIndex={what.first}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        showsHorizontalScrollIndicator={false}
        scrollEnabled={!zoomed && list.length > 1}
        onMomentumScrollEnd={(e) => setN(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item }) => (
          <OnePicture picture={item} width={width} height={height} fade={fade} onZoomed={setZoomed} onClose={close} />
        )}
      />
      <View style={[styles.top, { top: insets.top }]} pointerEvents="box-none">
        <Round icon={{ ios: "xmark", android: "close" }} label="Close" onPress={close} />
        <Text style={styles.caption} numberOfLines={2}>
          {what.caption}
        </Text>
        <Round
          icon={{ ios: "square.and.arrow.up", android: "share" }}
          label="Share"
          onPress={() => {
            const state = current ? currentSrc(current) : null;
            if (!current || !state) return;
            void share({ src: state, name: list.length > 1 ? `${what.file}-${n + 1}` : what.file, type: current.mediaType }).catch((err) =>
              toast(String(err?.message ?? err)),
            );
          }}
        />
      </View>
      {list.length > 1 ? <Text style={[styles.count, { bottom: insets.bottom + 18 }]}>{`${n + 1} of ${list.length}`}</Text> : null}
    </View>
  );
}

/** The phone's copy of a picture, once it is here. */
const srcs = new Map<string, string>();
const currentSrc = (p: ChatPicture) => srcs.get(p.url) ?? null;

function OnePicture({
  picture,
  width,
  height,
  fade,
  onZoomed,
  onClose,
}: {
  picture: ChatPicture;
  width: number;
  height: number;
  fade: ReturnType<typeof useSharedValue<number>>;
  onZoomed: (z: boolean) => void;
  onClose: () => void;
}) {
  const state = usePicture(picture, true, true);
  const src = state.status === "here" ? state.src : null;
  const [size, setSize] = useState(picture.width && picture.height ? { width: picture.width, height: picture.height } : null);
  useEffect(() => {
    if (!src) return;
    srcs.set(picture.url, src);
    if (size) return;
    let gone = false;
    Image.loadAsync(src)
      .then((img) => !gone && setSize({ width: img.width, height: img.height }))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [src, size, picture.url]);
  return (
    <View style={{ width, height, alignItems: "center", justifyContent: "center" }}>
      {src && size ? (
        <Zoomable
          uri={src}
          width={size.width}
          height={size.height}
          boxWidth={width}
          boxHeight={height}
          fade={fade}
          onZoomed={onZoomed}
          onClose={onClose}
        />
      ) : state.status === "failed" ? (
        <View style={styles.why}>
          <Text style={styles.whyText}>This picture can’t be shown.</Text>
          <Pressable accessibilityRole="button" onPress={() => retryPicture(picture, true)} hitSlop={8}>
            <Text style={styles.again}>Try again</Text>
          </Pressable>
        </View>
      ) : state.status === "loading" ? (
        <Text style={styles.whyText}>{sizeText(state.got, picture.bytes)}</Text>
      ) : null}
    </View>
  );
}

function Round({ icon, label, onPress }: { icon: { ios: string; android: string }; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.round, pressed && { opacity: 0.6 }]}
    >
      <SymbolView name={icon as never} size={18} tintColor="#ffffff" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  black: { backgroundColor: "#000000" },
  // × and Share right under the clock's area, as on the other screens; the caption begins 4 under their top.
  top: { position: "absolute", left: 16, right: 16, flexDirection: "row", alignItems: "flex-start", gap: 16 },
  round: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(40,40,40,0.85)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  caption: { flex: 1, marginTop: 4, color: "#ffffff", textAlign: "center", fontFamily: FONT.regular, fontSize: 14, lineHeight: 19 },
  count: {
    position: "absolute",
    left: 0,
    right: 0,
    textAlign: "center",
    color: "rgba(255,255,255,0.75)",
    fontFamily: FONT.regular,
    fontSize: 13.5,
  },
  why: { alignItems: "center", gap: 10 },
  whyText: { color: "rgba(255,255,255,0.75)", fontFamily: FONT.regular, fontSize: 15 },
  again: { color: "#ffffff", fontFamily: FONT.semibold, fontSize: 15 },
});
