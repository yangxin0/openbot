// Edit, from a bot's page (the canvas's "A bot's page on a phone"): its name, picture, and role and
// instructions, as the web app's settings hold them. Save keeps them all at once; back leaves them as they
// were, and asks first when something changed. A photo comes from Photos, cut square.

import { File } from "expo-file-system";
import { Image } from "expo-image";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { toast, useStore } from "../../../../../../src/client/store.ts";
import { defaultColor } from "../../../../../../src/shared/pictures.ts";
import { BotPicture } from "../../../bot-picture.tsx";
import { ACTION } from "../../../chrome.ts";
import { type PictureChoice, PicturePicker } from "../../../picture-picker.tsx";
import { Card, Hint, Label, Page, PageField } from "../../../rows.tsx";

/** A photo's long side once it is made small: a bot's picture shows at most 96 points, three times. */
const PHOTO_SIDE = 512;

export default function Edit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const [name, setName] = useState(bot?.name ?? "");
  const [instructions, setInstructions] = useState(bot?.instructions ?? "");
  const [choice, setChoice] = useState<PictureChoice>({
    pictureStyle: bot?.pictureStyle ?? "soft",
    shape: bot?.shape ?? "",
    color: bot?.color ?? "",
  });
  /** A photo chosen here, not sent yet. */
  const [photo, setPhoto] = useState<{ uri: string; bytes: Uint8Array<ArrayBuffer> } | null>(null);
  /** Its photo on the server goes when saved. */
  const [dropPhoto, setDropPhoto] = useState(false);
  const [saving, setSaving] = useState(false);

  const pictureChanged = !!bot && (choice.pictureStyle !== bot.pictureStyle || choice.shape !== bot.shape || choice.color !== bot.color);
  const changed = !!bot && (name.trim() !== bot.name || instructions !== bot.instructions || pictureChanged || !!photo || dropPhoto);
  // `repeat` lets the same way out through: dispatching it again would be stopped again.
  usePreventRemove(changed && !saving, ({ repeat }) =>
    Alert.alert("Discard your changes?", undefined, [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: repeat },
    ]),
  );
  if (!bot) return null;

  async function choosePhoto() {
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsEditing: true, aspect: [1, 1], quality: 1 });
      if (picked.canceled || !picked.assets[0]) return;
      const a = picked.assets[0];
      const edit = ImageManipulator.manipulate(a.uri);
      if (Math.max(a.width, a.height) > PHOTO_SIDE) edit.resize(a.width >= a.height ? { width: PHOTO_SIDE } : { height: PHOTO_SIDE });
      const saved = await (await edit.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.85 });
      setPhoto({ uri: saved.uri, bytes: new Uint8Array(await new File(saved.uri).bytes()) });
      setChoice((now) => ({ ...now, pictureStyle: "image" }));
      setDropPhoto(false);
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function save() {
    if (!bot || !name.trim()) return;
    setSaving(true);
    try {
      if (dropPhoto) await api.del(`/api/bots/${bot.id}/picture`);
      const patch: Record<string, unknown> = {};
      if (name.trim() !== bot.name) patch.name = name.trim();
      if (instructions !== bot.instructions) patch.instructions = instructions;
      if (pictureChanged && choice.pictureStyle !== "image") Object.assign(patch, choice);
      if (Object.keys(patch).length) await api.patch(`/api/bots/${bot.id}`, patch);
      if (photo) await api.upload(`/api/bots/${bot.id}/picture`, { bytes: photo.bytes, type: "image/jpeg" });
      router.back();
    } catch (err) {
      toast(errorText(err));
      setSaving(false);
    }
  }

  const ownPhoto = !!bot.pictureUrl && !dropPhoto && choice.pictureStyle === "image";
  return (
    <>
      <Stack.Screen options={{ title: "Edit" }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          variant="done"
          style={ACTION}
          accessibilityLabel="Save"
          disabled={!changed || !name.trim() || saving}
          onPress={save}
        >
          Save
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Page>
        <View style={styles.picture}>
          {photo ? (
            <Image source={{ uri: photo.uri }} style={styles.photo} accessibilityLabel="The new photo" />
          ) : (
            <BotPicture
              bot={ownPhoto ? bot : { ...bot, ...choice, pictureStyle: choice.pictureStyle === "image" ? "soft" : choice.pictureStyle }}
              size={80}
            />
          )}
        </View>
        <Label>Name</Label>
        <PageField accessibilityLabel="Name" value={name} onChangeText={setName} maxLength={64} returnKeyType="done" autoCorrect={false} />
        <Label>Picture</Label>
        <Card>
          <PicturePicker
            id={bot.id}
            name={name || bot.name}
            value={choice}
            onChange={(p) => {
              setChoice((now) => ({ ...now, ...p }));
              if (p.pictureStyle && p.pictureStyle !== "image") setPhoto(null);
            }}
            onPhoto={() => void choosePhoto()}
            onRemovePhoto={
              photo || ownPhoto
                ? () => {
                    setPhoto(null);
                    if (bot.pictureUrl) setDropPhoto(true);
                    setChoice((now) => ({ ...now, pictureStyle: "soft" }));
                  }
                : undefined
            }
            onReset={() => {
              setPhoto(null);
              setDropPhoto(!!bot.pictureUrl);
              setChoice({ pictureStyle: "soft", shape: "", color: defaultColor(bot.id) });
            }}
          />
        </Card>
        <Label>Role and instructions</Label>
        <PageField
          accessibilityLabel="Role and instructions"
          multiline
          value={instructions}
          onChangeText={setInstructions}
          placeholder="Who the bot is and how it should work. For example: “You maintain my blog in ~/blog. Publish only after I approve.”"
        />
        <Hint>It also follows what it saves to memory.</Hint>
      </Page>
    </>
  );
}

const styles = StyleSheet.create({
  picture: { alignItems: "center", paddingVertical: 6 },
  photo: { width: 80, height: 80, borderRadius: 40 },
});
