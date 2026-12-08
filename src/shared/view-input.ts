// An owner's mouse and keyboard while they are in control of a bot's browser (the canvas's
// "Watching a bot work" and "Live view as video" boards). They travel with the video, straight
// from the owner's device to the computer, so the computer checks them itself (`sizedInput`);
// the server never sees them.

/**
 * Sent as it happens, so the other screen can be used like one's own: where the pointer is
 * (`move`), each press (`down`) and release (`up`) of a button, with `count` 2 for the second
 * press of a double click and `mods` for Shift, Control, Alt or Meta held with it. `click` is a
 * whole press and release in one (a tap).
 */
export type ViewInput =
  | { kind: "click"; x: number; y: number; button?: "left" | "right"; count?: number }
  | { kind: "down"; x: number; y: number; button?: "left" | "right"; count?: number; mods?: string[] }
  | { kind: "up"; x: number; y: number; button?: "left" | "right"; count?: number }
  | { kind: "move"; x: number; y: number }
  | { kind: "scroll"; x: number; y: number; dx: number; dy: number }
  | { kind: "type"; text: string }
  | { kind: "key"; key: string };

/**
 * The two channels of a browser view's connection that carry input. Where the pointer is may be
 * lost on the way (the next place is already coming); everything else arrives, and in order.
 */
export const POINTER_CHANNEL = "openbot.pointer";
export const KEYS_CHANNEL = "openbot.keys";

/** One message on a channel is never longer than this. */
export const MAX_INPUT_CHARS = 10_000;

const MODS = ["Control", "Meta", "Alt", "Shift"];
const KEY = /^(?:(?:Control|Meta|Alt|Shift)\+){0,4}(?:[A-Za-z][A-Za-z0-9]{1,20}|[\x21-\x7e])$/;

/** Checks input before it is applied: known kinds, numbers that are numbers, bounded text. */
export function cleanInput(raw: unknown): ViewInput | null {
  const n = (v: unknown, max = 20_000) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max ? v : null);
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  switch (r.kind) {
    case "click":
    case "down":
    case "up":
    case "move": {
      const x = n(r.x);
      const y = n(r.y);
      if (x === null || y === null || x < 0 || y < 0) return null;
      if (r.kind === "move") return { kind: "move", x, y };
      const button = r.button === "right" ? "right" : "left";
      // The second press of a double click (or the third of a triple) says so.
      const count = r.count === 2 || r.count === 3 ? { count: r.count } : {};
      if (r.kind !== "down") return { kind: r.kind, x, y, button, ...count };
      const held = Array.isArray(r.mods) ? r.mods : [];
      const mods = MODS.filter((m) => held.includes(m));
      return { kind: "down", x, y, button, ...count, ...(mods.length ? { mods } : {}) };
    }
    case "scroll": {
      const [x, y, dx, dy] = [n(r.x), n(r.y), n(r.dx, 5000), n(r.dy, 5000)];
      if (x === null || y === null || x < 0 || y < 0 || dx === null || dy === null) return null;
      return { kind: "scroll", x, y, dx, dy };
    }
    case "type":
      return typeof r.text === "string" && r.text.length > 0 && r.text.length <= 2000 ? { kind: "type", text: r.text } : null;
    case "key":
      // Modifiers, then one key: a named one (Enter, ArrowUp, F5) or one printable character,
      // so shortcuts with punctuation (Control+/, Meta+=) pass too.
      return typeof r.key === "string" && KEY.test(r.key) ? { kind: "key", key: r.key } : null;
    default:
      return null;
  }
}

/**
 * What a view writes on a channel: the input, and the size of the picture its place counts in
 * (a video may arrive smaller than the page it shows).
 */
export function withSize(input: ViewInput, size: { width: number; height: number }): string {
  return JSON.stringify({ ...input, w: size.width, h: size.height });
}

export interface Size {
  width: number;
  height: number;
}

/**
 * What arrived on a channel, checked, as it was said: its place still counted in the picture
 * it was pointed at, with that picture's size (`of`; null for what has no place). Null for
 * anything that is not input.
 */
export function saidInput(text: string): { input: ViewInput; of: Size | null } | null {
  if (text.length > MAX_INPUT_CHARS) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const input = cleanInput(raw);
  if (!input) return null;
  if (!("x" in input)) return { input, of: null };
  const { w, h } = raw as { w?: unknown; h?: unknown };
  if (typeof w !== "number" || typeof h !== "number" || !(w >= 1) || !(h >= 1) || w > 20_000 || h > 20_000) return null;
  return { input, of: { width: w, height: h } };
}

/** A place in a picture of one size is that place on a page, or a screen, of another. */
export function placed(input: ViewInput, of: Size | null, page: Size): ViewInput {
  if (!of || !("x" in input)) return input;
  const at = (v: number, from: number, to: number) => Math.min(to, Math.max(0, Math.round((v * to) / from)));
  return { ...input, x: at(input.x, of.width, page.width), y: at(input.y, of.height, page.height) };
}

/**
 * What arrived on a channel, checked, with its place counted in the page's own size; null for
 * anything that is not input.
 */
export function sizedInput(text: string, page: Size): ViewInput | null {
  const said = saidInput(text);
  return said ? placed(said.input, said.of, page) : null;
}

/** What the computer's end writes back on the keys channel: a picture of this view is in the video now. */
export function picturedView(text: unknown): string | null {
  if (typeof text !== "string" || text.length > 200) return null;
  try {
    const said = JSON.parse(text) as { pictured?: unknown };
    return typeof said?.pictured === "string" ? said.pictured : null;
  } catch {
    return null;
  }
}
