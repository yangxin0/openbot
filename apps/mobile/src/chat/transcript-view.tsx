// A conversation's rows on the phone, for the chat with you (app/bots/[id].tsx) and for reading along in
// the bot's other conversations (app/page/[id]/thread.tsx): its messages from the phone's copy, the steps
// folded, the cards that wait for you, your messages on their way (only in the chat with you), and what
// the bot writes or does now.

import { useEffect, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { errorText } from "../../../../src/client/api.ts";
import { canWatch } from "../../../../src/client/computer-parts.ts";
import { desktopIndexOf } from "../../../../src/client/desktop-words.ts";
import { chatOnScreen, loadThread, MAIN, tkey, toast, useStore } from "../../../../src/client/store.ts";
import { doingLabel } from "../../../../src/client/tool-words.ts";
import { type Item, itemsOf } from "../../../../src/client/transcript.ts";
import { type YourRow, yourRows } from "../../../../src/client/yours.ts";
import type { ApprovalDTO, BotDTO } from "../../../../src/shared/api.ts";
import { BotPicture } from "../bot-picture.tsx";
import { FONT, useColors } from "../theme.ts";
import { watch } from "../watching.ts";
import { ChatItem, type ItemContext } from "./items.tsx";
import { Markdown } from "./markdown.tsx";
import { Yours } from "./yours.tsx";

export type Row =
  | { key: string; kind: "item"; item: Item }
  | { key: string; kind: "yours"; row: YourRow }
  | { key: string; kind: "streaming"; text: string }
  | { key: string; kind: "working"; doing: string };

/** The list follows its end while you are there: new words, new messages, a changed size. */
export const FOLLOW_END = { animated: false, on: { dataChange: true, itemLayout: true, layout: true } };

/** The rows of one of a bot's conversations, kept up to date while it is on screen. */
export function useTranscript(id: string, threadId: string) {
  const k = tkey(id, threadId);
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const messages = useStore((s) => s.messages[k]);
  const hasMore = useStore((s) => s.hasMore[k]);
  const streaming = useStore((s) => s.streaming[k]);
  const allInbox = useStore((s) => s.inbox[id]);
  const outbox = useStore((s) => s.outbox);
  const allApprovals = useStore((s) => s.approvals);
  const allRequests = useStore((s) => s.vaultRequests);
  const computer = useStore((s) => s.computers.find((x) => x.id === bot?.computerId) ?? null);

  useEffect(() => {
    loadThread(id, threadId).catch((err) => toast(errorText(err)));
  }, [id, threadId]);
  useEffect(() => chatOnScreen(id, threadId), [id, threadId]);

  const results = useMemo(() => {
    const map = new Map<string, any>();
    for (const m of messages ?? []) if (m.role === "toolResult" && m.toolCallId) map.set(m.toolCallId, m);
    return map;
  }, [messages]);
  const ctx: ItemContext | null = useMemo(
    () =>
      bot
        ? {
            bot,
            threadId,
            results,
            desktop: desktopIndexOf(results.values()),
            approvalFor: new Map(allApprovals.filter((a) => a.botId === bot.id && a.threadId === threadId).map((a) => [a.toolUseId, a])),
            vaultRequests: allRequests.filter((r) => r.botId === bot.id),
            computer,
            // Take over: the live view of that screen, yours at once (as the web app's card).
            takeOver: canWatch(computer)
              ? (a: ApprovalDTO) => watch(bot.id, a.input.screen === "desktop" ? "desktop" : "browser", { take: a.id })
              : undefined,
          }
        : null,
    [bot, threadId, results, allApprovals, allRequests, computer],
  );
  const running = bot?.state === "running" && bot.activeThread === threadId;
  const doing = running ? doingLabel(messages, streaming) : "";
  const rows = useMemo(() => {
    const out: Row[] = itemsOf(messages ?? [], results).map((item) => ({ key: item.key, kind: "item", item }));
    // Your messages on their way go only to the chat with you.
    if (threadId === MAIN)
      for (const row of yourRows(
        (allInbox ?? []).filter((i) => i.threadId === MAIN),
        outbox.filter((o) => o.botId === id),
      ))
        out.push({ key: row.mine ? `mine-${row.mine.id}` : `waiting-${row.item?.id}`, kind: "yours", row });
    if (streaming?.text) out.push({ key: "streaming", kind: "streaming", text: streaming.text });
    else if (running) out.push({ key: "working", kind: "working", doing });
    return out;
  }, [messages, results, allInbox, outbox, id, threadId, streaming, running, doing]);

  return { bot, ctx, rows, messages, hasMore };
}

/** One row of a conversation. */
export function TranscriptRow({ row: r, bot, ctx }: { row: Row; bot: BotDTO; ctx: ItemContext }) {
  const c = useColors();
  if (r.kind === "item") return <ChatItem item={r.item} ctx={ctx} />;
  if (r.kind === "yours") return <Yours bot={bot} row={r.row} />;
  if (r.kind === "streaming")
    return (
      <View style={[styles.streaming, { backgroundColor: c.bubble }]}>
        <Markdown text={r.text} color={c.text} />
      </View>
    );
  return (
    <View style={styles.working} accessibilityLabel={`${bot.name}: ${r.doing}`}>
      <BotPicture bot={bot} size={28} />
      <Text style={[styles.doing, { color: c.muted }]}>{r.doing}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  streaming: { alignSelf: "flex-start", maxWidth: "88%", paddingHorizontal: 16, paddingVertical: 12, borderRadius: 20 },
  working: { flexDirection: "row", alignItems: "center", gap: 10 },
  doing: { flex: 1, fontFamily: FONT.regular, fontSize: 14 },
});
