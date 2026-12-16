// A new bot, from + on your bots (the canvas's "A bot's page on a phone", A new bot): the web app's Create a bot
// on a sheet; from a template in You, with that template chosen. A picture picked at random (the picker
// changes it), the name, then where it starts from (a blank bot or one of the templates, the system's menu)
// and its model; a blank bot asks for its role on a field of its own. Create opens its chat. Like the web
// app, it asks nothing about computers.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { api, errorText } from "../../../../src/client/api.ts";
import { defaultModelWords, FROM_TEMPLATE_NOTE, freshPicture, newBotBody, newBotComputer } from "../../../../src/client/new-bot.ts";
import { haveBot, refreshTemplates, useStore } from "../../../../src/client/store.ts";
import type { BotDTO } from "../../../../src/shared/api.ts";
import { BotPicture } from "../bot-picture.tsx";
import { ACTION } from "../chrome.ts";
import { MoreMenu } from "../more-menu";
import { type PictureChoice, PicturePicker } from "../picture-picker.tsx";
import { Card, Hint, Label, Page, PageField, Row } from "../rows.tsx";
import { Wrong } from "../ui.tsx";

export default function NewBot() {
  const computers = useStore((s) => s.computers);
  const config = useStore((s) => s.config);
  const templates = useStore((s) => s.templates);
  const computer = newBotComputer(computers);
  // From a template's Create a bot (in You), that template is chosen.
  const { template } = useLocalSearchParams<{ template?: string }>();
  const [templateId, setTemplateId] = useState(template ?? "");
  const [name, setName] = useState("");
  const [picture, setPicture] = useState<PictureChoice>(freshPicture);
  const [model, setModel] = useState("");
  const [instructions, setInstructions] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    refreshTemplates().catch(() => {});
  }, []);

  const chosen = templates.find((t) => t.id === templateId) ?? null;
  const models = config?.models ?? [];
  const firstModel = defaultModelWords(chosen, models);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const bot = await api.post<BotDTO>(
        "/api/bots",
        newBotBody({
          computerId: computer?.id ?? null,
          picture,
          name,
          model,
          from: chosen ? { templateId } : null,
          instructions,
          defaultModel: config?.defaultModel,
        }),
      );
      haveBot(bot);
      // Every sheet goes (this one, and You when it came from there); then its chat opens over your bots.
      router.dismissTo("/");
      router.push({ pathname: "/bots/[id]", params: { id: bot.id } });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "New bot" }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Cancel" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          variant="done"
          style={ACTION}
          accessibilityLabel="Create"
          disabled={busy || (!chosen && !name.trim())}
          onPress={() => void create()}
        >
          Create
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Page>
        <View style={styles.picture}>
          {/* No id yet: it looks ahead until it exists, then takes its own look. */}
          <BotPicture bot={{ id: "", name: name || "New bot", ...picture, pictureUrl: null }} size={80} />
        </View>
        <PageField
          accessibilityLabel="Name"
          value={name}
          onChangeText={setName}
          placeholder={chosen?.name ?? "Name your bot"}
          maxLength={64}
          returnKeyType="done"
        />
        {chosen ? (
          <Hint>
            {chosen.description ? `${chosen.description} ` : ""}
            {FROM_TEMPLATE_NOTE}
          </Hint>
        ) : null}
        <Card>
          <PicturePicker
            name={name || "New bot"}
            value={picture}
            onChange={(p) => setPicture((now) => ({ ...now, ...p }))}
            onReset={() => setPicture(freshPicture())}
          />
        </Card>
        <Card>
          {templates.length ? (
            <Row
              label="Start from"
              chevron
              end={
                <MoreMenu
                  label={`Start from, ${chosen?.name ?? "a blank bot"}`}
                  text={chosen?.name ?? "A blank bot"}
                  plain
                  items={[
                    { title: "A blank bot", on: !chosen, onPress: () => setTemplateId("") },
                    ...templates.map((t) => ({
                      title: t.mine ? t.name : `${t.name} (gallery, by ${t.author})`,
                      on: t.id === templateId,
                      onPress: () => setTemplateId(t.id),
                    })),
                  ]}
                />
              }
            />
          ) : null}
          <Row
            label="Model"
            chevron
            last
            end={
              <MoreMenu
                label={`Model, ${models.find((m) => m.id === model)?.label ?? firstModel}`}
                text={models.find((m) => m.id === model)?.label ?? firstModel}
                plain
                items={[
                  { title: firstModel, on: !model, onPress: () => setModel("") },
                  ...models.map((m) => ({ title: m.label, on: m.id === model, onPress: () => setModel(m.id) })),
                ]}
              />
            }
          />
        </Card>
        {chosen ? null : (
          <>
            <Label>Role and instructions</Label>
            <PageField accessibilityLabel="Role and instructions" multiline value={instructions} onChangeText={setInstructions} />
            <Hint>You can also give it its job in your first message.</Hint>
          </>
        )}
        {computers.length > 1 && computer ? (
          <Hint center>It works on {computer.name}; you can move it to another computer on its page.</Hint>
        ) : computers.length === 0 ? (
          <Hint center>Until you add a computer (on a bot's page, or with the OpenBot desktop app), it can chat but not run commands.</Hint>
        ) : null}
        {error ? <Wrong>{error}</Wrong> : null}
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  // Right under the top bar, the name 10 under it, as the board has them.
  picture: { alignItems: "center" },
});
