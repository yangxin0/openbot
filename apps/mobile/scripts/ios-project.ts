// When the iOS project (ios/, made by `expo prebuild`) must be made again: the app's packages or settings changed
// since (a native package added later is otherwise missing: "Cannot find native module"), or it was made for
// another app identifier (the simulator's dev.openbot.app, or a team's own, scripts/iphone.ts). Its share extension
// and App Group are written for that identifier at prebuild.

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SETTINGS = ["package.json", "app.json", "app.config.ts"];

export function needsPrebuild(mobile: string, bundle: string): boolean {
  const made = join(mobile, "ios/Podfile.lock");
  if (!existsSync(made)) return true;
  if (SETTINGS.some((f) => existsSync(join(mobile, f)) && statSync(join(mobile, f)).mtimeMs > statSync(made).mtimeMs)) return true;
  const project = join(mobile, "ios/OpenBot.xcodeproj/project.pbxproj");
  return !existsSync(project) || !readFileSync(project, "utf8").includes(`PRODUCT_BUNDLE_IDENTIFIER = ${bundle};`);
}
