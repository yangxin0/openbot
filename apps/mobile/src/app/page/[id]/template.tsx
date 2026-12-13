// Save as template, from ⋯ on a bot's page (the canvas's "A bot's page on a phone"): the web app's dialog on
// a sheet over the page. Cancel and Save at the top; the memories and routines that go with it are ticked.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { loadMemories, loadRoutines, refreshTemplates, toast, useStore } from "../../../../../../src/client/store.ts";
import { describeCron } from "../../../../../../src/client/transcript.ts";
import type { MemoryDTO, RoutineDTO } from "../../../../../../src/shared/api.ts";
import { ACTION } from "../../../chrome.ts";
import { Card, CheckRow, Hint, Label, Page, PageField } from "../../../rows.tsx";
import { Wrong } from "../../../ui.tsx";

const NO_MEMORIES: MemoryDTO[] = [];
const NO_ROUTINES: RoutineDTO[] = [];
const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export default function SaveAsTemplate() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const memories = useStore((s) => s.memories[id] ?? NO_MEMORIES);
  const routines = useStore((s) => s.routines[id] ?? NO_ROUTINES);
  const [name, setName] = useState(bot?.name ?? "");
  const [description, setDescription] = useState("");
  const [memoryIds, setMemoryIds] = useState<string[]>([]);
  const [routineIds, setRoutineIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    loadMemories(id).catch(() => {});
    loadRoutines(id).catch(() => {});
  }, [id]);

  async function save() {
    setBusy(true);
    setError("");
    try {
      await api.post("/api/templates", { fromBot: { botId: id, memoryIds, routineIds }, name: name.trim(), description });
      await refreshTemplates();
      router.back();
      toast(`Saved ${name.trim()} as a template.`, "info");
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  if (!bot) return null;
  return (
    <>
      <Stack.Screen options={{ title: "Save as template", headerBackVisible: false }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Cancel" onPress={() => router.back()} />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          variant="done"
          style={ACTION}
          accessibilityLabel="Save"
          disabled={busy || !name.trim()}
          onPress={() => void save()}
        >
          Save
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Page>
        <Hint>
          The template gets the instructions, model, effort and working folder. The conversation, the computer, permissions and webhook URLs
          stay with the bot.
        </Hint>
        <Label>Name</Label>
        <PageField accessibilityLabel="Name" value={name} onChangeText={setName} maxLength={64} />
        <Label>Description</Label>
        <PageField
          accessibilityLabel="Description"
          value={description}
          onChangeText={setDescription}
          maxLength={500}
          placeholder="What a bot made from it does"
        />
        {memories.length ? (
          <>
            <Label>Memories to include</Label>
            <Card>
              {memories.map((m, i) => (
                <CheckRow
                  key={m.id}
                  text={m.text}
                  on={memoryIds.includes(m.id)}
                  onPress={() => setMemoryIds(toggle(memoryIds, m.id))}
                  last={i === memories.length - 1}
                />
              ))}
            </Card>
          </>
        ) : null}
        {routines.length ? (
          <>
            <Label>Routines to include</Label>
            <Card>
              {routines.map((r, i) => (
                <CheckRow
                  key={r.id}
                  text={`${r.name}, ${r.kind === "schedule" ? lower(describeCron(r.cron ?? "")) : "when its URL is called"}`}
                  on={routineIds.includes(r.id)}
                  onPress={() => setRoutineIds(toggle(routineIds, r.id))}
                  last={i === routines.length - 1}
                />
              ))}
            </Card>
          </>
        ) : null}
        {error ? <Wrong>{error}</Wrong> : null}
      </Page>
    </>
  );
}
