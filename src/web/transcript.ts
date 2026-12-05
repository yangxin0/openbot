// The transcript's logic, kept free of the store so tests can import it:
// messages become bubbles, folded steps, markers and cards.

import type { MessageDTO } from "../shared/api.ts";
import { type LinkedFile, linkedFiles } from "../shared/message-files.ts";
import type { PictureLink } from "../shared/message-pictures.ts";
import { onColor } from "./ui.tsx";

const CONTEXT_PREFIX = "<openbot-context>";

/**
 * Your bubbles use the bot's colour, deepened until white text reads clearly
 * (4.5 to 1); very light colours keep their colour with dark text.
 */
export function bubbleColors(color: string): { background: string; color: string } {
  if (onColor(color) !== "#fff") return { background: color, color: "#141414" };
  const lum = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const n = Number.parseInt(color.slice(1), 16);
  let [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  let hex = color;
  for (let i = 0; i < 20 && 1.05 / (lum(hex) + 0.05) < 4.5; i++) {
    [r, g, b] = [r, g, b].map((c) => Math.round(c * 0.94));
    hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  }
  return { background: hex, color: "#fff" };
}

/** One step of a bot's work: a tool call, a thought or a web search. */
export interface Step {
  key: string;
  kind: "tool" | "thinking" | "search";
  block: any;
  at: number;
}

export type Item =
  | { kind: "time"; key: string; at: number }
  | {
      kind: "user";
      key: string;
      text: string;
      at: number;
      pictures?: PictureLink[];
      files?: LinkedFile[];
      /** The own ids of what you sent in this message (a device knows its own by them). */
      sent?: string[];
    }
  | { kind: "bot"; key: string; text: string; at: number; joinUp: boolean; joinDown: boolean }
  | { kind: "steps"; key: string; steps: Step[]; start: number; end: number }
  | { kind: "marker"; key: string; icon: string; before: string; bot?: string; after?: string; at: number }
  | { kind: "notice"; key: string; text: string; error: boolean }
  | { kind: "divider"; key: string; text: string }
  | { kind: "routine"; key: string; name: string; cron: string; nextRunAt: number | null };

/** Messages to what the transcript shows: bubbles, folded steps, markers and cards. */
export function itemsOf(messages: MessageDTO[], results: Map<string, any>): Item[] {
  const items: Item[] = [];
  let steps: Step[] = [];
  let prevAt = 0;
  const flush = (end: number) => {
    if (steps.length) items.push({ kind: "steps", key: `s-${steps[0].key}`, steps, start: steps[0].at, end });
    steps = [];
  };
  for (const m of messages) {
    if (m.createdAt - prevAt > 60 * 60_000 && (m.role !== "user" || shows(m))) {
      flush(m.createdAt);
      items.push({ kind: "time", key: `t-${m.id}`, at: m.createdAt });
    }
    if (m.role === "user" && shows(m)) prevAt = m.createdAt;
    else if (m.role !== "user") prevAt = m.createdAt;
    if (m.role === "notice") {
      flush(m.createdAt);
      const text = m.content.map((b: any) => b.text).join("\n");
      items.push({ kind: "notice", key: `n-${m.id}`, text, error: text.startsWith("Error:") });
      continue;
    }
    if (m.role === "user") {
      const sent = ((m.meta?.inputs ?? []) as { clientId?: string }[]).flatMap((i) => (i?.clientId ? [i.clientId] : []));
      m.content.forEach((b: any, i: number) => {
        if (b.type !== "text" || String(b.text).startsWith(CONTEXT_PREFIX)) return;
        flush(m.createdAt);
        const auto = /^\[(Routine|Webhook) "([^"]*)" \([^)]*\)\]\n/.exec(b.text);
        if (auto) items.push({ kind: "marker", key: `m-${m.id}-${i}`, icon: "clock", before: "Ran", bot: auto[2], at: m.createdAt });
        else items.push({ kind: "user", key: `u-${m.id}-${i}`, text: b.text, at: m.createdAt, sent });
      });
      // Pictures you sent show under your words.
      const pictures = m.content
        .filter((b: any) => b.type === "image" && b.source?.type === "url")
        .map((b: any) => b.source as PictureLink);
      if (pictures.length) {
        flush(m.createdAt);
        items.push({ kind: "user", key: `p-${m.id}`, text: "", at: m.createdAt, pictures, sent });
      }
      // Then the files: a card each, never their text.
      const files = linkedFiles(m.content);
      if (files.length) {
        flush(m.createdAt);
        items.push({ kind: "user", key: `f-${m.id}`, text: "", at: m.createdAt, files, sent });
      }
      continue;
    }
    m.content.forEach((b: any, i: number) => {
      const key = `${m.id}-${i}`;
      if (b.type === "text" && b.text?.trim()) {
        flush(m.createdAt);
        items.push({ kind: "bot", key: `b-${key}`, text: b.text, at: m.createdAt, joinUp: false, joinDown: false });
      } else if ((b.type === "thinking" && b.thinking?.trim()) || (b.type === "openai_reasoning" && b.summary?.trim())) {
        steps.push({ key, kind: "thinking", block: b, at: m.createdAt });
      } else if (b.type === "server_tool_use") {
        steps.push({ key, kind: "search", block: b, at: m.createdAt });
      } else if (b.type === "tool_use" && b.name === "ask_bot") {
        flush(m.createdAt);
        items.push({
          kind: "marker",
          key: `a-${key}`,
          icon: "call-out",
          before: "Asked",
          bot: b.input?.bot,
          after: b.input?.message,
          at: m.createdAt,
        });
        const r = results.get(b.id);
        if (r && !r.is_error)
          items.push({
            kind: "marker",
            key: `r-${key}`,
            icon: "call-in",
            before: "",
            bot: b.input?.bot,
            after: "answered",
            at: m.createdAt,
          });
      } else if (b.type === "tool_use") {
        steps.push({ key, kind: "tool", block: b, at: m.createdAt });
        const r = results.get(b.id);
        if (b.name === "routine_create" && r && !r.is_error) {
          flush(m.createdAt);
          items.push({
            kind: "routine",
            key: `rc-${key}`,
            name: b.input?.name ?? "Routine",
            cron: b.input?.cron ?? "",
            nextRunAt: nextRunOf(r),
          });
        }
      } else if (b.type === "compaction") {
        flush(m.createdAt);
        items.push({
          kind: "divider",
          key: `c-${key}`,
          text: "Earlier messages were summarized to keep the conversation within the model's memory.",
        });
      }
    });
  }
  flush(messages.at(-1)?.createdAt ?? 0);
  // Bubbles from the bot within five minutes of each other join up.
  for (let i = 1; i < items.length; i++) {
    const [a, b] = [items[i - 1], items[i]];
    if (a.kind === "bot" && b.kind === "bot" && b.at - a.at < 5 * 60_000) {
      a.joinDown = true;
      b.joinUp = true;
    }
  }
  return items;
}

/** The next run a routine_create result mentions, if any. */
function nextRunOf(result: any): number | null {
  const text = typeof result.content === "string" ? result.content : (result.content ?? []).map((c: any) => c.text ?? "").join(" ");
  const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/.exec(text);
  return iso ? Date.parse(iso[0]) : null;
}

/** Messages that show something (tool results show inside their tool's step). */
export function shows(m: MessageDTO): boolean {
  return (
    m.role !== "user" ||
    m.content.some(
      (b: any) => (b.type === "text" && !String(b.text).startsWith(CONTEXT_PREFIX)) || b.type === "image" || b.type === "document",
    )
  );
}
