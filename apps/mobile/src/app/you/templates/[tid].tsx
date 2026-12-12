// A template (the canvas's "You on a phone", A template): everything it would give a bot, so it is read before
// use: working folder, model, effort, instructions, memories and routines. Create a bot opens New bot with it
// chosen. Yours: Share link, the gallery, Delete (asking first); the gallery's: Copy to my templates.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { Alert, StyleSheet, Text } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { FROM_TEMPLATE_NOTE } from "../../../../../../src/client/new-bot.ts";
import { refreshTemplates, toast, useStore } from "../../../../../../src/client/store.ts";
import { templateRoutineWhen } from "../../../../../../src/client/templates.ts";
import { Card, Hint, Label, Page, Row, TextRow } from "../../../rows.tsx";
import { FONT, useColors } from "../../../theme.ts";
import { MainButton } from "../../../ui.tsx";

export default function Template() {
  const { tid } = useLocalSearchParams<{ tid: string }>();
  const c = useColors();
  const t = useStore((s) => s.templates.find((x) => x.id === tid));
  if (!t) return <Stack.Screen options={{ title: "" }} />;
  const act = (p: Promise<unknown>, done?: string) =>
    void p
      .then(refreshTemplates)
      .then(() => done && toast(done, "info"))
      .catch((err) => toast(errorText(err)));
  const remove = () =>
    Alert.alert(`Delete the template ${t.name}?`, "Bots made from it stay as they are.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          router.back();
          act(api.del(`/api/templates/${t.id}`));
        },
      },
    ]);
  return (
    <>
      <Stack.Screen options={{ title: t.name }} />
      <Page>
        {t.description ? <Hint>{t.description}</Hint> : null}
        <MainButton label="Create a bot" onPress={() => router.push({ pathname: "/you/new-bot" as never, params: { template: t.id } })} />
        <Hint>{FROM_TEMPLATE_NOTE}</Hint>
        <Card>
          <Row label="Working folder" value={`~/OpenBot/${t.workspace}`} />
          <Row label="Model" value={t.model ?? "the server's default"} />
          <Row label="Effort" value={t.effort} last />
        </Card>
        <Label>Instructions</Label>
        <Card>
          {t.instructions ? (
            <Text style={[styles.instructions, { color: c.text }]} selectable>
              {t.instructions}
            </Text>
          ) : (
            <Row label="None." last />
          )}
        </Card>
        <Label>Memories</Label>
        <Card>
          {t.memories.length ? (
            t.memories.map((m, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a template's lists are only read: their order is who they are
              <TextRow key={i} text={m} last={i === t.memories.length - 1} />
            ))
          ) : (
            <Row label="None." last />
          )}
        </Card>
        <Label>Routines</Label>
        <Card>
          {t.routines.length ? (
            t.routines.map((r, i) => (
              <Row
                // biome-ignore lint/suspicious/noArrayIndexKey: a template's lists are only read: their order is who they are
                key={i}
                label={r.name}
                sub={`${templateRoutineWhen(r)}: ${r.prompt}`}
                last={i === t.routines.length - 1}
              />
            ))
          ) : (
            <Row label="None." last />
          )}
        </Card>
        <Card>
          {t.mine ? (
            <>
              <Row
                icon={{ ios: "paperplane", android: "send" }}
                label="Share link"
                chevron
                onPress={() => router.push({ pathname: "/you/templates/share" as never, params: { tid: t.id } })}
              />
              <Row
                icon={{ ios: "square.3.layers.3d", android: "layers" }}
                label={t.inGallery ? "Remove from the gallery" : "Add to the gallery"}
                onPress={() => act(api.patch(`/api/templates/${t.id}`, { inGallery: !t.inGallery }))}
              />
              <Row label="Delete" danger last onPress={remove} />
            </>
          ) : (
            <Row
              icon={{ ios: "plus.square.on.square", android: "library_add" }}
              label="Copy to my templates"
              last
              onPress={() => act(api.post("/api/templates", { copyOf: t.id }), `${t.name} is now in your templates.`)}
            />
          )}
        </Card>
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  instructions: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 21.5, paddingHorizontal: 16, paddingVertical: 12 },
});
