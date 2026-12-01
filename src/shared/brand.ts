// OpenBot's app icon ("Night"): a violet bot picture, the soft drop shape with
// two white eyes, on a dark tile. One geometry for every place it appears: the
// web app's mark, the favicon, the web app icons, the desktop, iPhone and
// Android icons and the tray glyph. scripts/app-icons.ts renders the files.

export const BRAND = {
  tile: "#202020",
  edge: "rgba(255,255,255,0.08)",
  body: "#8b5cf6",
  eye: "#ffffff",
};

/** The drop shape in a 100x100 box. */
export const DROP =
  "M89.7 61.7C89.7 63.9 89.5 66.1 89 68.3C88.5 70.4 87.8 72.5 86.8 74.5C85.9 76.5 84.7 78.3 83.4 80.1C82.1 81.8 80.6 83.3 78.9 84.7C77.3 86.1 75.6 87.3 73.7 88.4C71.9 89.4 70 90.3 68 91C66.1 91.6 64.1 92.2 62 92.5C60 92.8 58 93 55.9 93C53.9 93 51.8 92.8 49.8 92.5C47.8 92.2 45.7 91.6 43.8 91C41.8 90.3 39.9 89.4 38.1 88.4C36.2 87.4 34.5 86.2 32.8 84.8C31.1 83.5 29.5 82 28 80.3C26.5 78.7 25.1 76.9 23.7 75C22.3 73.1 21 71.1 19.7 68.9C18.3 66.7 17 64.3 15.7 61.7C14.5 59 13.2 56.2 12.3 53C11.4 49.9 10.5 46.3 10.3 42.8C10 39.2 10.1 35.3 11 31.7C11.9 28.2 13.5 24.4 15.7 21.5C17.9 18.5 20.9 15.8 24.1 14.1C27.3 12.3 31.3 11.3 34.9 11C38.6 10.7 42.6 11.3 46.1 12.3C49.6 13.2 53 14.9 55.9 16.6C58.9 18.3 61.4 20.4 63.8 22.3C66.1 24.1 68 26.1 69.9 27.9C71.8 29.7 73.4 31.4 75 33.1C76.7 34.7 78.2 36.3 79.6 38C81 39.7 82.4 41.3 83.7 43.2C84.9 45 86 46.9 86.9 48.9C87.8 50.8 88.5 53 89 55.1C89.5 57.2 89.7 59.5 89.7 61.7Z";

/** Where the eyes sit in the drop. */
export const FACE = { x: 53, y: 48 };

/** Eye sizes: the app icon's, bigger at 32 px, biggest for the favicon and the tray. */
export const EYES = {
  normal: { w: 7.5, h: 16, gap: 3.5 },
  big: { w: 9, h: 18, gap: 3 },
  biggest: { w: 10, h: 20, gap: 3 },
} as const;
export type EyeSize = keyof typeof EYES;

/** The two eyes as rotated rounded rectangles around the face's centre (x, y offsets in the drop's box). */
export function eyeRects(size: EyeSize): { x: number; y: number; w: number; h: number; r: number; pivot: number }[] {
  const { w, h, gap } = EYES[size];
  return [
    { x: -gap - w, y: -h / 2, w, h, r: w / 2, pivot: -gap - w / 2 },
    { x: gap, y: -h / 2, w, h, r: w / 2, pivot: gap + w / 2 },
  ];
}

/** The eyes as SVG, at the face (dx moves them sideways: the tray's glance). */
export function eyesSvg(size: EyeSize, fill: string, dx = 0): string {
  return `<g transform="translate(${FACE.x + dx} ${FACE.y})">${eyeRects(size)
    .map(
      (e) => `<rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" rx="${e.r}" fill="${fill}" transform="rotate(-10 ${e.pivot} 0)"/>`,
    )
    .join("")}</g>`;
}

/**
 * The eyes as path data in the drop's box, already rotated (for one-colour icons
 * that cut the eyes out with the even-odd rule: Android's themed icon).
 */
export function eyePaths(size: EyeSize): string {
  const a = (-10 * Math.PI) / 180;
  const f = (n: number) => Number(n.toFixed(3));
  return eyeRects(size)
    .map((e) => {
      const cx = e.x + e.w / 2;
      const rot = (x: number, y: number) => {
        const [px, py] = [x - e.pivot, y];
        return `${f(FACE.x + e.pivot + px * Math.cos(a) - py * Math.sin(a))} ${f(FACE.y + px * Math.sin(a) + py * Math.cos(a))}`;
      };
      const top = e.y + e.r;
      const bottom = e.y + e.h - e.r;
      const arc = `A${e.r} ${e.r} 0 0 1`;
      return `M${rot(cx - e.r, top)}${arc} ${rot(cx + e.r, top)}L${rot(cx + e.r, bottom)}${arc} ${rot(cx - e.r, bottom)}Z`;
    })
    .join("");
}

/** The bot (drop and eyes) placed by an SVG transform. */
function botSvg(transform: string, eyes: EyeSize = "normal"): string {
  return `<g transform="${transform}"><path d="${DROP}" fill="${BRAND.body}"/>${eyesSvg(eyes, BRAND.eye)}</g>`;
}

/** The bot's place on a 100x100 tile. */
export const ON_TILE = "translate(19 17) scale(.62)";

export type IconKind =
  /** Rounded tile (the web app's icons and its mark). */
  | "tile"
  /** macOS: a smaller rounded tile with the system's margin and a soft shadow. */
  | "mac"
  /** iPhone and apple-touch-icon: a full square; the system rounds it. */
  | "square"
  /** Windows and Linux: a lightly rounded square. */
  | "rounded"
  /** Android before adaptive icons: a circle. */
  | "circle"
  /** The web app's maskable icon: full bleed, the bot inside the safe zone. */
  | "maskable"
  /** 32 px and below: one shape with bigger eyes on the tile. */
  | "small"
  /** The browser tab: no tile, biggest eyes. */
  | "favicon";

/** One app icon as an SVG document (100x100 view box, drawn at `size` px). */
export function iconSvg(kind: IconKind, size: number): string {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">`;
  const edge = (shape: string) => shape.replace("<rect ", `<rect fill="none" stroke="${BRAND.edge}" `);
  switch (kind) {
    case "tile":
      return `${open}<rect width="100" height="100" rx="22.4" fill="${BRAND.tile}"/>${edge('<rect x="0.5" y="0.5" width="99" height="99" rx="22" stroke-width="1"/>')}${botSvg(ON_TILE)}</svg>`;
    case "mac":
      return `${open}<defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1" stdDeviation="1.4" flood-color="#000" flood-opacity=".3"/></filter></defs><rect x="9.8" y="9.8" width="80.4" height="80.4" rx="18" fill="${BRAND.tile}" filter="url(#s)"/>${edge('<rect x="10.2" y="10.2" width="79.6" height="79.6" rx="17.6" stroke-width="0.8"/>')}<g transform="translate(9.8 9.8) scale(.804)">${botSvg(ON_TILE)}</g></svg>`;
    case "square":
      return `${open}<rect width="100" height="100" fill="${BRAND.tile}"/>${botSvg(ON_TILE)}</svg>`;
    case "rounded":
      return `${open}<rect x="4" y="4" width="92" height="92" rx="12" fill="${BRAND.tile}"/>${edge('<rect x="4.5" y="4.5" width="91" height="91" rx="11.5" stroke-width="1"/>')}<g transform="translate(4 4) scale(.92)">${botSvg(ON_TILE)}</g></svg>`;
    case "circle":
      return `${open}<circle cx="50" cy="50" r="50" fill="${BRAND.tile}"/><g transform="translate(10 10) scale(.8)">${botSvg(ON_TILE)}</g></svg>`;
    case "maskable":
      return `${open}<rect width="100" height="100" fill="${BRAND.tile}"/><g transform="translate(10 10) scale(.8)">${botSvg(ON_TILE)}</g></svg>`;
    case "small":
      return `${open}<rect width="100" height="100" rx="22.4" fill="${BRAND.tile}"/>${botSvg("translate(12 10) scale(.76)", "big")}</svg>`;
    case "favicon":
      return `${open}<path d="${DROP}" fill="${BRAND.body}"/>${eyesSvg("biggest", BRAND.eye)}</svg>`;
  }
}

/** Tray glyph states: ready (filled), off (an outline: bots cannot use this computer), and the working glance. */
export type TrayGlyph = "ready" | "off" | "look-3" | "look-2" | "look2" | "look3";
export const TRAY_GLYPHS: TrayGlyph[] = ["ready", "off", "look-3", "look-2", "look2", "look3"];

/** The tray glyph in black on transparent: the shape with its eyes cut out, or its outline with filled eyes. */
export function trayGlyphSvg(glyph: TrayGlyph, size: number): string {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">`;
  if (glyph === "off") {
    return `${open}<path d="${DROP}" fill="none" stroke="#000" stroke-width="7"/>${eyesSvg("biggest", "#000")}</svg>`;
  }
  const dx = glyph === "ready" ? 0 : Number(glyph.slice(4));
  return `${open}<defs><mask id="m"><rect width="100" height="100" fill="#fff"/>${eyesSvg("biggest", "#000", dx)}</mask></defs><path d="${DROP}" fill="#000" mask="url(#m)"/></svg>`;
}
