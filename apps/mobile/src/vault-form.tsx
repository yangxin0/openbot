// The fields of a vault item (the canvas's "You on a phone", A vault item and Add to the vault), as the web
// app's editor has them: its name, a login's website and username, its secret (empty keeps it when editing),
// the bots that may use it, and whether each use asks you.

import { SymbolView } from "expo-symbols";
import type { ComponentRef, Ref } from "react";
import type { TextInput } from "react-native";
import { useStore } from "../../../src/client/store.ts";
import { SECRET_LABEL, VAULT_POLICIES } from "../../../src/client/vault.ts";
import type { VaultKind } from "../../../src/shared/api.ts";
import { Card, CheckRow, Hint, Label, PageField, Row } from "./rows.tsx";
import { MONO, useColors } from "./theme.ts";

/** A field on the screen (what a ref to a TextInput holds). */
export type Field = ComponentRef<typeof TextInput>;

export interface VaultValue {
  name: string;
  url: string;
  username: string;
  secret: string;
  policy: "ask" | "allow";
  botIds: string[];
}

export function VaultForm({
  kind,
  value: v,
  onChange,
  editing,
  secretRef,
}: {
  kind: VaultKind;
  value: VaultValue;
  onChange: (patch: Partial<VaultValue>) => void;
  /** An item that exists: its secret is kept unless a new one is typed. */
  editing?: boolean;
  /** The secret's field, emptied before the form goes (see clearSecrets). */
  secretRef?: Ref<Field>;
}) {
  const c = useColors();
  const bots = useStore((s) => s.bots);
  const secret = SECRET_LABEL[kind];
  const plain = { autoCapitalize: "none", autoCorrect: false, spellCheck: false } as const;
  return (
    <>
      <Label>Name</Label>
      <PageField
        accessibilityLabel="Name"
        value={v.name}
        onChangeText={(name) => onChange({ name })}
        maxLength={48}
        placeholder={kind === "login" ? "bank" : "github-token"}
        style={{ fontFamily: MONO, fontSize: 14.5 }}
        {...plain}
      />
      <Hint>Bots use it in placeholders. Lowercase letters, digits, - and _.</Hint>
      {kind === "login" ? (
        <>
          <Label>Website (optional)</Label>
          <PageField
            accessibilityLabel="Website"
            value={v.url}
            onChangeText={(url) => onChange({ url })}
            placeholder="https://example.com/login"
            keyboardType="url"
            {...plain}
          />
          <Label>Username (optional)</Label>
          <PageField accessibilityLabel="Username" value={v.username} onChangeText={(username) => onChange({ username })} {...plain} />
          <Hint>Bots and the vault list can see it.</Hint>
        </>
      ) : null}
      <Label>{editing ? `New ${secret.toLowerCase()}` : secret}</Label>
      <PageField
        accessibilityLabel={editing ? `New ${secret.toLowerCase()}` : secret}
        value={v.secret}
        onChangeText={(s) => onChange({ secret: s })}
        placeholder={editing ? "Leave empty to keep it" : undefined}
        secureTextEntry={kind !== "note"}
        multiline={kind === "note"}
        ref={secretRef}
        textContentType="none"
        {...plain}
      />
      <Hint>It is encrypted and never shown again.</Hint>
      <Label>Bots that may use it</Label>
      <Card>
        {bots.length ? (
          bots.map((b, i) => (
            <CheckRow
              key={b.id}
              text={b.name}
              on={v.botIds.includes(b.id)}
              onPress={() => onChange({ botIds: v.botIds.includes(b.id) ? v.botIds.filter((x) => x !== b.id) : [...v.botIds, b.id] })}
              last={i === bots.length - 1}
            />
          ))
        ) : (
          <Row label="No bots yet." last />
        )}
      </Card>
      <Label>Each use</Label>
      <Card>
        {VAULT_POLICIES.map((p, i) => (
          <Row
            key={p.value}
            label={p.title}
            a11y={p.value === v.policy ? `${p.title}, chosen` : p.title}
            end={
              p.value === v.policy ? (
                <SymbolView name={{ ios: "checkmark", android: "check" } as never} size={17} weight="semibold" tintColor={c.text} />
              ) : undefined
            }
            last={i === VAULT_POLICIES.length - 1}
            onPress={() => onChange({ policy: p.value })}
          />
        ))}
      </Card>
    </>
  );
}

/**
 * Empties secret fields before their form goes: iOS offers to save a password ("Save Password?", over the app)
 * when a form leaves with a secure field that still holds text, whatever the field says it is for.
 */
export function clearSecrets(...fields: (Field | null | undefined)[]) {
  for (const f of fields) f?.clear();
}
