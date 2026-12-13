// The parts of a bot's page and its screens (PLAN 160e, the canvas's "A bot's page on a phone"): cards of
// rows, a label over a card, a note under it, a field, and a tick to choose things with.

import { SymbolView } from "expo-symbols";
import type { ComponentRef, ReactNode, Ref } from "react";
import { Pressable, StyleSheet, Text, TextInput, type TextInputProps, View } from "react-native";
import { KeyboardAwareScrollView, type KeyboardAwareScrollViewProps } from "react-native-keyboard-controller";
import { FONT, useColors } from "./theme.ts";

/** An SF Symbol on iOS, a Material Symbol on Android. */
export type SymbolName = { ios: string; android: string };

/**
 * A screen of cards that scrolls under the system's top bar. The field being typed in stays above the keyboard
 * (keyboard-controller's scroll view: the system's own keyboard insets kept a sheet's page moving).
 */
export function Page({
  children,
  top,
  ...props
}: KeyboardAwareScrollViewProps & {
  children: ReactNode;
  /** Where it begins, from the screen's top, when that is not under the top bar (a bot's picture between the buttons). */
  top?: number;
}) {
  const c = useColors();
  return (
    <KeyboardAwareScrollView
      style={{ flex: 1, backgroundColor: c.main }}
      contentInsetAdjustmentBehavior={top === undefined ? "automatic" : "never"}
      bottomOffset={24}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerStyle={top === undefined ? styles.page : [styles.page, { paddingTop: top }]}
      {...props}
    >
      {children}
    </KeyboardAwareScrollView>
  );
}

export function Card({ children }: { children: ReactNode }) {
  const c = useColors();
  return <View style={[styles.card, { backgroundColor: c.card, borderColor: c.cardEdge }]}>{children}</View>;
}

/** The words over a card. */
export function Label({ children }: { children: string }) {
  const c = useColors();
  return (
    <Text style={[styles.label, { color: c.muted }]} accessibilityRole="header">
      {children}
    </Text>
  );
}

/** A note under a card. */
export function Hint({ children, center }: { children: ReactNode; center?: boolean }) {
  const c = useColors();
  return <Text style={[styles.hint, { color: c.muted }, center && { textAlign: "center" }]}>{children}</Text>;
}

/** The line between two rows of a card, from the row's words to its end. */
export function Line({ last }: { last?: boolean }) {
  const c = useColors();
  return last ? null : <View style={[styles.line, { backgroundColor: c.line }]} />;
}

/**
 * A row of a card: an icon, what it is (with a second line, when given), a short value, then what is at its
 * end (a chevron when it opens something). VoiceOver reads it as one line.
 */
export function Row({
  icon,
  iconColor,
  lead,
  big,
  center,
  label,
  sub,
  subColor,
  value,
  end,
  chevron,
  last,
  onPress,
  danger,
  dim,
  quiet,
  height,
  a11y,
}: {
  icon?: SymbolName;
  /** The icon's colour, when not muted (a computer that is online). */
  iconColor?: string;
  /** In the icon's place: a picture (your initial). */
  lead?: ReactNode;
  /** A row about someone: taller, the name larger (your account). */
  big?: boolean;
  /** Words alone in the middle (Sign out). */
  center?: boolean;
  label: string;
  sub?: string;
  subColor?: string;
  value?: string;
  end?: ReactNode;
  chevron?: boolean;
  last?: boolean;
  onPress?: () => void;
  danger?: boolean;
  /** Words greyed: what cannot be changed here (notifications a server cannot send). */
  dim?: boolean;
  /** Its words are a note, small and muted, not a name (any other agent that speaks ACP). */
  quiet?: boolean;
  /** Taller than a row of words for what it leads with (a bot's picture: 56). */
  height?: number;
  /** What VoiceOver says, when not the words shown. */
  a11y?: string;
}) {
  const c = useColors();
  const label11y = a11y ?? [label, sub, value].filter(Boolean).join(", ");
  // With something at its end (a menu, a button), the row's words are one line for VoiceOver and the end another.
  const apart = !!end && !onPress;
  const inner = (
    <>
      <View style={styles.lead} accessible={apart} accessibilityLabel={apart ? label11y : undefined}>
        {lead}
        {icon ? <SymbolView name={icon as never} size={20} tintColor={iconColor ?? c.muted} style={styles.icon} /> : null}
        <View style={styles.words}>
          <Text
            style={[
              styles.rowText,
              { color: danger ? c.danger : dim || quiet ? c.muted : c.text },
              quiet && styles.sub,
              big && styles.bigText,
              center && styles.centerText,
            ]}
          >
            {label}
          </Text>
          {sub ? <Text style={[styles.sub, { color: subColor ?? c.muted }]}>{sub}</Text> : null}
        </View>
        {value ? (
          <Text style={[styles.value, { color: c.muted }]} numberOfLines={1}>
            {value}
          </Text>
        ) : null}
      </View>
      {end}
      {chevron ? <SymbolView name={{ ios: "chevron.right", android: "chevron_right" } as never} size={14} tintColor={c.muted} /> : null}
    </>
  );
  return (
    <View>
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label11y}
          onPress={onPress}
          style={({ pressed }) => [
            styles.row,
            sub && styles.tall,
            big && styles.big,
            height ? { minHeight: height } : null,
            pressed && { backgroundColor: c.line },
          ]}
        >
          {inner}
        </Pressable>
      ) : (
        <View
          accessible={!end}
          accessibilityLabel={end ? undefined : label11y}
          style={[styles.row, sub && styles.tall, big && styles.big, height ? { minHeight: height } : null]}
        >
          {inner}
        </View>
      )}
      <Line last={last} />
    </View>
  );
}

/** A row of words that may run over several lines (a fact the bot remembers). */
export function TextRow({ text, last, held }: { text: string; last?: boolean; held?: boolean }) {
  const c = useColors();
  return (
    <View style={held ? { backgroundColor: c.line } : undefined}>
      <Text style={[styles.textRow, { color: c.text }]}>{text}</Text>
      <Line last={last} />
    </View>
  );
}

/** A tick in a circle: one of several things chosen (what goes with a template). */
export function CheckRow({ text, on, onPress, last }: { text: string; on: boolean; onPress: () => void; last?: boolean }) {
  const c = useColors();
  return (
    <View>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={text}
        onPress={onPress}
        style={({ pressed }) => [styles.check, pressed && { backgroundColor: c.line }]}
      >
        <View style={[styles.box, { borderColor: on ? c.text : c.muted, backgroundColor: on ? c.text : "transparent" }]}>
          {on ? <SymbolView name={{ ios: "checkmark", android: "check" } as never} size={12} weight="bold" tintColor={c.main} /> : null}
        </View>
        <Text style={[styles.checkText, { color: c.text }]}>{text}</Text>
      </Pressable>
      <Line last={last} />
    </View>
  );
}

/** One of several that may each be chosen (the bots that may use a vault item): a tick before a chosen one. */
export function TickRow({ text, on, onPress, last }: { text: string; on: boolean; onPress: () => void; last?: boolean }) {
  const c = useColors();
  return (
    <View>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={text}
        onPress={onPress}
        style={({ pressed }) => [styles.row, pressed && { backgroundColor: c.line }]}
      >
        <View style={styles.tick}>
          {on ? <SymbolView name={{ ios: "checkmark", android: "check" } as never} size={15} tintColor={c.text} /> : null}
        </View>
        <Text style={[styles.rowText, { color: c.text }]}>{text}</Text>
      </Pressable>
      <Line last={last} />
    </View>
  );
}

/** A button that is words alone, at a row's end (Copy, Revoke). */
export function Words({ label, a11y, danger, onPress }: { label: string; a11y?: string; danger?: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={a11y ?? label} onPress={onPress} hitSlop={10}>
      {({ pressed }) => <Text style={[styles.wordsText, { color: danger ? c.danger : c.text, opacity: pressed ? 0.6 : 1 }]}>{label}</Text>}
    </Pressable>
  );
}

/** A field on its own (its name is the label over it). */
export function PageField({ style, ref, ...props }: TextInputProps & { ref?: Ref<ComponentRef<typeof TextInput>> }) {
  const c = useColors();
  return (
    <TextInput
      ref={ref}
      placeholderTextColor={c.muted}
      selectionColor={c.focus}
      style={[styles.field, { borderColor: c.line, backgroundColor: c.raised, color: c.text }, props.multiline && styles.fieldTall, style]}
      {...props}
    />
  );
}

/** A small button with an outline, at a row's end (Sign out, Install, Fix). */
export function Pill({
  label,
  a11y,
  icon,
  disabled,
  onPress,
}: {
  label: string;
  a11y?: string;
  /** Before the words (Watch's eye). */
  icon?: SymbolName;
  disabled?: boolean;
  onPress: () => void;
}) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.pill, { borderColor: c.line, opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}
    >
      {icon ? <SymbolView name={icon as never} size={15} tintColor={c.text} /> : null}
      <Text style={[styles.pillText, { color: c.text }]}>{label}</Text>
    </Pressable>
  );
}

/** Your initial in a circle (You, your account). */
export function Initial({ name, size }: { name: string; size: number }) {
  const c = useColors();
  return (
    <View style={[styles.initial, { width: size, height: size, borderRadius: size / 2, backgroundColor: c.bubble }]}>
      <Text style={[styles.initialText, { color: c.text, fontSize: Math.round(size * 0.38) }]}>{name.charAt(0).toUpperCase()}</Text>
    </View>
  );
}

export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 40, gap: 10 },
  card: { borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  label: { fontFamily: FONT.regular, fontSize: 14, paddingHorizontal: 4, paddingTop: 6 },
  hint: { fontFamily: FONT.regular, fontSize: 13, lineHeight: 19.5, paddingHorizontal: 4 },
  row: { minHeight: 50, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16 },
  lead: { flex: 1, flexDirection: "row", alignItems: "center", gap: 14 },
  tall: { minHeight: 62, paddingVertical: 8 },
  big: { minHeight: 84 },
  bigText: { fontFamily: FONT.semibold, fontSize: 17 },
  centerText: { textAlign: "center" },
  icon: { width: 22, height: 22 },
  words: { flex: 1, gap: 2 },
  rowText: { fontFamily: FONT.regular, fontSize: 16 },
  tick: { width: 18, height: 18, alignItems: "center", justifyContent: "center" },
  wordsText: { fontFamily: FONT.semibold, fontSize: 15 },
  sub: { fontFamily: FONT.regular, fontSize: 13.5 },
  value: { fontFamily: FONT.regular, fontSize: 15, maxWidth: 170 },
  line: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  textRow: { fontFamily: FONT.regular, fontSize: 15.5, lineHeight: 21.5, paddingHorizontal: 16, paddingVertical: 13 },
  check: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 13 },
  box: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  checkText: { flex: 1, fontFamily: FONT.regular, fontSize: 15.5, lineHeight: 21 },
  initial: { alignItems: "center", justifyContent: "center" },
  pill: { height: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, flexDirection: "row", alignItems: "center", gap: 6 },
  pillText: { fontFamily: FONT.semibold, fontSize: 14 },
  initialText: { fontFamily: FONT.semibold },
  field: { minHeight: 48, borderRadius: 14, borderWidth: 1, paddingHorizontal: 16, fontFamily: FONT.regular, fontSize: 16 },
  // Lines of 23 from 14 under its top, as the boards' fields of several lines have them.
  fieldTall: { minHeight: 96, paddingTop: 14, paddingBottom: 14, lineHeight: 23, textAlignVertical: "top" },
});
