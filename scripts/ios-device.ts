// Builds the iPhone app and installs it on a connected iPhone, as OpenBot-NC does with
// `expo run:ios --device`: automatic signing with your Apple team, then `devicectl`.
//
//   bun scripts/ios-device.ts --team <TEAM_ID> [--device <name or UDID>] [--no-push] [--no-group] [--debug]
//
// Xcode must be signed in to an Apple account of that team (Xcode > Settings > Accounts) so it
// can register the app's identifiers and make development profiles. A free (personal) team
// cannot use push notifications: pass --no-push and the app is signed without them (its
// entitlements are then the share extension's: the App Group and the shared keychain).
// App Group names are unique across all teams, so each team gets group.dev.openbot.<team>.
// Xcode registers the group only when it is in the project's own settings (a command-line
// override is not enough), so the project is generated from a local spec (.device.yml) that
// adds the team and the group to project.yml. --no-group signs without the group (everything
// works but the share sheet) if a team cannot have one. The team may also come from
// OPENBOT_APPLE_TEAM.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const IOS = join(import.meta.dir, "..", "apps", "ios");
const BUNDLE_ID = "dev.openbot.ios";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

const team = value("--team") ?? process.env.OPENBOT_APPLE_TEAM;
if (!team || !/^[A-Z0-9]{10}$/.test(team)) {
  console.error("Give your Apple team ID: --team ABCDE12345 (or OPENBOT_APPLE_TEAM).");
  process.exit(2);
}

function run(command: string, list: string[], cwd = IOS) {
  console.log(`$ ${command} ${list.join(" ")}`);
  const r = spawnSync(command, list, { cwd, stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** The iPhone to install on: the one named or given by UDID, else the only paired physical one. */
function device(): { udid: string; name: string } {
  const dir = mkdtempSync(join(tmpdir(), "openbot-devices-"));
  const out = join(dir, "devices.json");
  try {
    const r = spawnSync("xcrun", ["devicectl", "list", "devices", "--json-output", out, "--quiet"], { stdio: "inherit" });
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
    if (pick.length !== 1) {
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
const configuration = flag("--debug") ? "Debug" : "Release";
const derived = join(IOS, "build", "device");
console.log(`Building OpenBot (${configuration}) for ${phone.name} with team ${team}.`);

// The team and its App Group go into the project's settings, where Xcode's signing reads them.
writeFileSync(
  join(IOS, ".device.yml"),
  `# Made by scripts/ios-device.ts: project.yml with your team and App Group.
include: [project.yml]
settings:
  base:
    DEVELOPMENT_TEAM: ${team}
    OPENBOT_APP_GROUP: group.dev.openbot.${team.toLowerCase()}
`,
);
run("xcodegen", ["generate", "--spec", ".device.yml"]);
run("xcodebuild", [
  "-project",
  "OpenBot.xcodeproj",
  "-scheme",
  "OpenBot",
  "-configuration",
  configuration,
  "-destination",
  `id=${phone.udid}`,
  "-derivedDataPath",
  derived,
  "-allowProvisioningUpdates",
  "CODE_SIGN_STYLE=Automatic",
  // Without push the app needs exactly the share extension's entitlements; without the group,
  // both targets keep only the shared keychain.
  ...(flag("--no-group")
    ? ["CODE_SIGN_ENTITLEMENTS=Signing/NoGroup.entitlements"]
    : flag("--no-push")
      ? ["CODE_SIGN_ENTITLEMENTS=ShareExtension/OpenBotShare.entitlements"]
      : []),
  "build",
]);

const app = join(derived, "Build", "Products", `${configuration}-iphoneos`, "OpenBot.app");
run("xcrun", ["devicectl", "device", "install", "app", "--device", phone.udid, app]);
// Starting it needs the phone unlocked; the app is installed either way.
const launched = spawnSync("xcrun", ["devicectl", "device", "process", "launch", "--device", phone.udid, BUNDLE_ID], { stdio: "ignore" });
console.log(
  launched.status === 0
    ? `OpenBot is on ${phone.name} and open. Enter your server's address in the app.`
    : `OpenBot is on ${phone.name}. Unlock it and open OpenBot; the first time, trust the developer in Settings > General > VPN & Device Management.`,
);
