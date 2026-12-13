// Add a channel, from a bot's channels (the canvas's "A bot's page on a phone", Add a channel): the web app's
// dialog on a sheet over the page. The service, its steps, then its fields (Telegram's token, Slack's two,
// Email's address, password and servers); Cancel and Add at the top.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { CHANNEL_GUIDE, channelBody, KIND_LABEL } from "../../../../../../src/client/channels.ts";
import { loadChannels, useStore } from "../../../../../../src/client/store.ts";
import type { ChannelKind } from "../../../../../../src/shared/api.ts";
import { ACTION } from "../../../chrome.ts";
import { Hint, Label, Page, PageField } from "../../../rows.tsx";
import { Segmented } from "../../../segmented";
import { FONT, useColors } from "../../../theme.ts";
import { Wrong } from "../../../ui.tsx";
import { clearSecrets, type Field } from "../../../vault-form.tsx";

const SECURITY = [
  { value: "tls", title: "TLS" },
  { value: "starttls", title: "STARTTLS" },
  { value: "none", title: "None" },
] as const;

/** What each service needs typed before it can be added. */
const NEEDS: Record<string, string[]> = {
  telegram: ["token"],
  slack: ["botToken", "appToken"],
  email: ["address", "password", "imapHost", "smtpHost"],
};

export default function AddChannel() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const [kinds, setKinds] = useState<{ kind: ChannelKind; label: string }[]>([]);
  const [kind, setKind] = useState<ChannelKind>("telegram");
  const [name, setName] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const secrets = useRef(new Set<Field>());
  useEffect(() => {
    api
      .get<{ kind: ChannelKind; label: string }[]>("/api/channel-kinds")
      .then((k) => setKinds(k.filter((x) => x.kind !== "fake")))
      .catch((err) => setError(errorText(err)));
  }, []);
  const v = (key: string, fallback = "") => fields[key] ?? fallback;
  const field = (key: string) => ({ value: v(key), onChangeText: (t: string) => setFields((f) => ({ ...f, [key]: t })) });
  const ready = (NEEDS[kind] ?? []).every((k) => v(k).trim());

  async function add() {
    if (!bot) return;
    setBusy(true);
    setError("");
    try {
      await api.post(`/api/bots/${id}/channels`, channelBody(kind, name, fields, bot.name));
      await loadChannels(id);
      clearSecrets(...secrets.current);
      router.back();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  // A service's token or a mailbox's password: emptied before the sheet goes (clearSecrets).
  const secret = {
    secureTextEntry: true,
    autoCapitalize: "none",
    autoCorrect: false,
    textContentType: "none",
    ref: (f: Field | null) => {
      if (f) secrets.current.add(f);
    },
  } as const;
  const plain = { autoCapitalize: "none", autoCorrect: false, spellCheck: false } as const;
  const server = (side: "imap" | "smtp", port: string) => (
    <>
      <Label>{side === "imap" ? "IMAP server" : "SMTP server"}</Label>
      <PageField
        accessibilityLabel={side === "imap" ? "IMAP server" : "SMTP server"}
        placeholder={`${side}.example.com`}
        {...plain}
        {...field(`${side}Host`)}
      />
      <View style={styles.pair}>
        <View style={styles.port}>
          <Label>Port</Label>
          <PageField
            accessibilityLabel={`${side.toUpperCase()} port`}
            keyboardType="number-pad"
            value={v(`${side}Port`, port)}
            onChangeText={(t) => setFields((f) => ({ ...f, [`${side}Port`]: t }))}
          />
        </View>
        <View style={styles.security}>
          <Label>Security</Label>
          <Segmented
            label={`${side.toUpperCase()} security`}
            wide
            options={SECURITY}
            value={v(`${side}Security`, "tls") as (typeof SECURITY)[number]["value"]}
            onChange={(s) => setFields((f) => ({ ...f, [`${side}Security`]: s }))}
          />
        </View>
      </View>
    </>
  );

  if (!bot) return null;
  return (
    <>
      <Stack.Screen options={{ title: "Add a channel", headerBackVisible: false }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Cancel" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button variant="done" style={ACTION} accessibilityLabel="Add" disabled={busy || !ready} onPress={() => void add()}>
          Add
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Page>
        {kinds.length ? (
          <Segmented
            label="Service"
            wide
            options={kinds.map((k) => ({ value: k.kind, title: k.label }))}
            value={kind}
            onChange={(k) => {
              setKind(k);
              setError("");
            }}
          />
        ) : null}
        <View style={styles.guide}>
          {(CHANNEL_GUIDE[kind] ?? []).map((step, i) => (
            <View key={step} style={styles.step}>
              <Text style={[styles.stepText, { color: c.muted }]}>{i + 1}.</Text>
              <Text style={[styles.stepText, styles.stepWords, { color: c.muted }]}>{step}</Text>
            </View>
          ))}
        </View>
        <Label>Name</Label>
        <PageField accessibilityLabel="Name" value={name} onChangeText={setName} placeholder={KIND_LABEL[kind]} maxLength={64} />
        {kind === "telegram" ? (
          <>
            <Label>Bot token</Label>
            <PageField accessibilityLabel="Bot token" placeholder="123456789:AA…" {...secret} {...field("token")} />
          </>
        ) : null}
        {kind === "slack" ? (
          <>
            <Label>Bot token</Label>
            <PageField accessibilityLabel="Bot token" placeholder="xoxb-…" {...secret} {...field("botToken")} />
            <Label>App-level token</Label>
            <PageField accessibilityLabel="App-level token" placeholder="xapp-…" {...secret} {...field("appToken")} />
          </>
        ) : null}
        {kind === "email" ? (
          <>
            <Label>The bot's address</Label>
            <PageField
              accessibilityLabel="The bot's address"
              placeholder="pal@example.com"
              keyboardType="email-address"
              {...plain}
              {...field("address")}
            />
            <Label>Username</Label>
            <PageField accessibilityLabel="Username" placeholder="Empty: the address" {...plain} {...field("username")} />
            <Label>Password</Label>
            <PageField accessibilityLabel="Password" {...secret} {...field("password")} />
            {server("imap", "993")}
            {server("smtp", "465")}
            <Hint>None: local servers only.</Hint>
          </>
        ) : null}
        <Hint>Tokens and passwords are encrypted on the server and never shown again.</Hint>
        {error ? <Wrong>{error}</Wrong> : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  guide: { gap: 6, paddingHorizontal: 4, paddingTop: 4 },
  step: { flexDirection: "row", gap: 6 },
  stepText: { fontFamily: FONT.regular, fontSize: 14, lineHeight: 21 },
  stepWords: { flex: 1 },
  pair: { flexDirection: "row", gap: 10, alignItems: "flex-end" },
  port: { width: 92, gap: 10 },
  security: { flex: 1, gap: 10, paddingBottom: 8 },
});
