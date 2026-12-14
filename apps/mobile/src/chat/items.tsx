// What a chat shows on the phone (PLAN 160d, the canvas's Phone board, "A chat"): the items of the shared
// transcript (src/client/transcript.ts) drawn natively, with the web app's words. Your messages in your
// bot's colour, the bot's in grey; finished steps folded into one line that opens to each step.

import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { api, errorText } from "../../../../src/client/api.ts";
import type { DesktopIndex } from "../../../../src/client/desktop-words.ts";
import { fileOf, pictureOf, toast, useStore } from "../../../../src/client/store.ts";
import { toolTitle } from "../../../../src/client/tool-words.ts";
import {
  bubbleColors,
  describeCron,
  fileDay,
  type Item,
  type Step,
  stepsWords,
  timeLabel,
  userWords,
} from "../../../../src/client/transcript.ts";
import type { ApprovalDTO, BotDTO, ComputerDTO, VaultRequestDTO } from "../../../../src/shared/api.ts";
import { FONT, useColors } from "../theme.ts";
import { showFile, showPictures } from "../viewing.ts";
import { ApprovalCard, HandoverCard, VaultRequestCard } from "./cards.tsx";
import { Markdown } from "./markdown.tsx";
import { FileCard, MessagePicture } from "./pictures.tsx";

export interface ItemContext {
  bot: BotDTO;
  /** The conversation shown: the chat with you (MAIN), or another one read along. */
  threadId: string;
  /** Tool results by the call they answer. */
  results: Map<string, any>;
  desktop: DesktopIndex;
  /** The cards that wait for you: approvals by the call they are for, and the bot's vault requests. */
  approvalFor: Map<string, ApprovalDTO>;
  vaultRequests: VaultRequestDTO[];
  computer: ComputerDTO | null;
  takeOver?: (approval: ApprovalDTO) => void;
}

export function ChatItem({ item, ctx }: { item: Item; ctx: ItemContext }) {
  const c = useColors();
  switch (item.kind) {
    case "time":
      return <Text style={[styles.time, { color: c.muted }]}>{timeLabel(item.at)}</Text>;
    case "user":
      return (
        <View style={styles.yours}>
          {item.pictures?.map((link, n, links) => (
            <MessagePicture
              key={link.url}
              picture={pictureOf(ctx.bot.id, ctx.threadId, link)}
              onOpen={() =>
                showPictures({
                  pictures: links.map((l) => pictureOf(ctx.bot.id, ctx.threadId, l)),
                  first: n,
                  caption: `You sent this, ${timeLabel(item.at)}`,
                  file: `picture-${fileDay(item.at)}`,
                })
              }
            />
          ))}
          {item.files?.map((file) => (
            <FileCard
              key={file.url}
              file={file}
              onOpen={() =>
                showFile({ file: fileOf(ctx.bot.id, ctx.threadId, file), name: file.name, caption: `You sent this, ${timeLabel(item.at)}` })
              }
            />
          ))}
          {item.text ? <YourText text={item.text} color={ctx.bot.color} /> : null}
        </View>
      );
    case "bot":
      return (
        <View style={[styles.bubble, styles.botBubble, { backgroundColor: c.bubble }]}>
          <Markdown text={item.text} color={c.text} />
        </View>
      );
    case "botfiles": {
      // Files the bot sent you, under its words on its side: a picture opens full screen; a file on its sheet.
      const caption = `${ctx.bot.name} sent this, ${timeLabel(item.at)}`;
      return (
        <View style={styles.theirs}>
          {item.pictures.map((link, n, links) => (
            <MessagePicture
              key={link.url}
              picture={pictureOf(ctx.bot.id, ctx.threadId, link)}
              onOpen={() =>
                showPictures({
                  pictures: links.map((l) => pictureOf(ctx.bot.id, ctx.threadId, l)),
                  first: n,
                  caption,
                  file: `picture-${fileDay(item.at)}`,
                })
              }
            />
          ))}
          {item.files.map((file) => (
            <FileCard
              key={file.url}
              file={file}
              onOpen={() => showFile({ file: fileOf(ctx.bot.id, ctx.threadId, file), name: file.name, caption })}
            />
          ))}
        </View>
      );
    }
    case "steps":
      return <Steps steps={item.steps} duration={item.end - item.start} ctx={ctx} />;
    case "marker":
      return (
        <Text style={[styles.time, { color: c.muted }]}>
          {[item.before, item.bot, item.after].filter(Boolean).join(" ")} · {timeLabel(item.at)}
        </Text>
      );
    case "notice":
      return <Text style={[styles.notice, { color: item.error ? c.danger : c.muted }]}>{item.text}</Text>;
    case "divider":
      return <Text style={[styles.time, { color: c.muted }]}>{item.text}</Text>;
    case "routine":
      return <RoutineCard bot={ctx.bot} name={item.name} cron={item.cron} nextRunAt={item.nextRunAt} />;
    default:
      return null;
  }
}

/** A routine the bot made: its name, when it runs, and Pause or Resume (the web app's card). */
function RoutineCard({ bot, name, cron, nextRunAt }: { bot: BotDTO; name: string; cron: string; nextRunAt: number | null }) {
  const c = useColors();
  const routine = useStore((s) => s.routines[bot.id]?.find((r) => r.name === name));
  return (
    <View style={[styles.card, { backgroundColor: c.card, borderColor: c.cardEdge }]} accessibilityLabel={`Routine ${name}`}>
      <View style={styles.cardText}>
        <Text style={[styles.cardName, { color: c.text }]}>{name}</Text>
        <Text style={[styles.cardLine, { color: c.muted }]}>{describeCron(cron)}</Text>
        {nextRunAt ? <Text style={[styles.cardLine, { color: c.muted }]}>Next: {timeLabel(nextRunAt)}</Text> : null}
      </View>
      {routine ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => void api.patch(`/api/routines/${routine.id}`, { enabled: !routine.enabled }).catch((err) => toast(errorText(err)))}
          style={[styles.small, { borderColor: c.line }]}
        >
          <Text style={[styles.smallText, { color: c.text }]}>{routine.enabled ? "Pause" : "Resume"}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Your words, in your bot's colour (deepened until white text reads clearly). */
export function YourText({ text, color, lighter }: { text: string; color: string; lighter?: boolean }) {
  const c = useColors();
  const own = bubbleColors(color);
  // The server's note before it is a label over it; another bot's request is grey, apart from yours.
  const { label, body, elsewhere } = userWords(text);
  const [background, ink] = elsewhere ? [c.raised, c.text] : [own.background, own.color];
  return (
    <View style={[styles.bubble, styles.yourBubble, { backgroundColor: background, opacity: lighter ? 0.6 : 1 }]}>
      {label ? <Text style={[styles.label, { color: elsewhere ? c.muted : ink, opacity: elsewhere ? 1 : 0.75 }]}>{label}</Text> : null}
      <Markdown text={body} color={ink} />
    </View>
  );
}

/** Finished steps in one line ("4 steps in 26s"); a tap opens each step. */
function Steps({ steps, duration, ctx }: { steps: Step[]; duration: number; ctx: ItemContext }) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  const words = stepsWords(steps, duration, ctx.results);
  return (
    <View style={styles.steps}>
      <Pressable
        accessibilityRole="button"
        // Its words only: the arrow is no word ("Forward" came before them).
        accessibilityLabel={words.failed ? `${words.count}, ${words.failed}` : words.count}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.fold, pressed && { opacity: 0.6 }]}
      >
        {/* The board's small arrow (15 across) and 4 to the words. */}
        <SymbolView
          name={(open ? { ios: "chevron.down", android: "expand_more" } : { ios: "chevron.right", android: "chevron_right" }) as never}
          size={10}
          weight="medium"
          tintColor={c.muted}
          style={styles.foldArrow}
        />
        <Text style={[styles.foldText, { color: c.muted }]}>
          {words.count}
          {words.failed ? <Text style={{ color: c.danger }}>, {words.failed}</Text> : null}
        </Text>
      </Pressable>
      {open ? steps.map((s) => <StepRow key={s.key} step={s} ctx={ctx} />) : null}
      {/* Only a step whose card waits takes room: each step once kept 12 points of its own (29 steps a third
          of a screen between the steps' line and the answer). */}
      {steps.flatMap((s) => {
        const card = waiting(s, ctx);
        return card
          ? [
              <View key={`w-${s.key}`} style={styles.waiting}>
                {card}
              </View>,
            ]
          : [];
      })}
    </View>
  );
}

/** The card of a step that waits for you, shown under the steps (as in the web app), or null. */
function waiting(step: Step, ctx: ItemContext) {
  const request = ctx.vaultRequests.find((r) => r.toolUseId === step.block.id);
  if (request) return <VaultRequestCard request={request} />;
  const approval = ctx.approvalFor.get(step.block.id);
  if (approval?.group === "handoff") return <HandoverCard approval={approval} bot={ctx.bot} onTakeOver={ctx.takeOver} />;
  if (approval) return <ApprovalCard approval={approval} block={step.block} bot={ctx.bot} computer={ctx.computer} desktop={ctx.desktop} />;
  return null;
}

/** One step: a thought's first line, or what a tool did; a tap shows the thought, or what the tool said. */
function StepRow({ step, ctx }: { step: Step; ctx: ItemContext }) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  const b = step.block;
  const result = ctx.results.get(b.id);
  const thought = step.kind === "thinking" ? String(b.thinking ?? b.summary ?? "") : "";
  const title =
    step.kind === "thinking"
      ? thought.split("\n")[0]?.slice(0, 120) || "Thinking"
      : toolTitle(b.name, result?.input ?? b.arguments, { index: ctx.desktop });
  const output =
    step.kind === "thinking"
      ? ""
      : ((result?.content ?? []) as any[])
          .filter((part) => part.type === "text" && !part.tabs)
          .map((part) => part.text)
          .join("\n");
  return (
    <View style={styles.step}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
        <Text style={[styles.stepTitle, { color: result?.isError ? c.danger : c.text }]} numberOfLines={open ? undefined : 2}>
          {title}
        </Text>
      </Pressable>
      {open && thought ? <Markdown text={thought} color={c.muted} /> : null}
      {open
        ? ((result?.content ?? []) as any[])
            .filter((part) => part.type === "image" && part.source?.type === "url")
            .map((part, n, parts) => (
              <MessagePicture
                key={part.source.url}
                picture={pictureOf(ctx.bot.id, ctx.threadId, part.source)}
                onOpen={() =>
                  showPictures({
                    pictures: parts.map((p) => pictureOf(ctx.bot.id, ctx.threadId, p.source)),
                    first: n,
                    caption: `${ctx.bot.name}: ${title}`,
                    file: `screenshot-${fileDay(step.at)}`,
                  })
                }
              />
            ))
        : null}
      {open && output ? (
        <Text style={[styles.output, { color: c.muted, backgroundColor: c.raised }]} numberOfLines={24}>
          {output}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  time: { alignSelf: "center", fontFamily: FONT.regular, fontSize: 13, marginVertical: 2, textAlign: "center" },
  notice: { fontFamily: FONT.regular, fontSize: 14 },
  // The boards' widths: a bot's bubble 330 at most, yours 300.
  bubble: { paddingHorizontal: 16, paddingVertical: 12, borderRadius: 20, maxWidth: 330 },
  botBubble: { alignSelf: "flex-start" },
  yourBubble: { alignSelf: "flex-end", maxWidth: 300 },
  label: { fontFamily: FONT.regular, fontSize: 12.5, marginBottom: 2 },
  steps: { alignSelf: "stretch", gap: 6 },
  yours: { alignItems: "flex-end", gap: 6 },
  theirs: { alignItems: "flex-start", gap: 6 },
  fold: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 2 },
  foldArrow: { width: 15, height: 15 },
  // A card that waits for you is 14 under the steps' line, as a row of the chat is.
  waiting: { marginTop: 6 },
  foldText: { fontFamily: FONT.regular, fontSize: 13 },
  step: { gap: 6, paddingLeft: 14 },
  stepTitle: { fontFamily: FONT.regular, fontSize: 14, lineHeight: 20 },
  card: { flexDirection: "row", alignItems: "center", gap: 12, padding: 13, borderWidth: 1, borderRadius: 16 },
  cardText: { flex: 1, gap: 2 },
  cardName: { fontFamily: FONT.semibold, fontSize: 15 },
  cardLine: { fontFamily: FONT.regular, fontSize: 13.5 },
  small: { height: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, justifyContent: "center" },
  smallText: { fontFamily: FONT.semibold, fontSize: 13.5 },
  output: { fontFamily: FONT.regular, fontSize: 12.5, lineHeight: 18, padding: 10, borderRadius: 10, overflow: "hidden" },
});
