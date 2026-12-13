// The vault (the canvas's "You on a phone", Vault): each item with its name (as bots write it), its kind,
// whether it is used without asking, its login, and the bots that may use it; each opens on its own screen.
// Add to the vault opens its sheet.

import { router, Stack, useFocusEffect } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { toast, useStore } from "../../../../../../src/client/store.ts";
import { loginWords, mayUseWords, VAULT_KIND_LABEL } from "../../../../../../src/client/vault.ts";
import type { VaultItemDTO } from "../../../../../../src/shared/api.ts";
import { Card, Hint, Line, Page, Row } from "../../../rows.tsx";
import { FONT, MONO, useColors } from "../../../theme.ts";

export default function Vault() {
  const c = useColors();
  const bots = useStore((s) => s.bots);
  const [items, setItems] = useState<VaultItemDTO[] | null>(null);
  // Back from an item or the sheet: the vault as it is now.
  useFocusEffect(
    useCallback(() => {
      api
        .get<VaultItemDTO[]>("/api/vault")
        .then(setItems)
        .catch((err) => toast(errorText(err)));
    }, []),
  );
  // A chip of 20, as the board has it (words alone with a ground came out 17 high).
  const chip = (text: string, warn = false) => (
    <View style={[styles.chip, { backgroundColor: warn ? c.amberBg : c.line }]}>
      <Text style={[styles.chipText, { color: warn ? c.amber : c.muted }]}>{text}</Text>
    </View>
  );
  return (
    <>
      <Stack.Screen options={{ title: "Vault" }} />
      <Page>
        <Hint>
          Logins and secrets your bots can use without the model seeing them. A bot writes a placeholder; the server puts the value in only
          when it sends the command to the computer.
        </Hint>
        {items?.length ? (
          <Card>
            {items.map((item, i) => {
              const may = mayUseWords(item, bots);
              const login = item.kind === "login" ? loginWords(item) : "";
              return (
                <View key={item.id}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={[
                      item.name,
                      VAULT_KIND_LABEL[item.kind],
                      item.policy === "allow" ? "Used without asking" : "",
                      login,
                      may,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                    onPress={() => router.push({ pathname: "/you/vault/[vid]" as never, params: { vid: item.id } })}
                    style={({ pressed }) => [styles.item, pressed && { backgroundColor: c.line }]}
                  >
                    <SymbolView name={{ ios: "key", android: "key" } as never} size={20} tintColor={c.muted} style={styles.icon} />
                    <View style={styles.words}>
                      <View style={styles.head}>
                        <Text style={[styles.name, { color: c.text }]}>{item.name}</Text>
                        {chip(VAULT_KIND_LABEL[item.kind])}
                        {item.policy === "allow" ? chip("Used without asking", true) : null}
                      </View>
                      {login ? <Text style={[styles.sub, { color: c.muted }]}>{login}</Text> : null}
                      <Text style={[styles.sub, { color: c.muted }]}>{may}</Text>
                    </View>
                    <SymbolView name={{ ios: "chevron.right", android: "chevron_right" } as never} size={14} tintColor={c.muted} />
                  </Pressable>
                  <Line last={i === items.length - 1} />
                </View>
              );
            })}
          </Card>
        ) : items ? (
          <Hint>The vault is empty. Add a login or a token, then choose which bots may use it.</Hint>
        ) : null}
        <Card>
          <Row
            icon={{ ios: "plus", android: "add" }}
            label="Add to the vault"
            chevron
            last
            onPress={() => router.push("/you/vault-new" as never)}
          />
        </Card>
        <Hint>
          Values are encrypted on this server and can be replaced but never shown again. The server must be able to decrypt them for bots
          that work unattended, so whoever runs this server can read the vault.
        </Hint>
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  item: { flexDirection: "row", alignItems: "flex-start", gap: 14, paddingHorizontal: 16, paddingVertical: 12 },
  icon: { width: 22, height: 22, marginTop: 1 },
  words: { flex: 1, gap: 4 },
  head: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  name: { fontFamily: MONO, fontSize: 15 },
  chip: { height: 20, paddingHorizontal: 7, borderRadius: 10, justifyContent: "center" },
  chipText: { fontFamily: FONT.semibold, fontSize: 11.5 },
  sub: { fontFamily: FONT.regular, fontSize: 13.5 },
});
