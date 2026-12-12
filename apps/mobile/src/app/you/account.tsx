// Your account (the canvas's "You on a phone", Account): who you are on this server, and Change password, as the
// web app's account card: the current password, then the new one. The toast says when it is changed.

import { router, Stack } from "expo-router";
import { useState } from "react";
import { api, errorText } from "../../../../../src/client/api.ts";
import { toast, useStore } from "../../../../../src/client/store.ts";
import { Card, Hint, Initial, Label, Page, PageField, Row } from "../../rows.tsx";
import { MainButton, Wrong } from "../../ui.tsx";

export default function Account() {
  const user = useStore((s) => s.user);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!user) return null;

  async function change() {
    setBusy(true);
    setError("");
    try {
      await api.patch("/api/users/me", { currentPassword: current, password });
      router.back();
      toast("Password changed.", "info");
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Account" }} />
      <Page>
        <Card>
          <Row
            label={user.username}
            sub={user.isAdmin ? "Admin of this server" : "Member of this server"}
            lead={<Initial name={user.username} size={52} />}
            big
            last
          />
        </Card>
        <Label>Change password</Label>
        <PageField
          accessibilityLabel="Current password"
          placeholder="Current password"
          secureTextEntry
          textContentType="password"
          autoComplete="current-password"
          value={current}
          onChangeText={setCurrent}
        />
        <PageField
          accessibilityLabel="New password"
          placeholder="New password"
          secureTextEntry
          textContentType="newPassword"
          autoComplete="new-password"
          value={password}
          onChangeText={setPassword}
        />
        <Hint>At least 8 characters.</Hint>
        {error ? <Wrong>{error}</Wrong> : null}
        <MainButton label="Change password" busy={busy} disabled={!current || password.length < 8} onPress={() => void change()} />
      </Page>
    </>
  );
}
