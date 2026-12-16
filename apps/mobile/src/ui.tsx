// Parts the phone app's screens share, drawn as the canvas's Phone boards draw them.

import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import type { ComponentRef, ReactNode, Ref } from "react";
import { Pressable, type StyleProp, StyleSheet, Text, TextInput, type TextInputProps, View, type ViewStyle } from "react-native";
import { FONT, useColors } from "./theme.ts";

/** A field with its name above it; its border says when it is being typed in, or when it is wrong. */
export function Field({
  label,
  wrong,
  style,
  ref,
  ...props
}: TextInputProps & { label: string; wrong?: boolean; ref?: Ref<ComponentRef<typeof TextInput>> }) {
  const c = useColors();
  return (
    <View style={styles.fieldBox}>
      <Text style={[styles.label, { color: c.muted }]}>{label}</Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        placeholderTextColor={c.muted}
        selectionColor={c.focus}
        style={[styles.field, { borderColor: wrong ? c.danger : c.line, backgroundColor: c.raised, color: c.text }, style]}
        {...props}
      />
    </View>
  );
}

/** The screen's one main button: full width, the text's colour as its ground; `busy` says it is on its way, in words. */
export function MainButton({ label, busy, disabled, onPress }: { label: string; busy?: boolean; disabled?: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [styles.main, { backgroundColor: c.text, opacity: disabled ? 0.4 : pressed ? 0.8 : 1 }]}
    >
      <Text style={[styles.mainText, { color: c.main }]}>{label}</Text>
    </Pressable>
  );
}

/** A plain button: words only. */
export function PlainButton({ label, onPress }: { label: string; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.plain, { opacity: pressed ? 0.6 : 1 }]}>
      <Text style={[styles.plainText, { color: c.text }]}>{label}</Text>
    </Pressable>
  );
}

/** What is wrong, said under its field. */
export function Wrong({ children }: { children: ReactNode }) {
  const c = useColors();
  return (
    <Text accessibilityRole="alert" style={[styles.note, { color: c.danger, fontSize: 14 }]}>
      {children}
    </Text>
  );
}

/** A small note under a field. */
export function Note({ children }: { children: ReactNode }) {
  const c = useColors();
  return <Text style={[styles.note, { color: c.muted }]}>{children}</Text>;
}

/** Whether this phone has the system's glass (iOS 26 and later): its round buttons at a screen's top are made of it. */
export const GLASS = isLiquidGlassAvailable();

/**
 * A pill floating at the top of a screen between the system's buttons, of their own material (PLAN 185): the
 * system's glass where the phone has it, which answers a touch as the buttons do when `touched`, inside the thin
 * dark edge the bar draws around its own (strong at the sides, nearly none above and below); elsewhere (Android,
 * iOS before 26) a flat pill with a hairline. It reads over what passes beneath. `style` places it, `inside` lays
 * out what it holds.
 */
export function Pill({
  children,
  height,
  touched,
  style,
  inside,
}: {
  children: ReactNode;
  height: number;
  touched?: boolean;
  style?: StyleProp<ViewStyle>;
  inside?: StyleProp<ViewStyle>;
}) {
  const c = useColors();
  if (!GLASS)
    return (
      <View style={[{ height, borderRadius: height / 2, borderWidth: 1, backgroundColor: c.float, borderColor: c.line }, inside, style]}>
        {children}
      </View>
    );
  const px = StyleSheet.hairlineWidth;
  return (
    <View style={[{ height, borderRadius: height / 2, borderWidth: px }, sides(c.glassEdge, c.glassEdgeTop), style]}>
      <GlassView
        glassEffectStyle="regular"
        isInteractive={touched}
        style={[{ flex: 1, borderRadius: height / 2 - px, borderWidth: px }, sides(c.glassEdgeInner, c.glassEdgeInnerTop), inside]}
      >
        {children}
      </GlassView>
    </View>
  );
}

/** An edge that is one colour at the sides and another at the top and the foot. */
const sides = (side: string, top: string): ViewStyle => ({
  borderLeftColor: side,
  borderRightColor: side,
  borderTopColor: top,
  borderBottomColor: top,
});

/** A name in such a pill (a server over its sign-in). */
export function NamePill({ children, style }: { children: string; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return (
    <Pill height={30} style={[styles.namePill, style]} inside={styles.namePillInside}>
      <Text style={[styles.namePillText, { color: c.text }]} numberOfLines={1}>
        {children}
      </Text>
    </Pill>
  );
}

const styles = StyleSheet.create({
  namePill: { maxWidth: 220 },
  namePillInside: { paddingHorizontal: 14, justifyContent: "center" },
  namePillText: { fontFamily: FONT.semibold, fontSize: 15 },
  fieldBox: { gap: 10 },
  label: { fontFamily: FONT.regular, fontSize: 14, paddingHorizontal: 4 },
  field: { height: 52, borderRadius: 14, borderWidth: 1, paddingHorizontal: 16, fontFamily: FONT.regular, fontSize: 16 },
  main: { height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", marginTop: 8 },
  mainText: { fontFamily: FONT.semibold, fontSize: 16 },
  plain: { height: 44, alignItems: "center", justifyContent: "center" },
  plainText: { fontFamily: FONT.semibold, fontSize: 15 },
  note: { fontFamily: FONT.regular, fontSize: 13, lineHeight: 19.5, paddingHorizontal: 4 },
});
