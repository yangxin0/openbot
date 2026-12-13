// Builds the phone app and installs it on a connected iPhone (PLAN 160d): signed by Xcode with your Apple team
// (automatic signing; Xcode must be signed in to an account of that team), then `devicectl`. A free team's
// profile lasts seven days. From apps/mobile, with Homebrew's Node first on PATH:
//
//   bun scripts/iphone.ts --team <TEAM_ID> [--device <name or UDID>] [--bundle <app identifier>] [--no-push]
//
// A free team cannot sign push notifications: --no-push builds without them (You's Notifications then says
// so). With a paid team, the server's admin sets up push for that bundle id, in Apple's sandbox (a build signed
// for development gets the sandbox's tokens).
//
// The team may also come from OPENBOT_APPLE_TEAM. It installs beside the web-view shell (dev.openbot.ios)
// until that goes (PLAN 160i). App identifiers are unique across all of Apple's teams and dev.openbot.app is
// taken, so a team's build is dev.openbot.app.<team> (or --bundle <id>); the simulator keeps dev.openbot.app.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { needsPrebuild } from "./ios-project.ts";
import { setPush } from "./no-push.ts";

const MOBILE = join(import.meta.dir, "..");
const args = process.argv.slice(2);
const value = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

const team = value("--team") ?? process.env.OPENBOT_APPLE_TEAM;
if (!team || !/^[A-Z0-9]{10}$/.test(team)) {
  console.error("Give your Apple team ID: --team ABCDE12345 (or OPENBOT_APPLE_TEAM).");
  process.exit(2);
}
const bundle = value("--bundle") ?? `dev.openbot.app.${team.toLowerCase()}`;

function run(command: string, list: string[], timeoutMs: number) {
  console.log(`$ ${command} ${list.join(" ")}`);
  const r = spawnSync(command, list, { cwd: MOBILE, stdio: "inherit", timeout: timeoutMs, env: process.env });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** The iPhone to install on: the one named or given by UDID, else the only paired physical one. */
function device(): { udid: string; name: string } {
  const dir = mkdtempSync(join(tmpdir(), "openbot-devices-"));
  const out = join(dir, "devices.json");
  try {
    const r = spawnSync("xcrun", ["devicectl", "list", "devices", "--json-output", out, "--quiet"], { stdio: "inherit", timeout: 60_000 });
    if (r.status !== 0) throw new Error("devicectl could not list devices.");
    const list = (JSON.parse(readFileSync(out, "utf8")).result?.devices ?? []) as {
      identifier: string;
      hardwareProperties?: { udid?: string; platform?: string; reality?: string };
      deviceProperties?: { name?: string };
    }[];
    const phones = list
      .filter((d) => d.hardwareProperties?.platform === "iOS" && d.hardwareProperties?.reality === "physical")
      .map((d) => ({ udid: d.hardwareProperties?.udid ?? d.identifier, name: d.deviceProperties?.name ?? d.identifier }));
    const wanted = value("--device");
    const pick = wanted ? phones.filter((p) => p.udid === wanted || p.name === wanted) : phones;
    if (pick.length !== 1 || !pick[0]) {
      console.error(
        phones.length
          ? `Pick one with --device: ${phones.map((p) => `${p.name} (${p.udid})`).join(", ")}`
          : "No iPhone is paired and connected.",
      );
      process.exit(2);
    }
    return pick[0];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const phone = device();
console.log(`Building OpenBot (${bundle}) for ${phone.name} with team ${team}.`);

// The iOS project is made again when the app's packages or settings changed since, or for another identifier: this
// team's, which its share extension and App Group follow (app.config.ts; ui-tests/run.ts makes the simulator's).
if (needsPrebuild(MOBILE, bundle, team)) {
  process.env.OPENBOT_BUNDLE = bundle;
  process.env.OPENBOT_APPLE_TEAM = team;
  run("bun", ["expo", "prebuild", "--platform", "ios"], 15 * 60_000);
}

const derived = join(MOBILE, "ios/build-device");
// A free team cannot sign push (--no-push); a paid one gets it back.
setPush(MOBILE, !args.includes("--no-push"));
run(
  "xcodebuild",
  ["-workspace", "ios/OpenBot.xcworkspace", "-scheme", "OpenBot", "-configuration", "Release", "-destination", `id=${phone.udid}`]
    .concat(["-derivedDataPath", derived, "-allowProvisioningUpdates", `DEVELOPMENT_TEAM=${team}`, "CODE_SIGN_STYLE=Automatic"])
    .concat(["build", "-quiet"]),
  40 * 60_000,
);
const app = join(derived, "Build/Products/Release-iphoneos/OpenBot.app");
run("xcrun", ["devicectl", "device", "install", "app", "--device", phone.udid, app], 10 * 60_000);
// Starting it needs the phone unlocked; it is installed either way.
const launched = spawnSync("xcrun", ["devicectl", "device", "process", "launch", "--device", phone.udid, bundle], {
  stdio: "ignore",
  timeout: 60_000,
});
console.log(
  launched.status === 0
    ? `OpenBot is open on ${phone.name}.`
    : `OpenBot is on ${phone.name}. Unlock it and open OpenBot; the first time, trust the developer in Settings > General > VPN & Device Management.`,
);
