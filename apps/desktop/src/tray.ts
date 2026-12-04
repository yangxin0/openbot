// The tray (menu bar) icon and what the page tells it. The glyph is the bot
// shape in one colour with its eyes cut out (assets/tray, made by
// scripts/app-icons.ts): macOS tints the template images itself; Windows and
// Linux get it white or black for the taskbar, with an amber dot when something
// needs you. The bot you chose as the icon replaces the drop, drawn the same way by
// the page. A bot's new message puts its picture, in colour, in the glyph's place.
// No Electron here, so it can be tested with bun.

/** Glyph files: ready (filled), off (an outline: bots cannot use this computer), and the eyes' glance. */
export type TrayGlyph = "ready" | "off" | "look-3" | "look-2" | "look2" | "look3";
export const TRAY_GLYPHS: TrayGlyph[] = ["ready", "off", "look-3", "look-2", "look2", "look3"];

/** A working bot: the eyes glance side to side, one frame every FRAME_MS. */
export const LOOK_FRAMES: TrayGlyph[] = ["ready", "look2", "look3", "look2", "ready", "look-2", "look-3", "look-2"];
export const FRAME_MS = 200;

/** Which glyph to show: off beats working, and working moves only when motion is welcome. */
export function glyphOf(state: { computerOn: boolean; working: boolean; still: boolean }, frame: number): TrayGlyph {
  if (!state.computerOn) return "off";
  if (!state.working || state.still) return "ready";
  return LOOK_FRAMES[frame % LOOK_FRAMES.length];
}

/**
 * Recolours a premultiplied BGRA bitmap (a template image) to one colour,
 * keeping its alpha: white for dark taskbars, black for light ones.
 */
export function tint(bitmap: Uint8Array, rgb: readonly [number, number, number]): Uint8Array {
  const out = new Uint8Array(bitmap.length);
  for (let i = 0; i < bitmap.length; i += 4) {
    const a = bitmap[i + 3];
    out[i] = Math.round((rgb[2] * a) / 255);
    out[i + 1] = Math.round((rgb[1] * a) / 255);
    out[i + 2] = Math.round((rgb[0] * a) / 255);
    out[i + 3] = a;
  }
  return out;
}

export const AMBER: readonly [number, number, number] = [0xf2, 0xa9, 0x3b];

/** Adds a small amber dot at the top right of a premultiplied BGRA bitmap, with a clear ring around it. */
export function addDot(bitmap: Uint8Array, width: number, height: number, rgb = AMBER): Uint8Array {
  const out = new Uint8Array(bitmap);
  const r = width * 0.2;
  const gap = width * 0.08;
  const cx = width - r - 0.5;
  const cy = r + 0.5;
  const cover = (d: number, radius: number) => Math.min(1, Math.max(0, radius + 0.5 - d));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const ring = cover(d, r + gap);
      if (ring === 0) continue;
      const i = (y * width + x) * 4;
      // Clear the ring, then draw the dot over what is left (source over, premultiplied).
      const keep = 1 - ring;
      const dot = cover(d, r);
      out[i] = Math.round(rgb[2] * dot + out[i] * keep * (1 - dot));
      out[i + 1] = Math.round(rgb[1] * dot + out[i + 1] * keep * (1 - dot));
      out[i + 2] = Math.round(rgb[0] * dot + out[i + 2] * keep * (1 - dot));
      out[i + 3] = Math.round(255 * dot + out[i + 3] * keep * (1 - dot));
    }
  }
  return out;
}

export interface TrayBot {
  id: string;
  name: string;
  what: string;
  /** A small PNG of the bot's picture (a data URL; with an amber dot when it needs you), or null. */
  icon: string | null;
  /** It waits for you (an approval or a secret). */
  needs: boolean;
}

export interface TraySummary {
  /** The bot you chose as the icon: a PNG per glyph, in black on clear; null for the drop. */
  glyph: Record<TrayGlyph, string> | null;
  /** The bot with the newest message you have not read; its picture is the icon. */
  message: TrayBot | null;
  /** The menu's bots: those that need you first, then new messages, then the rest. */
  recent: TrayBot[];
  needs: TrayBot[];
  working: TrayBot[];
  here: string[];
}

export const EMPTY_SUMMARY: TraySummary = { glyph: null, message: null, recent: [], needs: [], working: [], here: [] };
/** A picture in the icon's place has exactly the glyph's size, in pixels (20 points at 2x). */
export const PICTURE_SIZE = 40;
const ICON_PREFIX = "data:image/png;base64,";
const MAX_ICON = 24_000;

const png = (v: unknown) => (typeof v === "string" && v.startsWith(ICON_PREFIX) && v.length <= MAX_ICON ? v : null);
const str = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");

function bot(v: unknown, needs?: boolean): TrayBot | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const id = str(o.id, 64);
  const name = str(o.name, 60);
  if (!/^[\w-]+$/.test(id) || !name) return null;
  return { id, name, what: str(o.what, 80), icon: png(o.icon), needs: needs ?? o.needs === true };
}

/** The chosen bot's glyphs: all of them, or none (then the drop shows). */
function glyphs(v: unknown): Record<TrayGlyph, string> | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const out = {} as Record<TrayGlyph, string>;
  for (const g of TRAY_GLYPHS) {
    const p = png(o[g]);
    if (!p) return null;
    out[g] = p;
  }
  return out;
}

/** What the page sent, checked: at most 8 bots in each list, short plain text, small PNG pictures, all six glyphs or none. */
export function parseSummary(raw: unknown): TraySummary {
  if (!raw || typeof raw !== "object") return EMPTY_SUMMARY;
  const o = raw as Record<string, unknown>;
  const list = (v: unknown, needs?: boolean) =>
    Array.isArray(v)
      ? v
          .slice(0, 8)
          .map((x) => bot(x, needs))
          .filter((b): b is TrayBot => !!b)
      : [];
  const here = Array.isArray(o.here)
    ? o.here
        .slice(0, 20)
        .map((n) => str(n, 60))
        .filter(Boolean)
    : [];
  const needs = list(o.needs, true);
  const working = list(o.working, false);
  // An older server sends only who needs you and who works.
  const recent = Array.isArray(o.recent)
    ? list(o.recent)
    : [...needs, ...working.filter((w) => !needs.some((n) => n.id === w.id))].slice(0, 8);
  return { glyph: glyphs(o.glyph), message: bot(o.message, false), recent, needs, working, here };
}

/** "Writer", "Writer and Scout", "Writer, Scout and 2 more". */
export function namesText(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}
