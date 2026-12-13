// Add to the vault (the canvas's "You on a phone", Add to the vault): the web app's form on a sheet: a login,
// a secret or a note; its name, its secret, the bots that may use it and each use. Cancel and Add at the top.

import { router, Stack } from "expo-router";
import { useRef, useState } from "react";
import { api, errorText } from "../../../../../src/client/api.ts";
import { vaultFields } from "../../../../../src/client/vault.ts";
import type { VaultKind } from "../../../../../src/shared/api.ts";
import { ACTION } from "../../chrome.ts";
import { Page } from "../../rows.tsx";
import { Segmented } from "../../segmented";
import { Wrong } from "../../ui.tsx";
import { clearSecrets, type Field, VaultForm, type VaultValue } from "../../vault-form.tsx";

const KINDS = [
  { value: "login", title: "Login" },
  { value: "secret", title: "Secret" },
  { value: "note", title: "Note" },
] as const;

export default function AddToVault() {
  const [kind, setKind] = useState<VaultKind>("login");
  const [value, setValue] = useState<VaultValue>({ name: "", url: "", username: "", secret: "", policy: "ask", botIds: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const secret = useRef<Field>(null);

  async function add() {
    setBusy(true);
    setError("");
    try {
      await api.post("/api/vault", { ...vaultFields(kind, value), kind });
      clearSecrets(secret.current);
      router.back();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Add to the vault", headerBackVisible: false }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Cancel" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          variant="done"
          style={ACTION}
          accessibilityLabel="Add"
          disabled={busy || !value.name.trim() || !value.secret}
          onPress={() => void add()}
        >
          Add
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Page>
        <Segmented label="Kind" wide options={KINDS} value={kind} onChange={setKind} />
        <VaultForm kind={kind} value={value} onChange={(p) => setValue((now) => ({ ...now, ...p }))} secretRef={secret} />
        {error ? <Wrong>{error}</Wrong> : null}
      </Page>
    </>
  );
}
