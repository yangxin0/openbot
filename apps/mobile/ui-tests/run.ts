// Runs the phone app's tests in the iPhone Simulator (PLAN 160b): an OpenBot server with an account (alex /
// password123) and two bots, a control port the tests use to stop and start it, the app built for the
// simulator and installed fresh, then the UI tests (Tests/) by xcodebuild.
//
//   bun ui-tests/run.ts [--device <simulator UDID>] [--skip-build] [--shots <folder>] [--only <test>] [--appearance light]
//
// From apps/mobile, with Homebrew's Node first on PATH (Expo's build runs it). Pictures of each moment go
// to --shots. Every wait has its own end; the server and the simulator's app are stopped in `finally`.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MOBILE = join(import.meta.dir, "..");
const REPO = join(MOBILE, "../..");
const HERE = import.meta.dir;
const BUNDLE_ID = "dev.openbot.app";

const args = process.argv.slice(2);
const value = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const shots = value("--shots") ?? mkdtempSync(join(tmpdir(), "openbot-shots-"));
mkdirSync(shots, { recursive: true });

function run(command: string, list: string[], cwd: string, timeoutMs: number): number {
  console.log(`$ ${command} ${list.join(" ")}`);
  const r = spawnSync(command, list, { cwd, stdio: "inherit", timeout: timeoutMs, env: process.env });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

/** The simulator to use: the one named, else the first iPhone available. */
function device(): string {
  const named = value("--device");
  if (named) return named;
  const out = spawnSync("xcrun", ["simctl", "list", "devices", "available", "-j"], { encoding: "utf8" }).stdout;
  const all = Object.values(JSON.parse(out).devices as Record<string, { udid: string; name: string }[]>).flat();
  const phone = all.find((d) => d.name.startsWith("iPhone"));
  if (!phone) throw new Error("No iPhone simulator is available (Xcode > Settings > Components).");
  return phone.udid;
}

// --- The server, and its control.
const { startApp } = await import(join(REPO, "src/server/app.ts"));
const { loadConfig } = await import(join(REPO, "src/server/config.ts"));
const data = mkdtempSync(join(tmpdir(), "openbot-phone-"));
const config = {
  ...loadConfig({}),
  host: "127.0.0.1",
  port: 0,
  dbPath: join(data, "openbot.db"),
  mockModel: true,
  defaultModel: "mock/scripted",
};
let app = await startApp(config);
const port = Number(new URL(app.url).port);
config.port = port;

let cookie = "";
/** Asks the test server as alex. */
const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0] ?? "";
  return res.status;
};
await api("POST", "/api/users", { username: "alex", password: "password123" });
await api("POST", "/api/bots", { name: "Writer" });
await api("POST", "/api/bots", { name: "Planner" });

const control = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const what = new URL(req.url).pathname;
    if (what === "/stop" && app) {
      await app.stop();
      app = null;
    } else if (what === "/start" && !app) app = await startApp(config);
    // A bot made on the server (by another device): /bots/<name>.
    else if (what.startsWith("/bots/") && app) await api("POST", "/api/bots", { name: decodeURIComponent(what.slice(6)) });
    return new Response("ok");
  },
});

const udid = device();
let appearance = "";
try {
  // --- The app, built for the simulator (its JavaScript inside), installed fresh.
  const built = join(MOBILE, "ios/build/Build/Products/Release-iphonesimulator/OpenBot.app");
  if (!args.includes("--skip-build") || !existsSync(built)) {
    if (!existsSync(join(MOBILE, "ios"))) {
      if (run("bun", ["expo", "prebuild", "--platform", "ios"], MOBILE, 15 * 60_000) !== 0) throw new Error("prebuild failed");
    }
    const status = run(
      "xcodebuild",
      ["-workspace", "ios/OpenBot.xcworkspace", "-scheme", "OpenBot", "-configuration", "Release", "-sdk", "iphonesimulator"].concat([
        "-destination",
        `id=${udid}`,
        "-derivedDataPath",
        "ios/build",
        // Signed to run here (no team needed): an unsigned app has no keychain to keep its session in.
        "CODE_SIGN_IDENTITY=-",
        "build",
        "-quiet",
      ]),
      MOBILE,
      40 * 60_000,
    );
    if (status !== 0) throw new Error("the app did not build");
  }
  spawnSync("xcrun", ["simctl", "boot", udid]);
  run("xcrun", ["simctl", "bootstatus", udid, "-b"], MOBILE, 5 * 60_000);
  appearance = spawnSync("xcrun", ["simctl", "ui", udid, "appearance"], { encoding: "utf8" }).stdout.trim() || "light";
  spawnSync("xcrun", ["simctl", "ui", udid, "appearance", value("--appearance") ?? "dark"]);
  spawnSync("xcrun", ["simctl", "uninstall", udid, BUNDLE_ID]);
  if (run("xcrun", ["simctl", "install", udid, built], MOBILE, 5 * 60_000) !== 0) throw new Error("the app did not install");

  // --- The tests.
  if (run("xcodegen", ["generate", "--quiet"], HERE, 2 * 60_000) !== 0) throw new Error("xcodegen failed");
  const only = value("--only");
  const test = spawn(
    "xcodebuild",
    ["test", "-project", "OpenBotUITests.xcodeproj", "-scheme", "OpenBotUITests", "-destination", `id=${udid}`]
      .concat(["-derivedDataPath", "build", "CODE_SIGNING_ALLOWED=NO"])
      .concat(only ? [`-only-testing:OpenBotUITests/${only}`] : []),
    {
      cwd: HERE,
      env: {
        ...process.env,
        TEST_RUNNER_OPENBOT_TEST_SERVER: `http://127.0.0.1:${port}`,
        TEST_RUNNER_OPENBOT_CONTROL: `http://127.0.0.1:${control.port}`,
        TEST_RUNNER_OPENBOT_SHOTS: shots,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  const keep = (chunk: Buffer) => {
    const text = chunk.toString();
    log += text;
    for (const line of text.split("\n"))
      if (/error:|Test Case .* (passed|failed)|Executed \d+ test|TEST (SUCCEEDED|FAILED)/.test(line)) console.log(line);
  };
  test.stdout.on("data", keep);
  test.stderr.on("data", keep);
  // xcodebuild can stay after its tests have ended: the summary line ends the wait, as does 20 minutes.
  const result = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve("timed out"), 20 * 60_000);
    const look = setInterval(() => {
      const done = /\*\* TEST (SUCCEEDED|FAILED) \*\*/.exec(log);
      if (done) {
        clearInterval(look);
        clearTimeout(timer);
        resolve(done[1] ?? "");
      }
    }, 500);
    test.on("exit", () => {
      clearInterval(look);
      clearTimeout(timer);
      resolve(/\*\* TEST (SUCCEEDED|FAILED) \*\*/.exec(log)?.[1] ?? "exited without a result");
    });
  });
  test.kill();
  const counted = /Executed (\d+) tests?, with (\d+) failures?/.exec(log);
  console.log(`\nUI tests: ${result}${counted ? ` (${counted[1]} run, ${counted[2]} failed)` : ""}. Pictures: ${shots}`);
  process.exitCode = result === "SUCCEEDED" ? 0 : 1;
} finally {
  spawnSync("xcrun", ["simctl", "terminate", udid, BUNDLE_ID]);
  // The simulator as it was.
  if (appearance) spawnSync("xcrun", ["simctl", "ui", udid, "appearance", appearance]);
  control.stop(true);
  await app?.stop();
  rmSync(data, { recursive: true, force: true });
}
