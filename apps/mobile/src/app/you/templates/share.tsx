// Share a template (the canvas's "You on a phone", Share a template): its links, each with Copy and Revoke
// (asking first); Create a link makes one and copies it.

import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { toast, useStore } from "../../../../../../src/client/store.ts";
import { SHARE_NOTE } from "../../../../../../src/client/templates.ts";
import type { TemplateShareDTO } from "../../../../../../src/shared/api.ts";
import { Card, Hint, Line, Page, Words } from "../../../rows.tsx";
import { MONO, useColors } from "../../../theme.ts";
import { MainButton } from "../../../ui.tsx";

export default function ShareTemplate() {
  const { tid } = useLocalSearchParams<{ tid: string }>();
  const c = useColors();
  const name = useStore((s) => s.templates.find((x) => x.id === tid)?.name ?? "");
  const [shares, setShares] = useState<TemplateShareDTO[] | null>(null);
  const load = useCallback(
    () =>
      api
        .get<TemplateShareDTO[]>(`/api/templates/${tid}/shares`)
        .then(setShares)
        .catch((err) => toast(errorText(err))),
    [tid],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const copy = (url: string, words: string) => {
    void Clipboard.setStringAsync(url);
    toast(words, "info");
  };
  const create = async () => {
    try {
      const s = await api.post<TemplateShareDTO>(`/api/templates/${tid}/shares`);
      copy(s.url, "Link created and copied.");
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  };
  const revoke = (s: TemplateShareDTO) =>
    Alert.alert("Revoke this link?", "Anyone who has it will get “not found”.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Revoke",
        style: "destructive",
        onPress: () =>
          void api
            .del(`/api/templates/${tid}/shares/${s.id}`)
            .then(load)
            .catch((err) => toast(errorText(err))),
      },
    ]);
  return (
    <>
      <Stack.Screen options={{ title: `Share ${name}`, headerBackVisible: false }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Done" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Page>
        <Hint>{SHARE_NOTE}</Hint>
        {shares?.length ? (
          <Card>
            {shares.map((s, i) => (
              <View key={s.id}>
                <View style={styles.row}>
                  <Text style={[styles.url, { color: c.text }]} numberOfLines={2} accessibilityLabel={`Share link ${s.url}`}>
                    {s.url}
                  </Text>
                  <Words label="Copy" a11y="Copy the link" onPress={() => copy(s.url, "Link copied.")} />
                  <Words label="Revoke" a11y="Revoke the link" danger onPress={() => revoke(s)} />
                </View>
                <Line last={i === shares.length - 1} />
              </View>
            ))}
          </Card>
        ) : shares ? (
          <Hint>No links yet.</Hint>
        ) : null}
        <MainButton label="Create a link" onPress={() => void create()} />
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 50, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 7 },
  url: { flex: 1, fontFamily: MONO, fontSize: 12.5, lineHeight: 18 },
});
