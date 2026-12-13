// Push in the app's entitlements (aps-environment), on or off, in the project's own entitlements file: a build that
// must not have it is the simulator's for the UI tests (registering would reach Apple) and an iPhone's signed by a
// free Apple team (which cannot sign push); such a copy says in You's Notifications that it was built without
// them. The file is edited where it is, not replaced on xcodebuild's command line: automatic signing registers the
// App Group (the share extension's) only from the project's own file. macOS's plutil edits it.

import { spawnSync } from "node:child_process";
import { join } from "node:path";

export function setPush(mobile: string, on: boolean) {
  const file = join(mobile, "ios/OpenBot/OpenBot.entitlements");
  const has = spawnSync("plutil", ["-extract", "aps-environment", "raw", file], { encoding: "utf8" }).status === 0;
  if (has === on) return;
  const r = on
    ? spawnSync("plutil", ["-insert", "aps-environment", "-string", "development", file], { encoding: "utf8" })
    : spawnSync("plutil", ["-remove", "aps-environment", file], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`plutil could not ${on ? "add" : "remove"} push in the entitlements: ${r.stderr}`);
}
