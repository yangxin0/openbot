// A bot's picture: one of two drawn styles (soft shapes or the antenna
// character), or a picture its owner uploaded. Shared by the server (which
// checks what the web app sends) and the web app (which draws them).

import type { PictureType } from "./protocol.ts";

/** Soft shapes: one flat outline with two white eyes, its body slowly morphing. */
export const SOFT_SHAPES = [
  "circle",
  "pebble",
  "squircle",
  "diamond",
  "cloud",
  "star",
  "drop",
  "bean",
  "triangle",
  "flower",
  "sun",
  "blob",
] as const;
/** The antenna character: a body, white capsule eyes and an antenna light. */
export const ANTENNA_SHAPES = ["round", "wide", "tile", "gem", "dome"] as const;
export const PICTURE_STYLES = ["soft", "antenna", "image"] as const;

export type SoftShape = (typeof SOFT_SHAPES)[number];
export type AntennaShape = (typeof ANTENNA_SHAPES)[number];
export type PictureStyle = (typeof PICTURE_STYLES)[number];

/** The twelve colours of the picker (any #rrggbb also works). */
export const PICTURE_COLORS = [
  { name: "Graphite", hex: "#3d3d3d" },
  { name: "Brown", hex: "#a0663a" },
  { name: "Red", hex: "#f0383e" },
  { name: "Orange", hex: "#ff6a1a" },
  { name: "Amber", hex: "#f59e0b" },
  { name: "Yellow", hex: "#ffc800" },
  { name: "Green", hex: "#1fbf6a" },
  { name: "Teal", hex: "#14b8a6" },
  { name: "Blue", hex: "#2f80ff" },
  { name: "Violet", hex: "#8b5cf6" },
  { name: "Pink", hex: "#f2399b" },
  { name: "Grey", hex: "#9a9a9a" },
] as const;

/** How light a colour is (0 black, 1 white). */
export function luminance(hex: string): number {
  const n = Number.parseInt(hex.replace("#", ""), 16);
  if (Number.isNaN(n)) return 0.5;
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Dark text on light colors (yellow, lime), white on the rest. */
export function onColor(hex: string): string {
  return luminance(hex) > 0.4 ? "#1a2130" : "#fff";
}

/** A stable number from a bot's id, so its default picture never changes. */
export function seedOf(id: string): number {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

/** The colour a new bot gets, picked from its id. */
export function defaultColor(id: string): string {
  return PICTURE_COLORS[seedOf(id) % PICTURE_COLORS.length].hex;
}

/** Whether a shape belongs to a style ("" means: picked from the bot's id). */
export function shapeFits(style: PictureStyle, shape: string): boolean {
  if (shape === "") return true;
  if (style === "antenna") return (ANTENNA_SHAPES as readonly string[]).includes(shape);
  return (SOFT_SHAPES as readonly string[]).includes(shape);
}

/**
 * The shape to draw for a style. A stored shape that does not fit (empty, or a
 * value from an older design) falls back to one picked from the bot's id.
 */
export function shapeFor(style: PictureStyle, shape: string, id: string): string {
  const list: readonly string[] = style === "antenna" ? ANTENNA_SHAPES : SOFT_SHAPES;
  return list.includes(shape) ? shape : list[seedOf(id) % list.length];
}

/** Uploaded pictures: these types, at most this size. */
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const PICTURE_MAX_BYTES = 1024 * 1024;

/** Checks the first bytes, so a file named .png really is one. */
export function pictureTypeOf(bytes: Uint8Array): (typeof PICTURE_TYPES)[number] | null {
  const at = (i: number, ...b: number[]) => b.every((v, k) => bytes[i + k] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

/** What a tool result's picture really is, by its first bytes (a GIF too): its name can say otherwise. */
export function resultPictureTypeOf(bytes: Uint8Array): PictureType | null {
  return pictureTypeOf(bytes) ?? (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 ? "image/gif" : null);
}
