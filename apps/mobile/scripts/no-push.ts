// The app's entitlements without push (aps-environment), for a build that must not have it: the simulator's
// for the UI tests (registering would reach Apple), and an iPhone's signed by a free Apple team (which cannot
// sign push). Such a copy says in You's Notifications that it was built without them. macOS's plutil edits it.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** Writes the entitlements without push into `folder`; their path, for xcodebuild's CODE_SIGN_ENTITLEMENTS. */
export function entitlementsWithoutPush(mobile: string, folder: string): string {
  mkdirSync(folder, { recursive: true });
  const out = join(folder, "OpenBot-no-push.entitlements");
  copyFileSync(join(mobile, "ios/OpenBot/OpenBot.entitlements"), out);
  const r = spawnSync("plutil", ["-remove", "aps-environment", out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`plutil could not remove push from the entitlements: ${r.stderr}`);
  return out;
}
