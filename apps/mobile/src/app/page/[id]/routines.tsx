// A bot's routines (the canvas's "A bot's page on a phone", Routines): each with its switch, as in the web app;
// hold one for the system's menu (Run now, Copy its URL, Delete, which asks first). Create a routine opens its
// sheet over the page.

import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { Alert, StyleSheet, Switch, Text, View } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { loadRoutines, toast, useStore } from "../../../../../../src/client/store.ts";
import { routineWhen } from "../../../../../../src/client/transcript.ts";
import type { RoutineDTO } from "../../../../../../src/shared/api.ts";
import type { HoldItem } from "../../../hold-items.ts";
import { HoldMenu } from "../../../hold-menu";
import { Card, Hint, Page, Row } from "../../../rows.tsx";
import { FONT, useColors } from "../../../theme.ts";

const act = (p: Promise<unknown>) => void p.catch((err) => toast(errorText(err)));

export default function Routines() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const routines = useStore((s) => s.routines[id]);
  useEffect(() => {
    loadRoutines(id).catch((err) => toast(errorText(err)));
  }, [id]);
  return (
    <>
      <Stack.Screen options={{ title: "Routines" }} />
      <Page>
        <Card>
          {(routines ?? []).map((r) => (
            <RoutineRow key={r.id} routine={r} />
          ))}
          <Row
            icon={{ ios: "plus", android: "add" }}
            label="Create a routine"
            chevron
            last
            onPress={() => router.push({ pathname: "/page/[id]/new-routine" as never, params: { id } })}
          />
        </Card>
        {routines?.length ? <Hint>Hold a routine for Run now, Copy its URL and Delete.</Hint> : null}
      </Page>
    </>
  );
}

function RoutineRow({ routine: r }: { routine: RoutineDTO }) {
  const c = useColors();
  // The switch stays where it was put while the server saves it (the system's switch shows what it is given):
  // until the routine changes, from here or anywhere else.
  const [turned, setTurned] = useState<{ on: boolean; from: boolean } | null>(null);
  const shown = turned && turned.from === r.enabled ? turned.on : r.enabled;
  const turn = (on: boolean) => {
    setTurned({ on, from: r.enabled });
    void api.patch(`/api/routines/${r.id}`, { enabled: on }).catch((err) => {
      setTurned(null);
      toast(errorText(err));
    });
  };
  const items: HoldItem[] = [
    { title: "Run now", icon: "play", onPress: () => act(api.post(`/api/routines/${r.id}/runs`)) },
    ...(r.webhookUrl
      ? [
          {
            title: "Copy its URL",
            icon: "link",
            onPress: () => {
              void Clipboard.setStringAsync(r.webhookUrl ?? "");
              toast("URL copied.", "info");
            },
          },
        ]
      : []),
    {
      title: "Delete",
      icon: "trash",
      destructive: true,
      onPress: () =>
        Alert.alert(`Delete the routine “${r.name}”?`, undefined, [
          { text: "Cancel", style: "cancel" },
          { text: "Delete", style: "destructive", onPress: () => act(api.del(`/api/routines/${r.id}`)) },
        ]),
    },
  ];
  const when = routineWhen(r);
  return (
    <View>
      <View style={styles.row}>
        <View style={[styles.held, !r.enabled && styles.paused]}>
          <HoldMenu label={`${r.name}, ${when}`} a11yRole="text" items={items}>
            <View style={styles.words}>
              <SymbolView name={{ ios: "clock", android: "schedule" } as never} size={20} tintColor={c.muted} style={styles.icon} />
              <View style={styles.text}>
                <Text style={[styles.name, { color: c.text }]}>{r.name}</Text>
                <Text style={[styles.when, { color: c.muted }]}>{when}</Text>
              </View>
            </View>
          </HoldMenu>
        </View>
        <Switch
          accessibilityLabel={`${r.name} on`}
          value={shown}
          onValueChange={turn}
          trackColor={{ true: c.on, false: c.line }}
          style={styles.switch}
        />
      </View>
      <View style={[styles.line, { backgroundColor: c.line }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 62, flexDirection: "row", alignItems: "center", gap: 14, paddingRight: 16 },
  held: { flex: 1, alignSelf: "stretch" },
  paused: { opacity: 0.6 },
  words: { flex: 1, minHeight: 62, flexDirection: "row", alignItems: "center", gap: 14, paddingLeft: 16, paddingVertical: 8 },
  icon: { width: 22, height: 22 },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: FONT.regular, fontSize: 16 },
  when: { fontFamily: FONT.regular, fontSize: 13.5 },
  line: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  // React Native puts an iPhone's switch at the top of its row (alignSelf: flex-start in its Switch.js).
  switch: { alignSelf: "center" },
});
