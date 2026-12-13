// OpenBot's share extension shows as "OpenBot" in the system's share sheet, as the app does (PLAN 160h2):
// expo-share-intent would name it "OpenBot - Share Extension", and its own option also names the Xcode target, which
// cannot be the app's. This runs after every other iOS change (the finalized mod), when its Info.plist is written.

const { withFinalizedMod } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

module.exports = (config) =>
  withFinalizedMod(config, [
    "ios",
    async (c) => {
      const plist = path.join(c.modRequest.platformProjectRoot, "ShareExtension", "ShareExtension-Info.plist");
      if (!fs.existsSync(plist)) throw new Error("plugins/share-name.js: expo-share-intent wrote no ShareExtension-Info.plist");
      const text = fs.readFileSync(plist, "utf8");
      const named = text.replace(/(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${c.name}$2`);
      if (named === text && !text.includes(`<string>${c.name}</string>`)) throw new Error("plugins/share-name.js: no CFBundleDisplayName");
      fs.writeFileSync(plist, named);
      return c;
    },
  ]);
