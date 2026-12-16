// Bot pictures as SVG text (PLAN 160c): the same drawing for the web app (its tray and settings) and the
// phone app, which shows it as it is. The live pictures with their moods are the web app's (pictures.tsx).

import type { TrayGlyph } from "../shared/brand.ts";
import { luminance, type PictureStyle, shapeFor } from "../shared/pictures.ts";
import { type BotEyes, eyesFor } from "./picture-look.ts";
import { SOFT_PATHS } from "./picture-shapes.ts";

/** What a picture needs to know about its bot. */
export interface PictureSource {
  id?: string;
  name: string;
  color: string;
  pictureStyle?: PictureStyle;
  shape?: string;
  pictureUrl?: string | null;
}

/** The antenna character's bodies in a 100x100 box, and how far its antenna moves down. */
export const ANTENNA_BODIES: Record<string, { d: string; ant: number; round?: boolean }> = {
  round: { d: "M52 10C77 11 92 28 91 53C90 78 72 92 49 91C25 90 9 75 10 51C11 27 28 9 52 10Z", ant: 0 },
  wide: { d: "M26 24H74C87 24 96 35 96 52C96 69 86 80 72 80H28C14 80 4 69 4 52C4 35 13 24 26 24Z", ant: 14 },
  tile: { d: "M50 8C82 8 92 18 92 50C92 82 82 92 50 92C18 92 8 82 8 50C8 18 18 8 50 8Z", ant: -2 },
  gem: { d: "M50 10L86 30V70L50 90L14 70V30Z", ant: -6, round: true },
  dome: { d: "M12 58C12 30 29 14 50 14C71 14 88 30 88 58V76C88 85 82 90 73 90H27C18 90 12 85 12 76Z", ant: 4 },
};

/** Darker than this, a picture is hard to see on a dark menu bar (less than 2:1). */
const DARK = 0.1;

/**
 * A still picture as a standalone SVG document with its colours written in (no
 * stylesheet): the desktop app's tray menu and icon draw it. Uploaded pictures
 * are not covered (draw the image itself). On the `bar` (the icon itself) every
 * style has the glyph's margin and a dark one a thin light edge. `eyes` is the
 * device's choice (the store's botEyes).
 */
export function stillPictureSvg(bot: PictureSource, size: number, bar = false, eyes: BotEyes = "up"): string {
  const open = (box: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="${size}" height="${size}">`;
  const edge = (d: string, width: number) =>
    bar && luminance(bot.color) < DARK
      ? `<path d="${d}" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="${width}" stroke-linejoin="round"/>`
      : "";
  if (bot.pictureStyle === "antenna") {
    const body = ANTENNA_BODIES[shapeFor("antenna", bot.shape ?? "", bot.id ?? bot.name)] ?? ANTENNA_BODIES.round;
    const round = body.round ? ` stroke="${bot.color}" stroke-width="12" stroke-linejoin="round"` : "";
    return `${open(bar ? "0 0 100 100" : "4 4 92 92")}${edge(body.d, body.round ? 17 : 5)}<path d="${body.d}" fill="${bot.color}"${round}/><rect x="30" y="39" width="13" height="23" rx="6.5" fill="#fff"/><rect x="57" y="39" width="13" height="23" rx="6.5" fill="#fff"/></svg>`;
  }
  const shape = SOFT_PATHS[shapeFor("soft", bot.shape ?? "", bot.id ?? bot.name)] ?? SOFT_PATHS.circle;
  // Where its eyes rest and how they lean: looking up, or its own look (picture-look.ts).
  const e = eyesFor(shape, bot.id, size, eyes);
  const eye = (x: number) =>
    `<rect x="${x}" y="${-e.h / 2}" width="${e.w}" height="${e.h}" rx="${e.w / 2}" fill="#fff" transform="rotate(${e.lean} ${x + e.w / 2} 0)"/>`;
  return `${open("0 0 100 100")}${edge(shape.a, 5)}<path d="${shape.a}" fill="${bot.color}"/><g transform="translate(${shape.fx + e.dx} ${shape.fy + e.dy})">${eye(-e.gap - e.w)}${eye(e.gap)}</g></svg>`;
}

/**
 * A bot as the menu bar icon, in black on clear like the drop's glyph (shared/brand.ts):
 * its shape with the eyes cut out, its outline with filled eyes when `glyph` is "off", and
 * the eyes moved sideways for the working glance ("look-3" to "look3"). macOS tints it for
 * the bar; Windows and Linux make it white or black.
 */
export function botGlyphSvg(bot: PictureSource, glyph: TrayGlyph, size: number): string {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">`;
  const dx = glyph === "ready" || glyph === "off" ? 0 : Number(glyph.slice(4));
  let body: string;
  let round = false;
  let eyes: (fill: string) => string;
  if (bot.pictureStyle === "antenna") {
    const b = ANTENNA_BODIES[shapeFor("antenna", bot.shape ?? "", bot.id ?? bot.name)] ?? ANTENNA_BODIES.round;
    body = b.d;
    round = !!b.round;
    eyes = (fill) =>
      `<rect x="${30 + dx}" y="39" width="13" height="23" rx="6.5" fill="${fill}"/><rect x="${57 + dx}" y="39" width="13" height="23" rx="6.5" fill="${fill}"/>`;
  } else {
    const shape = SOFT_PATHS[shapeFor("soft", bot.shape ?? "", bot.id ?? bot.name)] ?? SOFT_PATHS.circle;
    body = shape.a;
    const [ew, eh] = [9.5, 19];
    const eye = (x: number, pivot: number, fill: string) =>
      `<rect x="${x}" y="${-eh / 2}" width="${ew}" height="${eh}" rx="${ew / 2}" fill="${fill}" transform="rotate(-10 ${pivot} 0)"/>`;
    eyes = (fill) =>
      `<g transform="translate(${shape.fx + dx} ${shape.fy})">${eye(-3.5 - ew, -3.5 - ew / 2, fill)}${eye(3.5, 3.5 + ew / 2, fill)}</g>`;
  }
  if (glyph === "off") {
    return `${open}<path d="${body}" fill="none" stroke="#000" stroke-width="7" stroke-linejoin="round"/>${eyes("#000")}</svg>`;
  }
  const edge = round ? ' stroke="#000" stroke-width="12" stroke-linejoin="round"' : "";
  return `${open}<defs><mask id="m"><rect width="100" height="100" fill="#fff"/>${eyes("#000")}</mask></defs><path d="${body}" fill="#000"${edge} mask="url(#m)"/></svg>`;
}
