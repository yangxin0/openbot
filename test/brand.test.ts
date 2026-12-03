// The app icon's files come from src/shared/brand.ts (bun scripts/app-icons.ts);
// these checks fail when the geometry changes and the files were not made again.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { androidPlace, CREW, DROP, eyePaths, iconSvg, TRAY_GLYPHS } from "../src/shared/brand.ts";
import { pageTitle } from "../src/web/title.ts";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("the app icon", () => {
  test("the favicon, the web app's icon and Android's vector icons are up to date", () => {
    const href = /<link rel="icon" href="data:image\/svg\+xml,([^"]*)"/.exec(read("src/web/index.html"))?.[1] ?? "";
    expect(decodeURIComponent(href)).toBe(iconSvg("favicon", 32).replaceAll('"', "'"));
    expect(read("src/server/assets/icons/icon.svg")).toBe(`${iconSvg("tile", 512)}\n`);
    const res = "apps/android/app/src/main/res";
    expect(read(`${res}/drawable/ic_launcher_foreground.xml`)).toContain(eyePaths("normal"));
    for (const c of CREW) expect(read(`${res}/drawable/ic_launcher_foreground.xml`)).toContain(androidPlace(c));
    expect(read(`${res}/drawable/ic_launcher_monochrome.xml`)).toContain(`${DROP}${eyePaths("normal")}`);
    expect(read(`${res}/mipmap-anydpi-v26/ic_launcher.xml`)).toContain("@drawable/ic_launcher_monochrome");
    // The desktop app's server picker shows the same icon.
    expect(read("apps/desktop/assets/picker.html")).toContain(
      iconSvg("tile", 56).replace("<svg ", '<svg class="mark" aria-hidden="true" '),
    );
  });

  test("the desktop app has its icons and a template image for every tray glyph", () => {
    const desktop = join(root, "apps/desktop/assets");
    for (const f of ["icon.png", "icon-mac.png", ...TRAY_GLYPHS.flatMap((g) => [`tray/${g}Template.png`, `tray/${g}Template@2x.png`])]) {
      expect(readFileSync(join(desktop, f)).subarray(1, 4).toString()).toBe("PNG");
    }
  });

  test("the iPhone icon has no alpha channel (the App Store refuses one)", () => {
    const png = readFileSync(join(root, "apps/ios/OpenBot/Assets.xcassets/AppIcon.appiconset/icon-1024.png"));
    expect(png[25]).toBe(2); // colour type RGB
  });
});

describe("the tab title", () => {
  test("counts what needs you and names the open chat", () => {
    expect(pageTitle(0, null)).toBe("OpenBot");
    expect(pageTitle(2, "Writer")).toBe("(2) Writer · OpenBot");
    expect(pageTitle(1, null)).toBe("(1) OpenBot");
  });
});
