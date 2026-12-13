// Renders OpenBot's icons from src/shared/brand.ts: the web app's icons and
// favicon, the desktop app's icons and tray glyphs, and the phone app's icon
// (the iPhone's square, Android's adaptive and themed layers).
// Chrome draws each SVG on a canvas; the PNGs are written here (RGB when the
// icon is opaque, since the App Store refuses an icon with an alpha channel).
// Run: bun scripts/app-icons.ts  (needs Chrome; set CHROME to its path elsewhere)

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";
import { BRAND, CREW, DROP, eyePaths, type IconKind, iconSvg, TRAY_GLYPHS, trayGlyphSvg } from "../src/shared/brand.ts";
import { encodePng } from "../src/shared/png.ts";

const ROOT = join(import.meta.dir, "..");
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();

/** RGBA pixels of an SVG drawn at size x size. */
async function pixels(svg: string, size: number): Promise<Uint8Array> {
  const b64 = await page.evaluate(
    async ({ svg, size }) => {
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no canvas");
      ctx.drawImage(img, 0, 0, size, size);
      const data = ctx.getImageData(0, 0, size, size).data;
      let bin = "";
      for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
      return btoa(bin);
    },
    { svg, size },
  );
  return new Uint8Array(Buffer.from(b64, "base64"));
}

/** A PNG of RGBA pixels; written as RGB when every pixel is opaque. */
function png(rgba: Uint8Array, size: number): Buffer {
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) opaque = false;
  if (!opaque) return encodePng(rgba, size, size, 4);
  const rgb = new Uint8Array(size * size * 3);
  for (let i = 0, o = 0; i < rgba.length; i += 4, o += 3) rgb.set(rgba.subarray(i, i + 3), o);
  return encodePng(rgb, size, size, 3);
}

function write(path: string, data: string | Buffer) {
  const full = join(ROOT, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
  console.log(`wrote ${path}`);
}

async function icon(path: string, kind: IconKind, size: number) {
  write(path, png(await pixels(iconSvg(kind, size), size), size));
}

// The web app (served at /icons/…).
const WEB = "src/server/assets/icons";
write(`${WEB}/icon.svg`, `${iconSvg("tile", 512)}\n`);
await icon(`${WEB}/icon-192.png`, "tile", 192);
await icon(`${WEB}/icon-512.png`, "tile", 512);
await icon(`${WEB}/maskable-512.png`, "maskable", 512);
await icon(`${WEB}/apple-touch-icon.png`, "square", 180);

// The favicon, inline in index.html so it needs no request.
const favicon = iconSvg("favicon", 32).replaceAll('"', "'");
const html = readFileSync(join(ROOT, "src/web/index.html"), "utf8").replace(
  /<link rel="icon" href="[^"]*" \/>/,
  `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(favicon)}" />`,
);
write("src/web/index.html", html);

// The desktop app's server picker shows the icon too.
const picker = readFileSync(join(ROOT, "apps/desktop/assets/picker.html"), "utf8").replace(
  /<svg class="mark"[\s\S]*?<\/svg>/,
  iconSvg("tile", 56).replace("<svg ", '<svg class="mark" aria-hidden="true" '),
);
write("apps/desktop/assets/picker.html", picker);

// The desktop app: Windows and Linux, macOS, and the tray glyphs (template images: macOS tints them).
await icon("apps/desktop/assets/icon.png", "rounded", 1024);
await icon("apps/desktop/assets/icon-mac.png", "mac", 1024);
for (const glyph of TRAY_GLYPHS) {
  write(`apps/desktop/assets/tray/${glyph}Template.png`, png(await pixels(trayGlyphSvg(glyph, 20), 20), 20));
  write(`apps/desktop/assets/tray/${glyph}Template@2x.png`, png(await pixels(trayGlyphSvg(glyph, 40), 40), 40));
}

// The phone app (apps/mobile): the iPhone's full square, and Android's adaptive layers as 1024 px pictures (Expo
// makes each size from them): the three bots in the safe zone, and the themed layer, the single drop with its eyes cut out.
const MOBILE = "apps/mobile/assets";
await icon(`${MOBILE}/icon.png`, "square", 1024);
const f4 = (n: number) => Number(n.toFixed(4));
const layer = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="1024" height="1024">${inner}</svg>`;
const crewLayer = CREW.map(
  (c) =>
    `<g transform="translate(${f4(25.2 + 0.576 * c.tx)} ${f4(25.2 + 0.576 * c.ty)}) scale(${f4(0.576 * c.k)})"><path fill="${c.color}" d="${c.d}"/><path fill="${BRAND.eye}" d="${eyePaths("normal", c.face)}"/></g>`,
).join("");
write(`${MOBILE}/android-icon-foreground.png`, png(await pixels(layer(crewLayer), 1024), 1024));
const dropLayer = `<g transform="translate(31.68 30.24) scale(.4464)"><path fill="#000" fill-rule="evenodd" d="${DROP}${eyePaths("normal")}"/></g>`;
write(`${MOBILE}/android-icon-monochrome.png`, png(await pixels(layer(dropLayer), 1024), 1024));

await browser.close();
