// Devices (the canvas's "You on a phone", Devices): where you are signed in, as the web app lists them; this
// device first, the others with when they were last used and Sign out. Sign out everywhere else asks first.

import { Stack } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, StyleSheet, Text } from "react-native";
import { api, errorText } from "../../../../../src/client/api.ts";
import { toast } from "../../../../../src/client/store.ts";
import { timeAgo } from "../../../../../src/client/transcript.ts";
import type { SessionDTO } from "../../../../../src/shared/api.ts";
import { Card, Hint, Page, Row } from "../../rows.tsx";
import { FONT, useColors } from "../../theme.ts";

export default function Devices() {
  const c = useColors();
  const [sessions, setSessions] = useState<SessionDTO[] | null>(null);
  const load = useCallback(
    () =>
      api
        .get<SessionDTO[]>("/api/sessions")
        .then(setSessions)
        .catch((err) => toast(errorText(err))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const act = (p: Promise<unknown>) => void p.then(load).catch((err) => toast(errorText(err)));
  // This device first.
  const list = [...(sessions ?? [])].sort((a, b) => Number(b.thisDevice) - Number(a.thisDevice));
  const others = list.filter((s) => !s.thisDevice);
  return (
    <>
      <Stack.Screen options={{ title: "Devices" }} />
      <Page>
        <Hint>Where you are signed in. Signing a device out also stops its notifications.</Hint>
        {list.length ? (
          <Card>
            {list.map((s, i) => (
              <Row
                key={s.id}
                label={s.label}
                sub={s.thisDevice ? "This device" : `Last used ${timeAgo(s.lastSeenAt ?? s.createdAt)}`}
                last={i === list.length - 1}
                end={
                  s.thisDevice ? undefined : (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Sign out ${s.label}`}
                      onPress={() => act(api.del(`/api/sessions/${s.id}`))}
                      style={({ pressed }) => [styles.pill, { borderColor: c.line, opacity: pressed ? 0.6 : 1 }]}
                    >
                      <Text style={[styles.pillText, { color: c.text }]}>Sign out</Text>
                    </Pressable>
                  )
                }
              />
            ))}
          </Card>
        ) : null}
        {others.length ? (
          <Card>
            <Row
              label="Sign out everywhere else"
              danger
              center
              last
              onPress={() =>
                Alert.alert("Sign out every other device?", undefined, [
                  { text: "Cancel", style: "cancel" },
                  { text: "Sign out", style: "destructive", onPress: () => act(api.del("/api/sessions")) },
                ])
              }
            />
          </Card>
        ) : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  pill: { height: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, justifyContent: "center" },
  pillText: { fontFamily: FONT.semibold, fontSize: 14 },
});
