// OpenBot's app icon ("Crew", chosen on the design canvas): three bot pictures
// together on a light tile, many bots each on its own computer. At 32 px and
// below, and in the browser tab, one violet drop with two white eyes. One
// geometry for every place it appears: the web app's mark, the favicon, the web
// app icons, the desktop, iPhone and Android icons and the tray glyph.
// scripts/app-icons.ts renders the files.

export const BRAND = {
  tile: "#f4f4f4",
  edge: "rgba(0,0,0,0.08)",
  body: "#8b5cf6",
  eye: "#ffffff",
};

/** The drop shape in a 100x100 box. */
export const DROP =
  "M89.7 61.7C89.7 63.9 89.5 66.1 89 68.3C88.5 70.4 87.8 72.5 86.8 74.5C85.9 76.5 84.7 78.3 83.4 80.1C82.1 81.8 80.6 83.3 78.9 84.7C77.3 86.1 75.6 87.3 73.7 88.4C71.9 89.4 70 90.3 68 91C66.1 91.6 64.1 92.2 62 92.5C60 92.8 58 93 55.9 93C53.9 93 51.8 92.8 49.8 92.5C47.8 92.2 45.7 91.6 43.8 91C41.8 90.3 39.9 89.4 38.1 88.4C36.2 87.4 34.5 86.2 32.8 84.8C31.1 83.5 29.5 82 28 80.3C26.5 78.7 25.1 76.9 23.7 75C22.3 73.1 21 71.1 19.7 68.9C18.3 66.7 17 64.3 15.7 61.7C14.5 59 13.2 56.2 12.3 53C11.4 49.9 10.5 46.3 10.3 42.8C10 39.2 10.1 35.3 11 31.7C11.9 28.2 13.5 24.4 15.7 21.5C17.9 18.5 20.9 15.8 24.1 14.1C27.3 12.3 31.3 11.3 34.9 11C38.6 10.7 42.6 11.3 46.1 12.3C49.6 13.2 53 14.9 55.9 16.6C58.9 18.3 61.4 20.4 63.8 22.3C66.1 24.1 68 26.1 69.9 27.9C71.8 29.7 73.4 31.4 75 33.1C76.7 34.7 78.2 36.3 79.6 38C81 39.7 82.4 41.3 83.7 43.2C84.9 45 86 46.9 86.9 48.9C87.8 50.8 88.5 53 89 55.1C89.5 57.2 89.7 59.5 89.7 61.7Z";

/** A round bot and a squircle bot, the drop's companions on the big icon (100x100 boxes). */
export const CIRCLE =
  "M91 52C91 54.7 90.7 57.5 90 60.1C89.4 62.7 88.4 65.3 87.2 67.7C86 70 84.5 72.3 82.9 74.4C81.2 76.4 79.4 78.3 77.4 80C75.4 81.7 73.3 83.2 71.1 84.5C68.9 85.8 66.6 86.9 64.2 87.8C61.9 88.7 59.4 89.5 57 90C54.5 90.5 51.9 90.9 49.4 91C46.9 91.1 44.3 91 41.7 90.7C39.2 90.3 36.6 89.7 34.2 88.8C31.7 87.9 29.3 86.8 27.1 85.4C24.8 84.1 22.7 82.4 20.8 80.6C18.9 78.8 17.2 76.7 15.7 74.5C14.3 72.3 13 69.9 12 67.5C11 65.1 10.3 62.5 9.8 59.9C9.3 57.3 9 54.6 9 52C9 49.4 9.3 46.7 9.8 44.1C10.3 41.5 11 38.9 12 36.5C13 34.1 14.3 31.7 15.7 29.5C17.2 27.3 18.9 25.2 20.8 23.4C22.7 21.6 24.8 19.9 27.1 18.6C29.3 17.2 31.7 16.1 34.2 15.2C36.6 14.3 39.2 13.7 41.7 13.3C44.3 13 46.9 12.9 49.4 13C51.9 13.1 54.5 13.5 57 14C59.4 14.5 61.9 15.3 64.2 16.2C66.6 17.1 68.9 18.2 71.1 19.5C73.3 20.8 75.4 22.3 77.4 24C79.4 25.7 81.2 27.6 82.9 29.6C84.5 31.7 86 34 87.2 36.3C88.4 38.7 89.4 41.3 90 43.9C90.7 46.5 91 49.3 91 52Z";
export const SQUIRCLE =
  "M88.1 59.7C87.5 62.2 87.1 64.7 86.5 67.3C85.9 69.8 85.3 72.5 84.5 75.2C83.6 77.9 82.8 81 81.2 83.4C79.7 85.9 77.7 88.6 75.2 90C72.8 91.5 69.5 92.1 66.6 92.4C63.6 92.6 60.5 92 57.7 91.6C55 91.3 52.4 90.6 49.9 90.1C47.3 89.6 45 89.1 42.6 88.6C40.2 88.1 37.8 87.6 35.3 87.1C32.8 86.6 30.2 86.2 27.4 85.5C24.7 84.8 21.6 84.1 19 82.7C16.5 81.4 13.6 79.5 12 77.2C10.3 74.9 9.5 71.7 9 68.8C8.5 65.9 9 62.8 9.2 60C9.5 57.1 10 54.5 10.5 51.9C10.9 49.2 11.4 46.8 11.9 44.3C12.5 41.8 12.9 39.3 13.5 36.7C14.1 34.2 14.7 31.5 15.5 28.8C16.4 26.1 17.2 23 18.8 20.6C20.3 18.1 22.3 15.4 24.8 14C27.2 12.5 30.5 11.9 33.4 11.6C36.4 11.4 39.5 12 42.3 12.4C45 12.7 47.6 13.4 50.1 13.9C52.7 14.4 55 14.9 57.4 15.4C59.8 15.9 62.2 16.4 64.7 16.9C67.2 17.4 69.8 17.8 72.6 18.5C75.3 19.2 78.4 19.9 81 21.3C83.5 22.6 86.4 24.5 88 26.8C89.7 29.1 90.5 32.3 91 35.2C91.5 38.1 91 41.2 90.8 44C90.5 46.9 90 49.5 89.5 52.1C89.1 54.8 88.6 57.2 88.1 59.7Z";

/** Where the eyes sit in the drop. */
export const FACE = { x: 53, y: 48 };

/** The three bots of the big icon: where each sits on the 100x100 tile, its shape, face and colour. */
export const CREW: { transform: string; tx: number; ty: number; k: number; d: string; face: { x: number; y: number }; color: string }[] = [
  { transform: "translate(6 18.84) scale(.462)", tx: 6, ty: 18.84, k: 0.462, d: CIRCLE, face: { x: 53, y: 47 }, color: "#f2399b" },
  { transform: "translate(47.8 16.64) scale(.462)", tx: 47.8, ty: 16.64, k: 0.462, d: SQUIRCLE, face: { x: 54, y: 47 }, color: "#f59e0b" },
  { transform: "translate(23.6 34.24) scale(.55)", tx: 23.6, ty: 34.24, k: 0.55, d: DROP, face: { x: 53, y: 48 }, color: "#8b5cf6" },
];

/** A crew bot's place on Android's 108-unit canvas: as on the round icon, scaled 0.8 into the safe circle. */
export function androidPlace(c: (typeof CREW)[number]): string {
  const f = (n: number) => Number(n.toFixed(4));
  const at = (t: number) => f(25.2 + 0.576 * t);
  return `android:translateX="${at(c.tx)}" android:translateY="${at(c.ty)}" android:scaleX="${f(0.576 * c.k)}" android:scaleY="${f(0.576 * c.k)}"`;
}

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
export function eyesSvg(size: EyeSize, fill: string, dx = 0, face = FACE): string {
  return `<g transform="translate(${face.x + dx} ${face.y})">${eyeRects(size)
    .map(
      (e) => `<rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" rx="${e.r}" fill="${fill}" transform="rotate(-10 ${e.pivot} 0)"/>`,
    )
    .join("")}</g>`;
}

/**
 * The eyes as path data in the drop's box, already rotated (for one-colour icons
 * that cut the eyes out with the even-odd rule: Android's themed icon).
 */
export function eyePaths(size: EyeSize, face = FACE): string {
  const a = (-10 * Math.PI) / 180;
  const f = (n: number) => Number(n.toFixed(3));
  return eyeRects(size)
    .map((e) => {
      const cx = e.x + e.w / 2;
      const rot = (x: number, y: number) => {
        const [px, py] = [x - e.pivot, y];
        return `${f(face.x + e.pivot + px * Math.cos(a) - py * Math.sin(a))} ${f(face.y + px * Math.sin(a) + py * Math.cos(a))}`;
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

/** The single bot's place on a 100x100 tile (the themed Android icon). */
export const ON_TILE = "translate(19 17) scale(.62)";

/** The three bots, in a 100x100 box. */
function crewSvg(): string {
  return CREW.map(
    (c) => `<g transform="${c.transform}"><path d="${c.d}" fill="${c.color}"/>${eyesSvg("normal", BRAND.eye, 0, c.face)}</g>`,
  ).join("");
}

export type IconKind =
  /** Rounded tile with the three bots (the web app's icons and its mark). */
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
      return `${open}<rect width="100" height="100" rx="22.4" fill="${BRAND.tile}"/>${edge('<rect x="0.5" y="0.5" width="99" height="99" rx="22" stroke-width="1"/>')}${crewSvg()}</svg>`;
    case "mac":
      return `${open}<defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1" stdDeviation="1.4" flood-color="#000" flood-opacity=".3"/></filter></defs><rect x="9.8" y="9.8" width="80.4" height="80.4" rx="18" fill="${BRAND.tile}" filter="url(#s)"/>${edge('<rect x="10.2" y="10.2" width="79.6" height="79.6" rx="17.6" stroke-width="0.8"/>')}<g transform="translate(9.8 9.8) scale(.804)">${crewSvg()}</g></svg>`;
    case "square":
      return `${open}<rect width="100" height="100" fill="${BRAND.tile}"/>${crewSvg()}</svg>`;
    case "rounded":
      return `${open}<rect x="4" y="4" width="92" height="92" rx="12" fill="${BRAND.tile}"/>${edge('<rect x="4.5" y="4.5" width="91" height="91" rx="11.5" stroke-width="1"/>')}<g transform="translate(4 4) scale(.92)">${crewSvg()}</g></svg>`;
    case "circle":
      return `${open}<circle cx="50" cy="50" r="50" fill="${BRAND.tile}"/><g transform="translate(10 10) scale(.8)">${crewSvg()}</g></svg>`;
    case "maskable":
      return `${open}<rect width="100" height="100" fill="${BRAND.tile}"/><g transform="translate(10 10) scale(.8)">${crewSvg()}</g></svg>`;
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
