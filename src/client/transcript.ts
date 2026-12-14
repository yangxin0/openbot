// The transcript's logic, kept free of the store so tests can import it:
// messages become bubbles, folded steps, markers and cards.

import type { MessageDTO, RoutineDTO } from "../shared/api.ts";
import { type LinkedFile, linkedFiles } from "../shared/message-files.ts";
import type { PictureLink } from "../shared/message-pictures.ts";
import { onColor } from "../shared/pictures.ts";
import type { BotFile } from "../shared/protocol.ts";
import { isPictureType } from "../shared/sent-files.ts";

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

/** One step of a bot's work: a tool call or a thought. */
export interface Step {
  key: string;
  kind: "tool" | "thinking";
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
  | { kind: "routine"; key: string; name: string; cron: string; nextRunAt: number | null }
  /** Files the bot sent you (send_files), under its words: the pictures, then a card for each other file. */
  | { kind: "botfiles"; key: string; at: number; pictures: PictureLink[]; files: LinkedFile[] };

/** Messages to what the transcript shows: bubbles, folded steps, markers and cards. */
export function itemsOf(messages: MessageDTO[], results: Map<string, any>): Item[] {
  const items: Item[] = [];
  let steps: Step[] = [];
  let prevAt = 0;
  /** Files sent in the steps so far: they show under the bot's next words, or after the steps when none follow. */
  let sent: { key: string; files: (BotFile & { url: string })[] }[] = [];
  const give = (at: number) => {
    if (!sent.length) return;
    const all = sent.flatMap((s) => s.files);
    items.push({
      kind: "botfiles",
      key: `f-${sent[0]?.key}`,
      at,
      pictures: all
        .filter((f) => isPictureType(f.mediaType))
        .map((f) => ({ type: "url", url: f.url, media_type: f.mediaType, bytes: f.bytes, width: f.width, height: f.height })),
      files: all
        .filter((f) => !isPictureType(f.mediaType))
        .map((f) => ({ type: "url", url: f.url, media_type: f.mediaType, bytes: f.bytes, name: f.name })),
    });
    sent = [];
  };
  const flush = (end: number) => {
    if (steps.length) items.push({ kind: "steps", key: `s-${steps[0].key}`, steps, start: steps[0].at, end });
    steps = [];
    give(end);
  };
  for (const m of messages) {
    // A tool's result shows inside its tool's step.
    if (m.role === "toolResult") continue;
    if (m.role === "compaction") {
      flush(m.createdAt);
      items.push({
        kind: "divider",
        key: `c-${m.id}`,
        text: "Earlier messages were summarized to keep the conversation within the model's memory.",
      });
      continue;
    }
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
        if (steps.length) items.push({ kind: "steps", key: `s-${steps[0].key}`, steps, start: steps[0].at, end: m.createdAt });
        steps = [];
        items.push({ kind: "bot", key: `b-${key}`, text: b.text, at: m.createdAt, joinUp: false, joinDown: false });
        give(m.createdAt);
      } else if (b.type === "thinking" && b.thinking?.trim()) {
        steps.push({ key, kind: "thinking", block: b, at: m.createdAt });
      } else if (b.type === "toolCall" && b.name === "ask_bot") {
        flush(m.createdAt);
        items.push({
          kind: "marker",
          key: `a-${key}`,
          icon: "call-out",
          before: "Asked",
          bot: b.arguments?.bot,
          after: b.arguments?.message,
          at: m.createdAt,
        });
        const r = results.get(b.id);
        if (r && !r.isError)
          items.push({
            kind: "marker",
            key: `r-${key}`,
            icon: "call-in",
            before: "",
            bot: b.arguments?.bot,
            after: "answered",
            at: m.createdAt,
          });
      } else if (b.type === "toolCall") {
        steps.push({ key, kind: "tool", block: b, at: m.createdAt });
        const r = results.get(b.id);
        if (b.name === "send_files" && Array.isArray(r?.files) && r.files.length) sent.push({ key, files: r.files });
        if (b.name === "routine_create" && r && !r.isError) {
          flush(m.createdAt);
          items.push({
            kind: "routine",
            key: `rc-${key}`,
            name: b.arguments?.name ?? "Routine",
            cron: b.arguments?.cron ?? "",
            nextRunAt: nextRunOf(r),
          });
        }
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
  const text = (result.content ?? []).map((c: any) => c.text ?? "").join(" ");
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

/** "Today 9:55 PM", "Yesterday 9:55 PM", "Mon 9:55 PM", "Nov 30, 9:55 PM". */
/** What the server puts before a message you sent while the bot was working (runner.ts). */
const MIDRUN_PREFIX = "[The user sent this while you were working]\n";

/**
 * A message of yours as the apps show it: the server's note before it becomes a small label over the
 * bubble ("Sent while it was working"), and another bot's request ("[Request from Planner]") is shown
 * apart from yours (`elsewhere`), under its label.
 */
export function userWords(text: string): { label: string | null; body: string; elsewhere: boolean } {
  let label: string | null = null;
  let body = text;
  if (body.startsWith(MIDRUN_PREFIX)) {
    label = "Sent while it was working";
    body = body.slice(MIDRUN_PREFIX.length);
  }
  const request = /^\[(Request from [^\]]+)\]\n/.exec(body);
  if (request) {
    label = request[1] ?? null;
    body = body.slice(request[0].length);
  }
  return { label, body, elsewhere: !!request };
}

/** How long ago, in a few words ("5 min ago"); "never" for no time. */
export function timeAgo(ms: number | null): string {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

/** A day in a saved file's name: 2026-12-12. */
export function fileDay(ms: number): string {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, "0")).join("-");
}

export function timeLabel(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(d)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  if (days < 7) return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${d.toLocaleDateString([], { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })}, ${time}`;
}

/** A duration in a few words: "26s", "3 min", "2 h". */
export const seconds = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
};

/** Finished steps folded into one line: "4 steps in 26s", and how many of them failed (their results say so). */
export function stepsWords(steps: Step[], duration: number, results: Map<string, any>): { count: string; failed: string } {
  const failed = steps.filter((s) => results.get(s.block.id)?.isError).length;
  return {
    count: `${steps.length} ${steps.length === 1 ? "step" : "steps"}${duration > 0 ? ` in ${seconds(duration)}` : ""}`,
    failed: failed ? (failed === steps.length && failed === 1 ? "it failed" : `${failed} failed`) : "",
  };
}

/** When a routine runs: "Every day at 8:00 (Shanghai)", or "When its URL is called". */
export function routineWhen(r: Pick<RoutineDTO, "kind" | "cron" | "timezone">): string {
  return r.kind === "schedule"
    ? `${describeCron(r.cron ?? "")} (${(r.timezone ?? "").split("/").pop()?.replace(/_/g, " ")})`
    : "When its URL is called";
}

/** "Every day at 8:00", "Fridays at 9:00", "Every 15 minutes"; other schedules as written. */
export function describeCron(cron: string): string {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = f;
  const step = (v: string) => /^\*\/(\d+)$/.exec(v)?.[1];
  if (step(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") return `Every ${step(min)} minutes`;
  if (min === "0" && step(hour) && dom === "*" && mon === "*" && dow === "*") return `Every ${step(hour)} hours`;
  if (min === "0" && hour === "*" && dom === "*" && mon === "*" && dow === "*") return "Every hour";
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && mon === "*") {
    const time = `${hour}:${min.padStart(2, "0")}`;
    if (dow === "*") return `Every day at ${time}`;
    if (dow === "1-5") return `Weekdays at ${time}`;
    if (dow === "0,6" || dow === "6,0") return `Weekends at ${time}`;
    const days = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
    if (/^[0-7]$/.test(dow)) return `${days[Number(dow)]} at ${time}`;
  }
  return cron;
}
