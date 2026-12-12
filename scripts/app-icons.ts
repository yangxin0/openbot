// Renders OpenBot's icons from src/shared/brand.ts: the web app's icons and
// favicon, the desktop app's icons and tray glyphs, the iPhone icon and the
// Android launcher icon (adaptive and themed, as vector drawables, plus PNGs).
// Chrome draws each SVG on a canvas; the PNGs are written here (RGB when the
// icon is opaque, since the App Store refuses an icon with an alpha channel).
// Run: bun scripts/app-icons.ts  (needs Chrome; set CHROME to its path elsewhere)

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";
import { androidPlace, BRAND, CREW, DROP, eyePaths, type IconKind, iconSvg, TRAY_GLYPHS, trayGlyphSvg } from "../src/shared/brand.ts";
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
const crewGroup = (c: (typeof CREW)[number]) =>
  `    <group ${androidPlace(c)}>
        <path android:fillColor="${c.color}" android:pathData="${c.d}" />
        <path android:fillColor="${BRAND.eye}" android:pathData="${eyePaths("normal", c.face)}" />
    </group>`;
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

// The phone app (apps/mobile, PLAN 160): the iPhone's full square, and Android's adaptive layers as
// 1024 px pictures (Expo makes each size from them), drawn as the web-view shell's vectors above.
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
