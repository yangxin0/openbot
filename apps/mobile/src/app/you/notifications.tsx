// Notifications (the canvas's "You on a phone", Notifications): the web app's Notifications for this phone. The
// note, This device on or off (off removes it from the server), and what it is told, each kind on or off as the
// web app keeps them per device; Send a test. When it cannot be on, it says why: turned off in the phone's
// Settings (Open Settings), a server whose admin has not set up push for the phone app, or a copy built without.

import { Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, StyleSheet, Switch } from "react-native";
import { api, errorText } from "../../../../../src/client/api.ts";
import { NOTIFICATIONS_ABOUT, PUSH_KINDS } from "../../../../../src/client/notifications.ts";
import { toast, useStore } from "../../../../../src/client/store.ts";
import type { PushDeviceDTO } from "../../../../../src/shared/api.ts";
import { builtWithoutPush, permission, serverCanNotify, thisPhone, turnOn } from "../../notifications.ts";
import { Card, Hint, Page, Row } from "../../rows.tsx";
import { useColors } from "../../theme.ts";

export default function NotificationsScreen() {
  const c = useColors();
  const config = useStore((s) => s.config);
  const [here, setHere] = useState<PushDeviceDTO | null | undefined>(undefined);
  const [allowed, setAllowed] = useState<string | null>(null);
  const [unbuilt, setUnbuilt] = useState(builtWithoutPush);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    void thisPhone()
      .then(setHere)
      .catch((err) => toast(errorText(err)));
    void permission().then(setAllowed);
  }, []);
  // Back from the phone's Settings, it reads the system again.
  useFocusEffect(load);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => s === "active" && load());
    return () => sub.remove();
  }, [load]);

  const serverCan = serverCanNotify(config);
  const blocked = allowed === "denied";
  const on = !!here && !blocked;
  const turn = async (to: boolean) => {
    setBusy(true);
    try {
      if (!to && here) await api.del(`/api/push-subscriptions/${here.id}`);
      else if (to) {
        const done = await turnOn();
        if (done === "unbuilt") setUnbuilt(true);
      }
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
      load();
    }
  };
  const setKind = (key: string, to: boolean) => {
    if (!here) return;
    setHere({ ...here, prefs: { ...here.prefs, [key]: to } });
    void api
      .patch<PushDeviceDTO>(`/api/push-subscriptions/${here.id}`, { prefs: { [key]: to } })
      .then(setHere)
      .catch((err) => {
        toast(errorText(err));
        load();
      });
  };
  const test = () => {
    if (here) void api.post(`/api/push-subscriptions/${here.id}/test-notifications`).catch((err) => toast(errorText(err)));
  };

  const cannot = !serverCan || unbuilt;
  const toggle = (label: string, value: boolean, onChange: (to: boolean) => void, disabled = false) => (
    <Switch
      accessibilityLabel={label}
      value={value}
      disabled={disabled}
      onValueChange={onChange}
      trackColor={{ true: c.on, false: c.line }}
      style={styles.switch}
    />
  );
  return (
    <>
      <Stack.Screen options={{ title: "Notifications" }} />
      <Page>
        <Hint>{NOTIFICATIONS_ABOUT}</Hint>
        <Card>
          <Row
            label="This device"
            dim={cannot}
            last
            end={toggle("This device", on, (to) => void turn(to), cannot || busy || here === undefined)}
          />
        </Card>
        {!serverCan ? (
          <Hint>This server is not set up to notify the phone app; its admin sets that up in the server console.</Hint>
        ) : unbuilt ? (
          <Hint>This copy of OpenBot was built without notifications.</Hint>
        ) : blocked ? (
          <>
            <Hint>Notifications are off for OpenBot in the phone's Settings.</Hint>
            <Card>
              <Row label="Open Settings" chevron last onPress={() => void Linking.openSettings()} />
            </Card>
          </>
        ) : on && here ? (
          <>
            <Card>
              {PUSH_KINDS.map((k, i) => (
                <Row
                  key={k.key}
                  label={k.label}
                  last={i === PUSH_KINDS.length - 1}
                  end={toggle(k.label, here.prefs[k.key], (to) => setKind(k.key, to))}
                />
              ))}
            </Card>
            <Card>
              <Row label="Send a test" last onPress={test} />
            </Card>
          </>
        ) : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  // React Native puts an iPhone's switch at the top of its row (alignSelf: flex-start in its Switch.js).
  switch: { alignSelf: "center" },
});
