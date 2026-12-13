// A vault item (the canvas's "You on a phone", A vault item): its placeholder with Copy, then the web app's
// editor (its login, a new value, the bots that may use it, each use); Save at the top. Back with a change
// asks first. Below: Use log and Delete, which asks first.

import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, Text } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { toast } from "../../../../../../src/client/store.ts";
import { vaultFields } from "../../../../../../src/client/vault.ts";
import type { VaultItemDTO } from "../../../../../../src/shared/api.ts";
import { ACTION } from "../../../chrome.ts";
import { Card, Page, Row } from "../../../rows.tsx";
import { FONT, useColors } from "../../../theme.ts";
import { Wrong } from "../../../ui.tsx";
import { clearSecrets, type Field, VaultForm, type VaultValue } from "../../../vault-form.tsx";

const fieldsOf = (item: VaultItemDTO): VaultValue => ({
  name: item.name,
  url: item.url ?? "",
  username: item.username ?? "",
  secret: "",
  policy: item.policy,
  botIds: item.botIds,
});

export default function VaultItem() {
  const { vid } = useLocalSearchParams<{ vid: string }>();
  const c = useColors();
  const [item, setItem] = useState<VaultItemDTO | null>(null);
  const [value, setValue] = useState<VaultValue | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const secret = useRef<Field>(null);
  useEffect(() => {
    api
      .get<VaultItemDTO>(`/api/vault/${vid}`)
      .then((i) => {
        setItem(i);
        setValue(fieldsOf(i));
      })
      .catch((err) => toast(errorText(err)));
  }, [vid]);
  const changed = !!item && !!value && JSON.stringify(value) !== JSON.stringify(fieldsOf(item));
  usePreventRemove(changed && !busy, ({ repeat }) =>
    Alert.alert("Discard your changes?", undefined, [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: repeat },
    ]),
  );
  if (!item || !value) return <Stack.Screen options={{ title: "" }} />;

  async function save() {
    if (!item || !value) return;
    setBusy(true);
    setError("");
    try {
      await api.patch(`/api/vault/${item.id}`, vaultFields(item.kind, value));
      clearSecrets(secret.current);
      router.back();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }
  const remove = () =>
    Alert.alert(`Delete ${item.name} from the vault?`, `Bots that use ${item.placeholder} will fail until you add it again.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          void api
            .del(`/api/vault/${item.id}`)
            .then(() => {
              setBusy(true);
              router.back();
            })
            .catch((err) => toast(errorText(err))),
      },
    ]);

  return (
    <>
      <Stack.Screen options={{ title: item.name }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          variant="done"
          style={ACTION}
          accessibilityLabel="Save"
          disabled={!changed || !value.name.trim() || busy}
          onPress={save}
        >
          Save
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Page>
        <Card>
          <Row
            label={item.placeholder}
            a11y={`Placeholder ${item.placeholder}`}
            end={
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Copy the placeholder"
                hitSlop={8}
                onPress={() => {
                  void Clipboard.setStringAsync(item.placeholder);
                  toast("Placeholder copied.", "info");
                }}
              >
                <Text style={[styles.copy, { color: c.text }]}>Copy</Text>
              </Pressable>
            }
            last
          />
        </Card>
        <VaultForm
          kind={item.kind}
          value={value}
          onChange={(p) => setValue((now) => (now ? { ...now, ...p } : now))}
          editing
          secretRef={secret}
        />
        {error ? <Wrong>{error}</Wrong> : null}
        <Card>
          <Row
            label="Use log"
            chevron
            onPress={() => router.push({ pathname: "/you/vault/uses" as never, params: { vid: item.id, name: item.name } })}
          />
          <Row label="Delete" danger last onPress={remove} />
        </Card>
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  copy: { fontFamily: FONT.semibold, fontSize: 15 },
});
