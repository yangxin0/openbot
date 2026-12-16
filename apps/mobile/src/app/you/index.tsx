// You (the canvas's "You on a phone"): your account, then Settings' sections and the app's own (the theme, bots' eyes,
// this server, the lock, another server), and Sign out at the end, as the web app's You on a phone lists them.
// Notifications (160h) says whether this phone gets them.

import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { StyleSheet, Switch } from "react-native";
import { api } from "../../../../../src/client/api.ts";
import { BOT_EYES } from "../../../../../src/client/picture-look.ts";
import { leaveServer, signOut, useStore } from "../../../../../src/client/store.ts";
import type { SessionDTO, VaultItemDTO } from "../../../../../src/shared/api.ts";
import { savedTheme, THEMES } from "../../appearance.ts";
import { lockOn, setLock, UNLOCK_WITH } from "../../lock.ts";
import { permission, thisPhone } from "../../notifications.ts";
import { Card, Initial, Label, Page, Row } from "../../rows.tsx";
import { leaveCurrent } from "../../servers.ts";
import { useColors } from "../../theme.ts";

export default function You() {
  const c = useColors();
  const user = useStore((s) => s.user);
  const computers = useStore((s) => s.computers);
  const botEyes = useStore((s) => s.botEyes);
  const [theme, setTheme] = useState(savedTheme);
  const [devices, setDevices] = useState<number | null>(null);
  const [vault, setVault] = useState<number | null>(null);
  const [notified, setNotified] = useState<boolean | null>(null);
  const [lock, setLockShown] = useState(lockOn);
  // Back from one of its screens: the theme, the vault and the devices as they are now.
  useFocusEffect(
    useCallback(() => {
      setTheme(savedTheme());
      api
        .get<SessionDTO[]>("/api/sessions")
        .then((list) => setDevices(list.length))
        .catch(() => {});
      api
        .get<VaultItemDTO[]>("/api/vault")
        .then((list) => setVault(list.length))
        .catch(() => {});
      Promise.all([thisPhone(), permission()])
        .then(([here, allowed]) => setNotified(!!here && allowed !== "denied"))
        .catch(() => {});
    }, []),
  );
  if (!user) return null;
  const open = (part: string) => router.push(`/you/${part}` as never);
  return (
    <>
      <Stack.Screen options={{ title: "" }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Close" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Page>
        <Card>
          <Row
            label={user.username}
            sub={user.isAdmin ? "Admin · change password" : "Change password"}
            lead={<Initial name={user.username} size={52} />}
            big
            chevron
            last
            onPress={() => open("account")}
          />
        </Card>
        <Card>
          <Row
            icon={{ ios: "desktopcomputer", android: "computer" }}
            label="Computers"
            value={computers.length ? String(computers.length) : ""}
            chevron
            onPress={() => open("computers")}
          />
          <Row
            icon={{ ios: "key", android: "key" }}
            label="Vault"
            value={vault === null ? "" : String(vault)}
            chevron
            onPress={() => open("vault")}
          />
          <Row
            icon={{ ios: "bell", android: "notifications" }}
            label="Notifications"
            value={notified === null ? "" : notified ? "On" : "Off"}
            chevron
            onPress={() => open("notifications")}
          />
          <Row
            icon={{ ios: "laptopcomputer.and.iphone", android: "devices" }}
            label="Devices"
            value={devices === null ? "" : String(devices)}
            chevron
            last
            onPress={() => open("devices")}
          />
        </Card>
        <Label>App</Label>
        <Card>
          <Row
            icon={{ ios: "sparkles", android: "palette" }}
            label="Theme"
            value={THEMES.find((t) => t.value === theme)?.title}
            chevron
            onPress={() => open("theme")}
          />
          <Row
            icon={{ ios: "eye", android: "visibility" }}
            label="Bots' eyes"
            value={BOT_EYES.find((e) => e.value === botEyes)?.title}
            chevron
            onPress={() => open("eyes")}
          />
          <Row icon={{ ios: "square.3.layers.3d", android: "layers" }} label="Templates" chevron onPress={() => open("templates")} />
          <Row icon={{ ios: "server.rack", android: "dns" }} label="This server" chevron onPress={() => open("server")} />
          <Row
            icon={{ ios: "lock", android: "lock" }}
            label={`Lock with ${UNLOCK_WITH}`}
            end={
              <Switch
                accessibilityLabel={`Lock with ${UNLOCK_WITH}`}
                value={lock}
                onValueChange={(on) => {
                  setLock(on);
                  setLockShown(on);
                }}
                trackColor={{ true: c.on, false: c.line }}
                style={styles.switch}
              />
            }
          />
          <Row
            icon={{ ios: "arrow.triangle.2.circlepath", android: "sync" }}
            label="Choose another server"
            chevron
            last
            onPress={() => {
              leaveServer();
              leaveCurrent();
            }}
          />
        </Card>
        <Card>
          <Row label="Sign out" danger center last onPress={() => void signOut()} />
        </Card>
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  // React Native puts an iPhone's switch at the top of its row (alignSelf: flex-start in its Switch.js).
  switch: { alignSelf: "center" },
});
