// Choosing a bot's picture on the phone (the canvas's "A bot's page on a phone", Edit and A new bot), with the
// web app's choices: soft shapes or the antenna character, a shape and a colour; Choose a photo (once the bot
// exists) and Reset. Six to a row.

import { Pressable, StyleSheet, View } from "react-native";
import { ANTENNA_SHAPES, PICTURE_COLORS, type PictureStyle, SOFT_SHAPES, shapeFor } from "../../../src/shared/pictures.ts";
import { BotPicture } from "./bot-picture.tsx";
import { Row } from "./rows.tsx";
import { Segmented } from "./segmented";
import { useColors } from "./theme.ts";

export interface PictureChoice {
  pictureStyle: PictureStyle;
  shape: string;
  color: string;
}

const STYLES = [
  { value: "soft", title: "Soft shapes" },
  { value: "antenna", title: "Antenna" },
] as const;

export function PicturePicker({
  id,
  name,
  value,
  onChange,
  onPhoto,
  onRemovePhoto,
  onReset,
}: {
  /** The bot's id; absent while it is being made. */
  id?: string;
  name: string;
  value: PictureChoice;
  onChange: (p: Partial<PictureChoice>) => void;
  /** Choose a photo (a bot that exists). */
  onPhoto?: () => void;
  /** Its photo shows: it can be taken away. */
  onRemovePhoto?: () => void;
  onReset: () => void;
}) {
  const c = useColors();
  const drawn: "soft" | "antenna" = value.pictureStyle === "antenna" ? "antenna" : "soft";
  const shapes: readonly string[] = drawn === "antenna" ? ANTENNA_SHAPES : SOFT_SHAPES;
  const current = value.pictureStyle === "image" ? null : shapeFor(drawn, value.shape, id ?? name);
  return (
    <View>
      <View style={styles.body}>
        <Segmented
          label="Style"
          wide
          options={STYLES}
          value={drawn}
          onChange={(v) => onChange({ pictureStyle: v, ...(v === drawn ? {} : { shape: "" }) })}
        />
        <View style={styles.grid} accessibilityLabel="Shape">
          {shapes.map((s) => (
            <View key={s} style={styles.cell}>
              <Pressable
                accessibilityRole="radio"
                accessibilityLabel={s}
                accessibilityState={{ selected: s === current }}
                onPress={() => onChange({ pictureStyle: drawn, shape: s })}
                style={[styles.shape, s === current && { borderColor: c.text }]}
              >
                {/* This bot in each shape: its own look in all of them (one being made has no id yet, and looks ahead). */}
                <BotPicture
                  bot={{ id: id ?? "", name: s, color: value.color, pictureStyle: drawn, shape: s, pictureUrl: null }}
                  size={40}
                />
              </Pressable>
            </View>
          ))}
        </View>
        <View style={[styles.grid, styles.colours]} accessibilityLabel="Colour">
          {PICTURE_COLORS.map((p) => {
            const on = value.color.toLowerCase() === p.hex;
            return (
              <View key={p.hex} style={styles.cell}>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityLabel={p.name}
                  accessibilityState={{ selected: on }}
                  onPress={() => onChange({ color: p.hex, ...(value.pictureStyle === "image" ? { pictureStyle: drawn } : {}) })}
                  style={[styles.ring, on && { borderColor: c.text }]}
                >
                  <View style={[styles.swatch, { backgroundColor: p.hex }]} />
                </Pressable>
              </View>
            );
          })}
        </View>
      </View>
      {onPhoto ? <Row icon={{ ios: "photo", android: "image" }} label="Choose a photo" chevron onPress={onPhoto} /> : null}
      {onRemovePhoto ? (
        <Row icon={{ ios: "xmark.circle", android: "cancel" }} label="Remove this picture" danger onPress={onRemovePhoto} />
      ) : null}
      <Row icon={{ ios: "arrow.counterclockwise", android: "restart_alt" }} label="Reset" onPress={onReset} last />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 14, gap: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 8 },
  cell: { width: "16.66%", alignItems: "center" },
  colours: { rowGap: 4 },
  // The board's grid: shapes of 48 with 8 between their rows, colours 42 from row to row.
  shape: {
    width: 48,
    height: 48,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  ring: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 2,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  swatch: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
});
