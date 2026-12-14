// A page as a bot reads it (PLAN step 156a): Playwright's AI snapshot with each element's box, put in the
// order a person sees it. What is in the view comes first, with the lines that hold it; what lies above,
// below or beside is told by how much there is and the headings there, so the bot scrolls or finds it.
// Boxes are CSS pixels of the viewport (inside a frame, of the frame's own, offset here by the frame's box);
// the bot is never shown them. The leading agents read pages this way (gaocegege's "Browser Use and
// Computer Use", 5 Dec 2026; Cua's `semantic_v2`).

import { ownRefOf, snapshotLine } from "../shared/browser-steps.ts";

export interface Viewport {
  width: number;
  height: number;
}

/** In the view, out of it in a direction, or out of view inside a frame (scrolling the page does not show it). */
export type Place = "view" | "above" | "below" | "beside" | "frame";

export interface PlacedLine {
  /** The line as Playwright wrote it, without its box. */
  text: string;
  indent: number;
  place: Place;
  /** The line that holds it, or -1. */
  holder: number;
  /** Its bottom edge in the page's viewport, when it has a box. */
  bottom: number | null;
}

const BOX = / \[box=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\]/;
/** A line's role and quoted name: what comes before its attributes. */
const HEAD = /^\s*-\s*'?[a-z][\w-]*(?: "(?:\\.|[^"\\])*")?/;

/**
 * A line's own box, among its attributes: after its role and name, before the colon that starts its text. A name
 * or a text that holds " [box=…]" never counts.
 */
function boxOf(line: string): { m: RegExpExecArray; at: number } | null {
  const from = HEAD.exec(line)?.[0].length ?? 0;
  const rest = line.slice(from);
  const colon = rest.indexOf(":");
  const m = BOX.exec(colon >= 0 ? rest.slice(0, colon) : rest);
  return m ? { m, at: from + m.index } : null;
}

/** The line without its own box. */
function withoutBox(line: string): string {
  const b = boxOf(line);
  return b ? line.slice(0, b.at) + line.slice(b.at + b.m[0].length) : line;
}

interface Clip {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function placeOf(x: number, y: number, w: number, h: number, view: Viewport): Place {
  if (y + h <= 0) return "above";
  if (y >= view.height) return "below";
  if (x + w <= 0 || x >= view.width) return "beside";
  return "view";
}

/** Each line of a snapshot and where it lies; a line without a box (or without a size) lies where its holder does. */
export function placeLines(raw: string, view: Viewport): PlacedLine[] {
  const lines: PlacedLine[] = [];
  // The lines that hold the next one, each with the offset its frame adds and the frame's edges.
  const holders: { at: number; indent: number; dx: number; dy: number; clip: Clip | null }[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    while (holders.length && (holders[holders.length - 1] as { indent: number }).indent >= indent) holders.pop();
    const holder = holders[holders.length - 1];
    const dx = holder?.dx ?? 0;
    const dy = holder?.dy ?? 0;
    const clip = holder?.clip ?? null;
    const own = boxOf(line);
    const m = own?.m;
    const box = m ? { x: Number(m[1]) + dx, y: Number(m[2]) + dy, w: Number(m[3]), h: Number(m[4]) } : null;
    const sized = box !== null && box.w > 0 && box.h > 0;
    // Outside the frame that holds it, a line is out of view whatever the page's scroll.
    const outside = sized && box && clip && (box.x + box.w <= clip.x0 || box.x >= clip.x1 || box.y + box.h <= clip.y0 || box.y >= clip.y1);
    const place: Place = outside
      ? "frame"
      : sized && box
        ? placeOf(box.x, box.y, box.w, box.h, view)
        : holder
          ? (lines[holder.at] as PlacedLine).place
          : "view";
    // What a frame holds is placed in the frame's own viewport.
    const frame = sized && box && /^-\s*iframe\b/.test(line.trim());
    lines.push({
      text: withoutBox(line),
      indent,
      place,
      holder: holder?.at ?? -1,
      bottom: sized && box ? box.y + box.h : null,
    });
    const edges: Clip | null =
      frame && box
        ? {
            x0: Math.max(box.x, clip?.x0 ?? -Infinity),
            y0: Math.max(box.y, clip?.y0 ?? -Infinity),
            x1: Math.min(box.x + box.w, clip?.x1 ?? Infinity),
            y1: Math.min(box.y + box.h, clip?.y1 ?? Infinity),
          }
        : clip;
    holders.push({ at: lines.length - 1, indent, dx: frame && box ? box.x : dx, dy: frame && box ? box.y : dy, clip: edges });
  }
  return lines;
}

/**
 * A line without the YAML quotes Playwright puts around one whose text holds ": " (`- 'button "Pay: now" [ref=e2]'`,
 * an apostrophe in it doubled): read with them, its role, name and ref were missed.
 */
export function unquoted(line: string): string {
  const m = /^(\s*-\s*)'((?:[^']|'')*)'(:.*)?$/.exec(line);
  return m ? `${m[1]}${(m[2] as string).replace(/''/g, "'")}${m[3] ?? ""}` : line;
}

/**
 * A line's own ref written as [ref_5] (ref_f2e5 in a frame), and its pointer noise left out. What the page wrote
 * (the name, the text after the colon) stays as written, though it holds "[ref=e3]".
 */
export function refsOf(line: string): string {
  const l = withoutBox(unquoted(line));
  const own = snapshotLine(l);
  if (!own) return l;
  const attrs = own.attrs
    .replace(/\[ref=e(\d+)\]/g, "[ref_$1]")
    .replace(/\[ref=([a-z]+\d+e\d+)\]/g, "[ref_$1]")
    .replace(/ \[cursor=pointer\]/g, "");
  return l.slice(0, own.at) + attrs + l.slice(own.end);
}

const hasRef = (text: string) => /\[ref=/.test(snapshotLine(unquoted(text))?.attrs ?? "");
const headingOf = (text: string) => /^\s*-\s*'?heading "([^"]*)"/.exec(text)?.[1];

/** What lies out of view in one direction, in words: "14 more elements, about 2 screens (headings "Far", "Reviews")". */
function aside(lines: PlacedLine[], kept: boolean[], place: Place, view: Viewport): string | null {
  const out = lines.filter((l, i) => !kept[i] && l.place === place);
  const elements = out.filter((l) => hasRef(l.text)).length;
  if (elements === 0) return null;
  const headings = out
    .map((l) => headingOf(l.text))
    .filter((h): h is string => Boolean(h))
    .slice(0, 5);
  const bottom = Math.max(...out.map((l) => l.bottom ?? 0));
  const screens = place === "below" && bottom > view.height ? Math.max(0.5, Math.round(((bottom - view.height) / view.height) * 2) / 2) : 0;
  const where =
    place === "below"
      ? "Below the view"
      : place === "above"
        ? "Above the view"
        : place === "beside"
          ? "Beside the view"
          : "Out of view inside frames";
  return (
    `${where}: ${elements} more element${elements === 1 ? "" : "s"}` +
    (screens ? `, about ${screens} screen${screens === 1 ? "" : "s"}` : "") +
    (headings.length ? ` (heading${headings.length === 1 ? "" : "s"} ${headings.map((h) => JSON.stringify(h)).join(", ")})` : "") +
    "."
  );
}

/**
 * The page as the bot reads it: the lines in view with the lines that hold them, then what lies above, below
 * and beside. `interactiveOnly`: only controls, each on a line of its own. Cut at `max` characters.
 */
export function rankedSnapshot(raw: string, view: Viewport, opts: { interactiveOnly?: boolean; max: number }): string {
  const lines = placeLines(raw, view);
  const kept = lines.map((l) => l.place === "view");
  // A line in view keeps the lines that hold it, so it is read in its place.
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!kept[i]) continue;
    for (let h = (lines[i] as PlacedLine).holder; h >= 0 && !kept[h]; h = (lines[h] as PlacedLine).holder) kept[h] = true;
  }
  let body = lines
    .filter((_, i) => kept[i])
    .map((l) => refsOf(l.text))
    .filter((l) => !opts.interactiveOnly || (INTERACTIVE.test(l) && ownRefOf(l) !== null))
    .map((l) => (opts.interactiveOnly ? l.replace(/^\s*-\s*/, "") : l))
    .join("\n");
  const notes = (["above", "below", "beside", "frame"] as const)
    .map((p) => aside(lines, kept, p, view))
    .filter((n): n is string => n !== null);
  if (body.length > opts.max) body = `${body.slice(0, opts.max)}\n[Cut at ${opts.max} characters. Read a part by its ref.]`;
  const help = notes.some((n) => /^(Above|Below)/.test(n))
    ? "Scroll to see more, or find an element by name."
    : notes.length
      ? "Find an element by name, or scroll inside what holds it."
      : "";
  return [body || "(Nothing in view has accessible content.)", ...notes, help].filter(Boolean).join("\n");
}

/** Where a line of `placeLines` lies, in words for `find`: "" when in view. */
export function placeWords(place: Place): string {
  return place === "view" ? "" : place === "frame" ? " (out of view inside its frame)" : ` (${place} the view)`;
}

const INTERACTIVE =
  /^\s*-?\s*'?(button|link|textbox|searchbox|checkbox|radio|combobox|listbox|option|menuitem|menuitemcheckbox|menuitemradio|tab|slider|spinbutton|switch|treeitem)\b/;
