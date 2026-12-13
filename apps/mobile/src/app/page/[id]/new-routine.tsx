// A new routine, from a bot's routines (the canvas's "A bot's page on a phone", New routine): the web app's form
// on a sheet over the page. On a schedule (cron and time zone, the phone's own zone first) or when a URL is
// called; Cancel and Create at the top; what goes wrong shows under the fields.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { ACTION } from "../../../chrome.ts";
import { Hint, Label, Page, PageField } from "../../../rows.tsx";
import { Segmented } from "../../../segmented";
import { MONO } from "../../../theme.ts";
import { Wrong } from "../../../ui.tsx";

const KINDS = [
  { value: "schedule", title: "On a schedule" },
  { value: "webhook", title: "When a URL is called" },
] as const;

export default function NewRoutine() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [kind, setKind] = useState<"schedule" | "webhook">("schedule");
  const [name, setName] = useState("");
  const [cron, setCron] = useState("0 8 * * *");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = !!name.trim() && !!prompt.trim() && (kind === "webhook" || (!!cron.trim() && !!timezone.trim()));

  async function create() {
    setBusy(true);
    setError("");
    try {
      await api.post(`/api/bots/${id}/routines`, kind === "schedule" ? { kind, name, cron, timezone, prompt } : { kind, name, prompt });
      router.back();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "New routine", headerBackVisible: false }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Cancel" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          variant="done"
          style={ACTION}
          accessibilityLabel="Create"
          disabled={busy || !ready}
          onPress={() => void create()}
        >
          Create
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Page>
        <Segmented label="Trigger" wide options={KINDS} value={kind} onChange={setKind} />
        <Label>Name</Label>
        <PageField accessibilityLabel="Name" value={name} onChangeText={setName} placeholder="Morning report" />
        {kind === "schedule" ? (
          <>
            <Label>Schedule (cron)</Label>
            <PageField
              accessibilityLabel="Schedule (cron)"
              value={cron}
              onChangeText={setCron}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              style={{ fontFamily: MONO, fontSize: 14.5 }}
            />
            <Hint>minute hour day month weekday. “0 8 * * 1-5” is 08:00 on weekdays.</Hint>
            <Label>Time zone</Label>
            <PageField
              accessibilityLabel="Time zone"
              value={timezone}
              onChangeText={setTimezone}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
            />
          </>
        ) : (
          <Hint>You get a secret URL. Each POST to it runs the bot with the request body attached as data.</Hint>
        )}
        <Label>What should the bot do?</Label>
        <PageField accessibilityLabel="What should the bot do?" multiline value={prompt} onChangeText={setPrompt} />
        {error ? <Wrong>{error}</Wrong> : null}
      </Page>
    </>
  );
}
