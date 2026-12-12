// Templates (the canvas's "You on a phone", Templates): yours, then the gallery's (shared by other people on
// this server); each with what it holds, opening on its own screen. Making and importing one stays in the web
// app; Save as template on a bot's page makes one.

import { router, Stack } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { errorText } from "../../../../../../src/client/api.ts";
import { refreshTemplates, toast, useStore } from "../../../../../../src/client/store.ts";
import { NO_TEMPLATES, TEMPLATES_ABOUT, templateCounts } from "../../../../../../src/client/templates.ts";
import type { TemplateDTO } from "../../../../../../src/shared/api.ts";
import { Card, Hint, Label, Line, Page } from "../../../rows.tsx";
import { FONT, useColors } from "../../../theme.ts";

export default function Templates() {
  const templates = useStore((s) => s.templates);
  useEffect(() => {
    refreshTemplates().catch((err) => toast(errorText(err)));
  }, []);
  const mine = templates.filter((t) => t.mine);
  const gallery = templates.filter((t) => !t.mine);
  return (
    <>
      <Stack.Screen options={{ title: "Templates" }} />
      <Page>
        <Hint>{TEMPLATES_ABOUT}</Hint>
        <Label>Yours</Label>
        {mine.length ? <TemplateCard list={mine} /> : <Hint>{NO_TEMPLATES}</Hint>}
        {gallery.length ? (
          <>
            <Label>Gallery</Label>
            <Hint>Shared by other people on this server.</Hint>
            <TemplateCard list={gallery} />
          </>
        ) : null}
      </Page>
    </>
  );
}

function TemplateCard({ list }: { list: TemplateDTO[] }) {
  const c = useColors();
  return (
    <Card>
      {list.map((t, i) => {
        const counts = templateCounts(t);
        const tag = t.mine ? (t.inGallery ? "In the gallery" : "") : `by ${t.author}`;
        return (
          <View key={t.id}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[t.name, tag, t.description, counts].filter(Boolean).join(", ")}
              onPress={() => router.push({ pathname: "/you/templates/[tid]" as never, params: { tid: t.id } })}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: c.line }]}
            >
              <SymbolView
                name={{ ios: "square.3.layers.3d", android: "layers" } as never}
                size={20}
                tintColor={c.muted}
                style={styles.icon}
              />
              <View style={styles.words}>
                <View style={styles.head}>
                  <Text style={[styles.name, { color: c.text }]}>{t.name}</Text>
                  {t.mine && t.inGallery ? (
                    <Text style={[styles.chip, { backgroundColor: c.line, color: c.muted }]}>In the gallery</Text>
                  ) : !t.mine ? (
                    <Text style={[styles.sub, { color: c.muted }]}>by {t.author}</Text>
                  ) : null}
                </View>
                {t.description ? <Text style={[styles.description, { color: c.text }]}>{t.description}</Text> : null}
                <Text style={[styles.sub, { color: c.muted }]}>{counts}</Text>
              </View>
              <SymbolView name={{ ios: "chevron.right", android: "chevron_right" } as never} size={14} tintColor={c.muted} />
            </Pressable>
            <Line last={i === list.length - 1} />
          </View>
        );
      })}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 14, paddingHorizontal: 16, paddingVertical: 12 },
  icon: { width: 22, height: 22, marginTop: 1 },
  words: { flex: 1, gap: 3 },
  head: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  name: { fontFamily: FONT.regular, fontSize: 16 },
  chip: { fontFamily: FONT.semibold, fontSize: 11.5, lineHeight: 20, paddingHorizontal: 7, borderRadius: 10, overflow: "hidden" },
  description: { fontFamily: FONT.regular, fontSize: 14 },
  sub: { fontFamily: FONT.regular, fontSize: 13.5 },
});
