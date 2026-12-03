// What a coding agent does in one task, as its owner sees it: each action with how it stands and
// the files it changed, taken from ACP's tool calls. Only as much as a view shows.

import { relative, sep } from "node:path";
import type { AgentStep } from "../shared/protocol.ts";

export const MAX_STEPS = 200;
const MAX_TITLE = 300;
const MAX_REPLY = 8000;
/** Steps that come together are told together. */
const TELL_MS = 250;
/** More lines than this are not compared one by one. */
const MAX_LINES = 1500;

interface Update {
  toolCallId: string;
  title?: string | null;
  kind?: string | null;
  status?: string | null;
  content?: unknown[] | null;
  locations?: { path: string }[] | null;
}

/** How many lines a change added and removed. */
export function lineChanges(before: string | null | undefined, after: string): { added: number; removed: number } {
  const split = (s: string) => (s === "" ? [] : s.replace(/\n$/, "").split("\n"));
  let a = split(before ?? "");
  let b = split(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  a = a.slice(start, a.length - end);
  b = b.slice(start, b.length - end);
  if (a.length === 0 || b.length === 0 || a.length > MAX_LINES || b.length > MAX_LINES) return { added: b.length, removed: a.length };
  // The longest common lines (one row at a time); what is not common was added or removed.
  let row = new Array<number>(b.length + 1).fill(0);
  for (const line of a) {
    const next = [0];
    for (let j = 1; j <= b.length; j++) next[j] = line === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]);
    row = next;
  }
  const common = row[b.length];
  return { added: b.length - common, removed: a.length - common };
}

export class Steps {
  private steps = new Map<string, AgentStep>();
  private reply = "";
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private workspace: string,
    private tell: (steps: AgentStep[], reply: string) => void,
  ) {}

  call(u: Update) {
    // Thoughts are not something it did.
    if (u.kind === "think") return;
    const step: AgentStep = this.steps.get(u.toolCallId) ?? { id: u.toolCallId, title: "", kind: "other", status: "running" };
    if (u.title) step.title = u.title.slice(0, MAX_TITLE);
    if (u.kind) step.kind = u.kind.slice(0, 20);
    if (u.status === "completed") step.status = "done";
    else if (u.status === "failed") step.status = "failed";
    const path = u.locations?.[0]?.path;
    if (path) step.path = this.short(path);
    for (const c of u.content ?? []) {
      const d = c as { type?: unknown; path?: unknown; oldText?: unknown; newText?: unknown };
      if (d?.type !== "diff" || typeof d.path !== "string" || typeof d.newText !== "string") continue;
      const file = { path: this.short(d.path), ...lineChanges(typeof d.oldText === "string" ? d.oldText : null, d.newText) };
      step.files = [...(step.files ?? []).filter((f) => f.path !== file.path), file].slice(0, 50);
    }
    this.steps.set(u.toolCallId, step);
    if (this.steps.size > MAX_STEPS) this.steps.delete(this.steps.keys().next().value as string);
    this.later();
  }

  /** The agent wrote a file through us: part of the step it is at, unless that step shows its changes itself. */
  wrote(path: string, before: string | null, after: string) {
    const step = [...this.steps.values()].findLast((s) => s.status === "running" && s.kind === "edit");
    const name = this.short(path);
    if (!step || step.files?.some((f) => f.path === name)) return;
    step.files = [...(step.files ?? []), { path: name, ...lineChanges(before, after) }].slice(0, 50);
    this.later();
  }

  say(text: string) {
    this.reply += text;
  }

  /** The turn ended: what is left of it is told now. */
  end() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.now();
  }

  private later() {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.now();
    }, TELL_MS);
  }

  private now() {
    this.tell(
      [...this.steps.values()].map((s) => ({ ...s })),
      this.reply.trim().slice(-MAX_REPLY),
    );
  }

  /** A path as the task sees it: inside the working folder without it. */
  private short(path: string): string {
    const rel = relative(this.workspace, path);
    return (rel && rel !== ".." && !rel.startsWith(`..${sep}`) ? rel : path).slice(0, MAX_TITLE);
  }
}
