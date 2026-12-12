// A bot's conversations (the canvas's "A bot's page on a phone"): its chat with you, requests from other bots
// and its channels' conversations, as the web app lists them. The chat with you is under this sheet; another
// one opens here, to read along.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { loadThreads, MAIN, useStore } from "../../../../../../src/client/store.ts";
import { timeAgo } from "../../../../../../src/client/transcript.ts";
import { Card, count, Page, Row } from "../../../rows.tsx";

export default function Conversations() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const threads = useStore((s) => s.threads[id]);
  useEffect(() => {
    loadThreads(id).catch(() => {});
  }, [id]);
  if (!bot) return null;
  return (
    <>
      <Stack.Screen options={{ title: "Conversations" }} />
      <Page>
        <Card>
          {(threads ?? []).map((t, i, all) => (
            <Row
              key={t.id}
              icon={t.kind === "main" ? { ios: "person", android: "person" } : { ios: "bubble.left", android: "chat_bubble" }}
              label={t.title}
              sub={
                bot.activeThread === t.id
                  ? "Working here"
                  : `${count(t.messageCount, "message")}${t.lastMessageAt ? `, ${timeAgo(t.lastMessageAt)}` : ""}`
              }
              chevron
              last={i === all.length - 1}
              onPress={() =>
                t.id === MAIN
                  ? router.dismissTo({ pathname: "/bots/[id]", params: { id } })
                  : router.push({ pathname: "/page/[id]/thread" as never, params: { id, thread: t.id } })
              }
            />
          ))}
        </Card>
      </Page>
    </>
  );
}
