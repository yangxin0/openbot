// What a bot's browser script did, action by action: kept with its result (details.browser), sent while it
// runs (tool.progress), and asked about in an approval card. Its words: browser-words.ts.

/** What one action of a script does (the script's function it came from). */
export type BrowserDo =
  | "navigate"
  | "snapshot"
  | "find"
  | "text"
  | "screenshot"
  | "click"
  | "hover"
  | "type"
  | "select"
  | "press"
  | "scroll"
  | "drag"
  | "upload"
  | "wait"
  | "waitFor"
  | "dialog"
  | "tabs"
  | "newTab"
  | "switchTab"
  | "closeTab"
  | "download";

/** An element as the bot read it (kind and label are the page's words), or a point in its picture. */
export interface BrowserTarget {
  ref?: string;
  role?: string;
  name?: string;
  x?: number;
  y?: number;
}

/** Why an action could not reach its element (the computer's own checks); "changed": not the element allowed. */
export type BrowserWhy = "covered" | "disabled" | "hidden" | "moving" | "gone" | "outside" | "slow" | "changed";

export interface BrowserStep {
  do: BrowserDo;
  /** The site of the page it was done on. */
  site?: string | null;
  target?: BrowserTarget;
  /** Typed text (a vault placeholder stays one), a looked-for text, a prompt's answer, a file's name. */
  text?: string;
  value?: string | boolean;
  url?: string;
  keys?: string;
  direction?: string;
  files?: string[];
  accept?: boolean;
  /** What the page asked (dialog). */
  asks?: string;
  /** A tab's id, or its title when known. */
  tab?: string;
  seconds?: number;
  button?: "left" | "right" | "middle";
  count?: number;
  /** waitFor: whether the text showed. */
  seen?: boolean;
  /** Why it could not happen: the computer's words, and its kind when it is one of the known ones. */
  error?: string;
  why?: BrowserWhy;
}

/** A script's record: its actions in order, where, and what stopped it. (The page after is a part of its result.) */
export interface BrowserNote {
  site: string | null;
  steps: BrowserStep[];
  /** The last step is running now (while the script runs only). */
  running?: boolean;
  /** What the page asked when it stopped the script. */
  asks?: string;
}

/** One change to a running script's record, as the apps are told it: a step, or what the page asked. */
export type BrowserChange = { index: number; step: BrowserStep; running: boolean } | { asks: string };

/** A record with a change in it. */
export function withChange(note: BrowserNote | undefined, change: BrowserChange): BrowserNote {
  const next: BrowserNote = { site: note?.site ?? null, steps: [...(note?.steps ?? [])], ...(note?.asks ? { asks: note.asks } : {}) };
  if ("asks" in change) return { ...next, running: false, asks: change.asks };
  next.steps[change.index] = change.step;
  next.site = change.step.site ?? next.site;
  next.running = change.running;
  return next;
}

const WHYS = new Set<string>(["covered", "disabled", "hidden", "moving", "gone", "outside", "slow", "changed"]);

/**
 * What a page wrote (a control's label, a dialog's question), made fit to stand inside OpenBot's words: one
 * line, no control or direction marks, its quote marks plain, and short. A page cannot end the quote it is in.
 */
export function cleanLabel(text: string, max = 80): string {
  const one = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is taken out
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ")
    .replace(/["“”„‟«»]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export function isBrowserWhy(v: unknown): v is BrowserWhy {
  return typeof v === "string" && WHYS.has(v);
}
