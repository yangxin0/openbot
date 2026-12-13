// Parts the phone app's screens share, drawn as the canvas's Phone boards draw them.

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

/**
 * A name floating at the top of a screen, in a pill of its own so it reads over what passes beneath (a bot over
 * its chat, a server over its sign-in).
 */
export function NamePill({ children, style }: { children: string; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return (
    <View style={[styles.namePill, { backgroundColor: c.float, borderColor: c.line }, style]}>
      <Text style={[styles.namePillText, { color: c.text }]} numberOfLines={1}>
        {children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  namePill: { height: 30, maxWidth: 220, paddingHorizontal: 14, borderRadius: 15, borderWidth: 1, justifyContent: "center" },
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
