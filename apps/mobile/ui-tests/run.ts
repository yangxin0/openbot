// Runs the phone app's tests in the iPhone Simulator (PLAN 160b): an OpenBot server with an account (alex /
// password123) and its bots, a control port the tests use to stop and start it, the app built for the
// simulator and installed fresh, then the UI tests (Tests/) by xcodebuild.
//
//   bun ui-tests/run.ts [--device <simulator UDID>] [--skip-build] [--shots <folder>] [--only <test>[,<test>…]] [--appearance light]
//
// From apps/mobile, with Homebrew's Node first on PATH (Expo's build runs it). Pictures of each moment go
// to --shots, and so does xcodebuild's whole output for each class (<class>.log: XCTest's own steps and waits). Every wait has its own end; the server and the simulator's app are stopped in `finally`.

import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http2 from "node:http2";
import { cpus, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { needsPrebuild } from "../scripts/ios-project.ts";
import { setPush } from "../scripts/no-push.ts";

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

/**
 * The simulator to use: the one named, else the newest plain iPhone ("iPhone 17": the boards' size), else the
 * first iPhone. The list's order changes when Xcode adds simulators (an iPhone Duo came first once).
 */
function device(): string {
  const named = value("--device");
  if (named) return named;
  const out = spawnSync("xcrun", ["simctl", "list", "devices", "available", "-j"], { encoding: "utf8" }).stdout;
  const all = Object.values(JSON.parse(out).devices as Record<string, { udid: string; name: string }[]>).flat();
  const number = (d: { name: string }) => Number(/^iPhone (\d+)$/.exec(d.name)?.[1] ?? 0);
  const plain = all.filter((d) => number(d) > 0).sort((a, b) => number(b) - number(a));
  const phone = plain[0] ?? all.find((d) => d.name.startsWith("iPhone"));
  if (!phone) throw new Error("No iPhone simulator is available (Xcode > Settings > Components).");
  console.log(`Simulator: ${phone.name} (${phone.udid})`);
  return phone.udid;
}

// --- The server, and its control.
const { startApp } = await import(join(REPO, "src/server/app.ts"));
const { loadConfig } = await import(join(REPO, "src/server/config.ts"));
// The web app's pages too: the live view opens one in a web view (WatchTests).
const { webRoutes } = await import(join(REPO, "src/server/web.ts"));
const pages = { routes: await webRoutes() };
const data = mkdtempSync(join(tmpdir(), "openbot-phone-"));
const config = {
  ...loadConfig({}),
  host: "127.0.0.1",
  port: 0,
  dbPath: join(data, "openbot.db"),
  mockModel: true,
  defaultModel: "mock/scripted",
};
let app = await startApp(config, pages);
const port = Number(new URL(app.url).port);
config.port = port;

let cookie = "";
/** Asks the test server as alex. */
const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
  if (!app) return { status: 0, body: null };
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0] ?? "";
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const bot = async (name: string) => (await api("POST", "/api/bots", { name })).body as { id: string };
/** A message to a bot (with pictures, when given), and its answer: done, or waiting for you. */
async function tell(id: string, text: string, images?: { mediaType: string; data: string }[]) {
  await api("POST", `/api/bots/${id}/inbox`, { text, ...(images ? { images } : {}) });
  for (let i = 0; i < 100; i++) {
    const state = (await api("GET", `/api/bots/${id}`)).body?.state;
    if (state === "idle" || state === "waiting_approval") return;
    await Bun.sleep(100);
  }
}

// The canvas's "Your bots": one that needs you, one in a section of yours, one with a reply you have not
// read, and one hidden.
await api("POST", "/api/users", { username: "alex", password: "password123" });
const writer = await bot("Writer");
const planner = await bot("Planner");
const ops = await bot("Ops");
const mailbox = await bot("Mailbox");
const work = (await api("POST", "/api/sections", { name: "Work" })).body as { id: string };
await api("PATCH", `/api/bots/${writer.id}`, { sectionId: work.id });
await api("PATCH", `/api/bots/${mailbox.id}`, { hidden: true });
await tell(writer.id, "/say The opening now starts with watching a bot work.");
await api("PATCH", `/api/bots/${writer.id}`, { unread: false });
await tell(planner.id, "/say Your week is planned: three focus blocks.");
await tell(ops.id, "/vault-request deploy-key secret to restart the api service");
// A long chat, more than a page (150): earlier lines come as you scroll up.
const { botMessage, storeChat, toolCall, toolResult, userMessage } = await import(join(REPO, "test/fixtures/messages.ts"));
const notes = await bot("Notes");
storeChat(
  app.store,
  notes.id,
  Array.from({ length: 200 }, (_, n) => botMessage(`line ${n + 1}.`)),
);

// A run of many steps, all done, then the answer (ChatTests): the steps' line and the answer under it, nothing
// between (each step once left 12 points of room of its own: 29 steps a third of a screen, seen 14 Dec).
const fetcher = await bot("Fetcher");
storeChat(app.store, fetcher.id, [
  userMessage("Find the rate."),
  ...Array.from({ length: 12 }, (_, n) => [
    toolCall(`call_${n}`, "shell", { command: `echo step ${n + 1}` }),
    toolResult(`call_${n}`, "shell", [{ type: "text", text: `step ${n + 1}` }]),
  ]).flat(),
  botMessage("The rate is 518.71."),
]);
await api("PATCH", `/api/bots/${fetcher.id}`, { unread: false });

// A picture and a file a bot sent you, under its words (ChatTests; the canvas's "A bot sends you a picture or a file").
const { botFileOf } = await import(join(REPO, "src/server/db.ts"));
const { noisePng } = await import(join(REPO, "test/png.ts"));
const courier = await bot("Courier");
const keep = (name: string, media_type: string, data: Uint8Array, size?: { width: number; height: number }) =>
  app.store.addBotFile(
    {
      bot_id: courier.id,
      computer_id: "c",
      call_id: "call_courier",
      name,
      media_type,
      size: data.length,
      width: size?.width ?? null,
      height: size?.height ?? null,
    },
    data,
  );
const sentByCourier = [
  keep("rates.png", "image/png", noisePng(600, 400), { width: 600, height: 400 }),
  keep("rates.csv", "text/csv", new TextEncoder().encode("currency,rate\nSGD,518.71\n")),
];
app.store.claimBotFiles(
  courier.id,
  sentByCourier.map((f: { id: string }) => f.id),
  "main",
);
storeChat(app.store, courier.id, [
  userMessage("Send me the rates."),
  toolCall("send_1", "send_files", { paths: ["rates.png", "rates.csv"] }),
  {
    ...toolResult("send_1", "send_files", [{ type: "text", text: "Sent your user 2 files." }]),
    details: { input: { paths: ["rates.png", "rates.csv"] }, files: sentByCourier.map(botFileOf) },
  } as never,
  botMessage("Here are the rates for 9 December."),
]);
await api("PATCH", `/api/bots/${courier.id}`, { unread: false });

// The canvas's "A bot's page on a phone": Writer remembers three facts, and has answered a request from
// Planner (a conversation to read along).
for (const text of ["The blog lives in ~/blog.", "Publish only after Alex approves.", "Posts stay under 900 words."])
  await api("POST", `/api/bots/${writer.id}/memories`, { text });
storeChat(
  app.store,
  writer.id,
  [
    userMessage("[Request from Planner]\nDraft a short post on this week's release."),
    botMessage("Done: the draft is in drafts/release-week.md."),
  ],
  `call:${planner.id}`,
);

// The canvas's "Cards in a phone chat": a computer that answers each command with "done", a bot on it whose
// command waits for your approval (Builder), and one that has your picture and asks for a secret (Keeper).
// Like an agent, it pings while idle: the server lets a computer go after 45 s of silence.
const { HEARTBEAT_INTERVAL_SECONDS, PROTOCOL_VERSION } = await import(join(REPO, "src/shared/protocol.ts"));
const { encodePng } = await import(join(REPO, "src/shared/png.ts"));
const pair = (await api("POST", "/api/pairing-codes", {})).body as { code: string };
const enrolled = (await api("POST", "/api/computers", { code: pair.code, name: "mac-mini" })).body as { computerId: string; token: string };
/** The stand-in's socket now; an older one that closes does not come back. */
let computerSocket: WebSocket | null = null;
function connectComputer() {
  if (!app) return;
  const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
    headers: { authorization: `Bearer ${enrolled.token}` },
  } as never);
  computerSocket = ws;
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t === "tool.call")
      ws.send(JSON.stringify({ t: "tool.result", id: m.id, isError: false, content: [{ type: "text", text: "done" }] }));
  };
  const ping = setInterval(() => ws.send(JSON.stringify({ t: "ping" })), HEARTBEAT_INTERVAL_SECONDS * 1000);
  // Like an agent, it connects again when its socket closes: building the app blocks this process (and the
  // server in it) for minutes, after which the server lets the silent computer go.
  ws.onclose = () => {
    clearInterval(ping);
    setTimeout(() => {
      if (app && computerSocket === ws) connectComputer();
    }, 1000);
  };
  ws.onopen = () =>
    ws.send(
      JSON.stringify({
        t: "hello",
        protocol: PROTOCOL_VERSION,
        info: {
          hostname: "box",
          platform: "linux",
          arch: "x64",
          release: "6",
          username: "u",
          homedir: "/home/u",
          shell: "/bin/sh",
          agentVersion: "t",
        },
        capabilities: { tools: ["shell"] },
      }),
    );
}
connectComputer();
for (let i = 0; i < 100 && !(await api("GET", "/api/computers")).body?.[0]?.online; i++) await Bun.sleep(100);
const builder = (await api("POST", "/api/bots", { name: "Builder", computerId: enrolled.computerId })).body as { id: string };
await tell(builder.id, "/sh sudo systemctl restart api");
// The canvas's "A bot's page on a phone", its routines, channels and computer (PagePartsTests): Builder has a
// routine on a schedule (off) and one its URL starts (on), and a test channel where Sam may write.
const morning = (
  await api("POST", `/api/bots/${builder.id}/routines`, {
    kind: "schedule",
    name: "Morning report",
    cron: "0 8 * * 1-5",
    timezone: "Europe/Berlin",
    prompt: "/say Good morning.",
  })
).body as { id: string };
await api("PATCH", `/api/routines/${morning.id}`, { enabled: false });
await api("POST", `/api/bots/${builder.id}/routines`, { kind: "webhook", name: "Publish queue", prompt: "/say Published." });
const family = (await api("POST", `/api/bots/${builder.id}/channels`, { kind: "fake", name: "Family chat", credentials: {} })).body as {
  id: string;
};
await api("POST", `/api/channels/${family.id}/senders`, { externalId: "u-sam", label: "@sam" });
// The canvas's "A bot's page on a phone", A new bot (NewBotTests): a template to start from.
await api("POST", "/api/templates", {
  name: "Release notes",
  description: "Writes the week's release notes.",
  instructions: "You write the release notes.",
});
const keeper = await bot("Keeper");
const [w, h] = [320, 200];
const pixels = new Uint8Array(w * h * 3).map((_, i) => (i % 3 === 0 ? 60 + ((i / 3) % w) / 2 : i % 3 === 1 ? 90 : 160));
await tell(keeper.id, "/say Got your picture.", [
  { mediaType: "image/png", data: Buffer.from(encodePng(pixels, w, h, 3)).toString("base64") },
]);
// A file you sent Keeper (ViewTests), before it asks for a secret.
await api("POST", `/api/bots/${keeper.id}/inbox`, {
  text: "/say Got your notes.",
  files: [{ name: "notes.md", text: "# Release notes\n\nShip on Friday." }],
});
for (let i = 0; i < 100 && (await api("GET", `/api/bots/${keeper.id}`)).body?.state !== "idle"; i++) await Bun.sleep(100);
await tell(keeper.id, "/vault-request deploy-key secret to deploy the new build");

// Push to this phone (NotificationsTests): a stand-in for Apple's push service, which the server sends to once a
// test turns it on (and off at its end: the others sign in without the system's question), the phone's own
// subscription (the simulator's copy is built without push: no-push.ts), and notifications the simulator
// delivers itself (simctl push), as Apple's would arrive.
const apnsKey = join(data, "AuthKey.p8");
writeFileSync(apnsKey, generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }));
let apnsSent = 0;
const apnsServer = http2.createServer();
apnsServer.on("stream", (stream) => {
  stream.on("data", () => {});
  stream.on("end", () => {
    apnsSent++;
    stream.respond({ ":status": 200, "apns-id": "test" });
    stream.end();
  });
});
await new Promise<void>((resolve) => apnsServer.listen(0, "127.0.0.1", resolve));
const APNS = {
  keyFile: apnsKey,
  keyId: "TESTKEY000",
  teamId: "TESTTEAM00",
  topic: BUNDLE_ID,
  host: `http://127.0.0.1:${(apnsServer.address() as { port: number }).port}`,
};
/** The server again, with push to the phone app set up or not. */
async function restart(apns: typeof APNS | null) {
  const stopping = app;
  app = null;
  await stopping?.stop();
  config.apns = apns;
  app = await startApp(config, pages);
  connectComputer();
}
/** The phone's own subscription: its newest session (it signed in last) gets a device token. */
function subscribePhone() {
  const me = app?.store.userByName("alex");
  const newest = me && app?.store.sessionsOf(me.id).sort((a, b) => b.created_at - a.created_at)[0];
  if (!me || !newest) return;
  app?.store.savePushSubscription({
    user_id: me.id,
    session_hash: newest.token_hash,
    endpoint: `apns:${"0f".repeat(32)}`,
    p256dh: "",
    auth: "",
    label: "OpenBot app on iPhone",
    prefs_json: "{}",
  });
}
/** An approval of Builder's (the one waiting, else a new one), delivered as the server's notification for it
 * (notifier.ts, native-push.ts). */
async function notifyApproval() {
  const waiting = async () =>
    ((await api("GET", "/api/approvals")).body as { id: string; botId: string }[]).find((x) => x.botId === builder.id);
  if (!(await waiting())) await tell(builder.id, "/sh sudo systemctl restart web");
  const a = await waiting();
  if (!a) throw new Error("Builder has no approval waiting");
  const payload = join(data, "approval.apns");
  writeFileSync(
    payload,
    JSON.stringify({
      aps: {
        alert: { title: "Builder needs your approval", body: "Allow: Run “sudo systemctl restart web”?" },
        sound: "default",
        "thread-id": "approval",
        category: "APPROVAL",
      },
      url: `#/bots/${builder.id}`,
      approvalId: a.id,
    }),
  );
  spawnSync("xcrun", ["simctl", "push", udid, BUNDLE_ID, payload]);
}

// A computer with a screen and a browser (WatchTests), there only while a test turns it on: studio-mac, and
// Watcher on it, which hands a step in its browser over to you. Off again, both go: the other tests count one
// computer. It answers what it is asked with nothing (no picture comes), as a stand-in.
let studio: { ws: WebSocket; ping: ReturnType<typeof setInterval>; computerId: string; botId: string } | null = null;
async function studioOn() {
  if (studio || !app) return;
  const code = (await api("POST", "/api/pairing-codes", {})).body as { code: string };
  const made = (await api("POST", "/api/computers", { code: code.code, name: "studio-mac" })).body as { computerId: string; token: string };
  const ws = new WebSocket(`${app.url.replace("http", "ws")}/api/computer/ws`, {
    headers: { authorization: `Bearer ${made.token}` },
  } as never);
  await new Promise((resolve) => {
    ws.onopen = resolve;
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.t !== "tool.call") return;
    // A command that sleeps takes 20 s, so a test finds the bot at work (Watch over the composer).
    const slow = /\bsleep\b/.test(JSON.stringify(m));
    setTimeout(
      () =>
        ws.readyState === ws.OPEN &&
        ws.send(JSON.stringify({ t: "tool.result", id: m.id, isError: false, content: [{ type: "text", text: "done" }] })),
      slow ? 20_000 : 0,
    );
  };
  ws.send(
    JSON.stringify({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      info: {
        hostname: "studio",
        platform: "darwin",
        arch: "arm64",
        release: "25",
        username: "u",
        homedir: "/Users/u",
        shell: "/bin/zsh",
        agentVersion: "t",
      },
      capabilities: {
        tools: ["shell"],
        acp: [],
        browser: { engine: "chrome", executable: "/Applications/Google Chrome.app" },
        desktop: { driver: "macos", width: 1440, height: 900, scale: 2, screen: true, input: true },
        view: true,
      },
    }),
  );
  const ping = setInterval(() => ws.send(JSON.stringify({ t: "ping" })), HEARTBEAT_INTERVAL_SECONDS * 1000);
  const watcher = (await api("POST", "/api/bots", { name: "Watcher", computerId: made.computerId })).body as { id: string };
  studio = { ws, ping, computerId: made.computerId, botId: watcher.id };
  await tell(watcher.id, "/handover Sign in to GitHub");
}
async function studioOff() {
  if (!studio) return;
  clearInterval(studio.ping);
  studio.ws.close();
  await api("DELETE", `/api/bots/${studio.botId}`);
  await api("DELETE", `/api/computers/${studio.computerId}`);
  studio = null;
}

const control = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const what = new URL(req.url).pathname;
    if (what === "/stop" && app) {
      // Gone first, so the stand-in computer does not connect again to the server that stops.
      const stopping = app;
      app = null;
      await stopping.stop();
    } else if (what === "/start" && !app) {
      app = await startApp(config, pages);
      connectComputer();
    }
    // A bot made on the server (by another device): /bots/<name>.
    else if (what.startsWith("/bots/") && app) await bot(decodeURIComponent(what.slice(6)));
    // Face ID on the simulator (YouTests): a face enrolled or none, and a face that matches.
    else if (what === "/face-id/enrolled" || what === "/face-id/none") faceId(what.endsWith("enrolled") ? "1" : "0");
    else if (what === "/face-id/match") simNotify(["-p", "com.apple.BiometricKit_Sim.pearl.match"]);
    // Push to the phone app (NotificationsTests).
    else if (what === "/apns/on" || what === "/apns/off") await restart(what === "/apns/on" ? APNS : null);
    else if (what === "/apns/sent") return new Response(String(apnsSent));
    else if (what === "/push/phone") subscribePhone();
    else if (what === "/push/approval") await notifyApproval();
    // A computer with a screen (WatchTests).
    else if (what === "/studio/on") await studioOn();
    else if (what === "/studio/off") await studioOff();
    // What still waits for you (a failing test says it).
    else if (what === "/approvals") return Response.json((await api("GET", "/api/approvals")).body);
    return new Response("ok");
  },
});

/** Tells the simulator's system something (notifyutil), as its Features menu does. */
const simNotify = (args: string[]) => spawnSync("xcrun", ["simctl", "spawn", udid, "notifyutil", ...args], { encoding: "utf8" });
const ENROLLED = "com.apple.BiometricKit.enrollmentChanged";
function faceId(state: string) {
  simNotify(["-s", ENROLLED, state]);
  simNotify(["-p", ENROLLED]);
}

/** The simulator's keyboards ("defaults read" prints a list in brackets, one quoted entry a line). */
function simKeyboards(): string[] {
  const out = spawnSync("xcrun", ["simctl", "spawn", udid, "defaults", "read", "-g", "AppleKeyboards"], { encoding: "utf8" });
  if (out.status !== 0) return [];
  return out.stdout
    .split("\n")
    .map((l) =>
      l
        .trim()
        .replace(/,$/, "")
        .replace(/^"(.*)"$/, "$1"),
    )
    .filter((l) => l && l !== "(" && l !== ")");
}
const ENGLISH = "en_US@sw=QWERTY;hw=Automatic";
function setKeyboards(list: string[]) {
  const args = list.length ? ["write", "-g", "AppleKeyboards", "-array", ...list] : ["delete", "-g", "AppleKeyboards"];
  spawnSync("xcrun", ["simctl", "spawn", udid, "defaults", ...args]);
}

/** Runs one test class (or one test, "Class/test") by xcodebuild; its result, as many run and as many failed. */
async function testClass(name: string): Promise<{ result: string; ran: number; failed: number }> {
  const test = spawn(
    "xcodebuild",
    ["test", "-project", "OpenBotUITests.xcodeproj", "-scheme", "OpenBotUITests", "-destination", `id=${udid}`]
      // A failure's pictures say enough; Xcode's own diagnostics of the simulator took 10 minutes.
      .concat(["-derivedDataPath", "build", "-collect-test-diagnostics", "never", "CODE_SIGNING_ALLOWED=NO"])
      .concat([`-only-testing:OpenBotUITests/${name}`]),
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
    for (const line of text.split("\n")) if (/error:|Test Case .* (passed|failed)/.test(line)) console.log(line);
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
  // What XCTest did and waited for, as it said it: a class can pass slowly or run out of time and print nothing
  // else (one waited a minute before and after each step for the app's animations to end).
  writeFileSync(join(shots, `${name.replace(/\W/g, "-")}.log`), log);
  const counted = /Executed (\d+) tests?, with (\d+) failures?/.exec(log);
  return { result, ran: Number(counted?.[1] ?? 0), failed: Number(counted?.[2] ?? 0) };
}

const udid = device();
let appearance = "";
let faceIdBefore: string | null = null;
let keyboardsBefore: string[] | null = null;
try {
  // --- The app, built for the simulator (its JavaScript inside), installed fresh.
  const built = join(MOBILE, "ios/build/Build/Products/Release-iphonesimulator/OpenBot.app");
  if (!args.includes("--skip-build") || !existsSync(built)) {
    // Made again when the app's packages or settings changed since, or for a team's identifier (scripts/iphone.ts).
    if (needsPrebuild(MOBILE, BUNDLE_ID)) {
      delete process.env.OPENBOT_BUNDLE;
      if (run("bun", ["expo", "prebuild", "--platform", "ios"], MOBILE, 15 * 60_000) !== 0) throw new Error("prebuild failed");
    }
    // Without push: registering would reach Apple (NotificationsTests gives the server this phone itself).
    setPush(MOBILE, false);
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
    // Ask a bot (app-intents/AskBotIntent.swift) cannot be driven from a test: the build carries it, or fails here.
    const intents = spawnSync("grep", ["-rlq", "AskBotIntent", join(built, "Metadata.appintents")]);
    if (intents.status !== 0) throw new Error("the app was built without its App Intents (Ask a bot)");
  }
  spawnSync("xcrun", ["simctl", "boot", udid]);
  run("xcrun", ["simctl", "bootstatus", udid, "-b"], MOBILE, 5 * 60_000);
  appearance = spawnSync("xcrun", ["simctl", "ui", udid, "appearance"], { encoding: "utf8" }).stdout.trim() || "light";
  // Face ID as it was, to give back at the end ("<name> <state>").
  faceIdBefore = simNotify(["-g", ENROLLED]).stdout.trim().split(/\s+/).pop() ?? "0";
  // The English keyboard for the run, given back at the end: a keyboard that composes words (one for Chinese,
  // say) changed what the tests typed ("Use British spelling." arrived as "Use"). The simulator starts again
  // to take it.
  const keyboards = simKeyboards();
  if (keyboards.join() !== ENGLISH) {
    keyboardsBefore = keyboards;
    setKeyboards([ENGLISH]);
    spawnSync("xcrun", ["simctl", "shutdown", udid]);
    spawnSync("xcrun", ["simctl", "boot", udid]);
    run("xcrun", ["simctl", "bootstatus", udid, "-b"], MOBILE, 5 * 60_000);
  }
  spawnSync("xcrun", ["simctl", "ui", udid, "appearance", value("--appearance") ?? "dark"]);
  // A simulator that has just started stays busy for minutes (its system's own apps), and so may the Mac: taps
  // and keys sent meanwhile were lost (a fact typed as "U"). The tests wait for the Mac's load to drop under its
  // cores, five minutes at most.
  for (const until = Date.now() + 5 * 60_000; loadavg()[0] >= cpus().length && Date.now() < until; ) await Bun.sleep(5000);
  console.log(`Load ${loadavg()[0].toFixed(1)} on ${cpus().length} cores.`);

  // --- The tests: each class on the app installed fresh (signed out, nothing saved).
  if (run("xcodegen", ["generate", "--quiet"], HERE, 2 * 60_000) !== 0) throw new Error("xcodegen failed");
  const only = value("--only");
  const classes = only
    ? only.split(",")
    : readdirSync(join(HERE, "Tests"))
        .flatMap((f) => [...readFileSync(join(HERE, "Tests", f), "utf8").matchAll(/final class (\w+): XCTestCase/g)].map((m) => m[1] ?? ""))
        .sort();
  let ran = 0;
  let failed = 0;
  for (const name of classes) {
    spawnSync("xcrun", ["simctl", "uninstall", udid, BUNDLE_ID]);
    if (run("xcrun", ["simctl", "install", udid, built], MOBILE, 5 * 60_000) !== 0) throw new Error("the app did not install");
    const result = await testClass(name);
    console.log(`${name}: ${result.result} (${result.ran} run, ${result.failed} failed)`);
    ran += result.ran;
    failed += result.failed + (result.result === "SUCCEEDED" ? 0 : result.failed ? 0 : 1);
  }
  console.log(`\nUI tests: ${failed ? "FAILED" : "SUCCEEDED"} (${ran} run, ${failed} failed). Pictures: ${shots}`);
  process.exitCode = failed ? 1 : 0;
} finally {
  spawnSync("xcrun", ["simctl", "terminate", udid, BUNDLE_ID]);
  // The simulator as it was.
  if (appearance) spawnSync("xcrun", ["simctl", "ui", udid, "appearance", appearance]);
  if (faceIdBefore !== null) faceId(faceIdBefore);
  if (keyboardsBefore !== null) setKeyboards(keyboardsBefore);
  control.stop(true);
  apnsServer.close();
  // Gone first: a stand-in computer that connects again would keep this process alive.
  const stopping = app;
  app = null;
  await stopping?.stop();
  rmSync(data, { recursive: true, force: true });
}
