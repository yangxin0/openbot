// Renders OpenBot's icons from src/shared/brand.ts: the web app's icons and
// favicon, the desktop app's icons and tray glyphs, the iPhone icon and the
// Android launcher icon (adaptive and themed, as vector drawables, plus PNGs).
// Chrome draws each SVG on a canvas; the PNGs are written here (RGB when the
// icon is opaque, since the App Store refuses an icon with an alpha channel).
// Run: bun scripts/app-icons.ts  (needs Chrome; set CHROME to its path elsewhere)

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";
import { BRAND, CREW, DROP, eyePaths, type IconKind, iconSvg, TRAY_GLYPHS, trayGlyphSvg } from "../src/shared/brand.ts";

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

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes: Uint8Array): number {
  let c = -1;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** A PNG of RGBA pixels; written as RGB when every pixel is opaque. */
function png(rgba: Uint8Array, size: number): Buffer {
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) opaque = false;
  const channels = opaque ? 3 : 4;
  const raw = Buffer.alloc(size * (size * channels + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * channels + 1);
    raw[row] = 0; // no filter
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4;
      const dst = row + 1 + x * channels;
      for (let c = 0; c < channels; c++) raw[dst + c] = rgba[src + c];
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = opaque ? 2 : 6; // RGB or RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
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

// The iPhone app: a full square, iOS rounds it.
await icon("apps/ios/OpenBot/Assets.xcassets/AppIcon.appiconset/icon-1024.png", "square", 1024);

// Android: an adaptive icon (dark background, the bot in the safe zone) with a
// themed one-colour layer whose eyes are cut out, and circle PNGs as a fallback.
const RES = "apps/android/app/src/main/res";
for (const [dpi, size] of [
  ["mdpi", 48],
  ["hdpi", 72],
  ["xhdpi", 96],
  ["xxhdpi", 144],
  ["xxxhdpi", 192],
] as const) {
  await icon(`${RES}/mipmap-${dpi}/ic_launcher.png`, "circle", size);
}
// The 100-unit tile maps to the 72 dp the mask shows (of 108). The three bots sit as on the
// round icon (scaled 0.8 into the safe circle); the themed icon is the single drop.
const group = 'android:translateX="31.68" android:translateY="30.24" android:scaleX="0.4464" android:scaleY="0.4464"';
const crewGroup = (c: (typeof CREW)[number]) => {
  const f = (n: number) => Number(n.toFixed(4));
  return `    <group android:translateX="${f(25.2 + 0.576 * c.tx)}" android:translateY="${f(25.2 + 0.576 * c.ty)}" android:scaleX="${f(0.576 * c.k)}" android:scaleY="${f(0.576 * c.k)}">
        <path android:fillColor="${c.color}" android:pathData="${c.d}" />
        <path android:fillColor="${BRAND.eye}" android:pathData="${eyePaths("normal", c.face)}" />
    </group>`;
};
const vectorHead = `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by scripts/app-icons.ts from src/shared/brand.ts. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
`;
const vector = (paths: string) =>
  `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by scripts/app-icons.ts from src/shared/brand.ts. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group ${group}>
${paths}
    </group>
</vector>
`;
write(
  `${RES}/drawable/ic_launcher_foreground.xml`,
  `${vectorHead}${CREW.map(crewGroup).join("\n")}
</vector>
`,
);
write(
  `${RES}/drawable/ic_launcher_monochrome.xml`,
  vector(`        <path android:fillColor="#000000" android:fillType="evenOdd" android:pathData="${DROP}${eyePaths("normal")}" />`),
);
write(
  `${RES}/values/ic_launcher_background.xml`,
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">${BRAND.tile}</color>
</resources>
`,
);
write(
  `${RES}/mipmap-anydpi-v26/ic_launcher.xml`,
  `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
`,
);

await browser.close();
