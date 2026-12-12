// Your list of bots, from the top (the canvas's "Right-click on a bot" board): the bots that
// need you, the ones you pinned, your sections in your order, the other bots, and the ones
// you hid. A bot stands in one group only, and keeps the order it has among your bots.

import type { ApprovalDTO, BotDTO, SectionDTO, VaultRequestDTO } from "../shared/api.ts";

export interface BotGroup {
  kind: "needs" | "pinned" | "section" | "others" | "hidden";
  /** Its heading. */
  label: string;
  /** The section, for a group of that kind. */
  section?: SectionDTO;
  bots: BotDTO[];
}

/**
 * The groups of the list. `waiting` says which bots need you; `searching`: the list is cut
 * down to a name being looked for, so a section with nothing in it is left out.
 *
 * - A bot that needs you stands under "Needs you" while it waits, wherever it is kept.
 * - Hidden comes before pinned and sections: a hidden bot stands only under "Hidden bots".
 * - A pinned bot stands under "Pinned", not in its section.
 * - A group with nothing in it is not shown, except a section of yours (and "Bots", which says
 *   how to begin when there is nothing at all).
 */
export function groupBots(bots: BotDTO[], sections: SectionDTO[], waiting: (b: BotDTO) => boolean, searching = false): BotGroup[] {
  const needs = bots.filter(waiting);
  const rest = bots.filter((b) => !waiting(b));
  const hidden = rest.filter((b) => b.hidden);
  const shown = rest.filter((b) => !b.hidden);
  const pinned = shown.filter((b) => b.pinned);
  const free = shown.filter((b) => !b.pinned);
  const known = new Set(sections.map((s) => s.id));
  // A bot whose section this device does not know (yet) stands with the others.
  const others = free.filter((b) => !b.sectionId || !known.has(b.sectionId));

  const groups: BotGroup[] = [];
  if (needs.length) groups.push({ kind: "needs", label: "Needs you", bots: needs });
  if (pinned.length) groups.push({ kind: "pinned", label: "Pinned", bots: pinned });
  for (const section of sections) {
    const inIt = free.filter((b) => b.sectionId === section.id);
    if (inIt.length || !searching) groups.push({ kind: "section", label: section.name, section, bots: inIt });
  }
  if (others.length || !(groups.length || hidden.length))
    groups.push({ kind: "others", label: sections.length ? "Other bots" : "Bots", bots: others });
  if (hidden.length) groups.push({ kind: "hidden", label: "Hidden bots", bots: hidden });
  return groups;
}

/**
 * The folded sidebar's pictures, in the list's order: those that need you, then the rest.
 * Hidden bots are not among them.
 */
export function railBots(groups: BotGroup[]): [needs: BotDTO[], rest: BotDTO[]] {
  return [
    groups.filter((g) => g.kind === "needs").flatMap((g) => g.bots),
    groups.filter((g) => g.kind === "pinned" || g.kind === "section" || g.kind === "others").flatMap((g) => g.bots),
  ];
}

/** A time for a list: the clock today, the weekday this week, else the date. */
export function shortTime(at: number): string {
  const d = new Date(at);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (now.getTime() - at < 6 * 24 * 3600 * 1000) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** What a bot that needs you wants, in a few words. */
export function wantText(a: ApprovalDTO | undefined, r: VaultRequestDTO | undefined): string {
  if (r) return `Asks for ${r.name}`;
  if (!a) return "Needs you";
  if (a.title) return a.title;
  const input = a.input as Record<string, unknown>;
  if (a.group === "shell" && typeof input.command === "string") return `Wants to run ${input.command}`;
  if (a.group === "write" && typeof input.path === "string") return `Wants to change ${input.path}`;
  const upload = input.action === "file_upload" || (input.step as { do?: string } | undefined)?.do === "upload";
  if (a.group === "browser" && upload) return a.site ? `Wants to upload to ${a.site}` : "Wants to upload a file";
  if (a.group === "browser") return a.site ? `Wants to act on ${a.site}` : "Wants to use the browser";
  if (a.group === "desktop") return "Wants to use the desktop";
  if (a.group === "vault") return "Wants to use a vault item";
  if (a.group === "others") return "Someone else asked it to act";
  return "Needs you";
}

/** The chip beside a bot that needs you: what there is for you to do. */
export function chipText(a: ApprovalDTO | undefined, r: VaultRequestDTO | undefined): string {
  if (r) return "Answer";
  return a?.group === "handoff" ? "Your turn" : "Approve";
}
