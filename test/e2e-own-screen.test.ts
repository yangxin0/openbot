// End to end: a Linux computer without a screen gets one of OpenBot's own (the canvas's "A
// bot's computer" board, "A Linux server without a monitor"). A real server, a real agent and
// the real Xvfb and Openbox, in memory: where the tests are told there are such
// (OPENBOT_TEST_X11=1; CI installs both). What the unit tests cannot see is the wiring: that
// the agent starts the screen before it looks for a desktop, says whose it is, gives it to
// what bots start, and takes it along when it ends.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { ACCESSIBILITY_SERVICE, OWN_SCREEN } from "../src/computer/own-screen.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { BotDTO, ComputerDTO, MessageDTO } from "../src/shared/api.ts";

const real = process.platform === "linux" && process.env.OPENBOT_TEST_X11 === "1" && !!Bun.which("Xvfb") && !!Bun.which("openbox");
let app: App;
let dir: string;
let home: string;
let cookie = "";
let agent: Subprocess | null = null;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(app.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0] as string;
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const computer = async () => ((await api("GET", "/api/computers")).body as ComputerDTO[])[0];
/** The programs of the agent's screen, by the password file only they were given. */
const programs = () =>
  String(Bun.spawnSync(["pgrep", "-f", join(home, "screen")]).stdout)
    .split("\n")
    .filter(Boolean);
/** What a bot's tool call came back with: its words, and how many pictures. */
async function result(bot: BotDTO, text: string) {
  const before = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).length;
  await api("POST", `/api/bots/${bot.id}/inbox`, { text });
  return waitFor(`the result of ${text}`, async () => {
    const msgs = ((await api("GET", `/api/bots/${bot.id}/messages`)).body.messages as MessageDTO[]).slice(before);
    const r = msgs.find((m) => m.role === "toolResult") as any;
    if (!r) return null;
    return {
      text: r.content.map((c: any) => c.text ?? "").join(" "),
      pictures: r.content.filter((c: any) => c.type === "image").length,
      isError: r.isError === true,
    };
  });
}

beforeAll(async () => {
  if (!real) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-e2e-screen-")));
  home = join(dir, "agent");
  app = await startApp({
    ...loadConfig({}),
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    mockModel: true,
    defaultModel: "mock/scripted",
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { body } = await api("POST", "/api/pairing-codes", {});
  const joined = Bun.spawn(["bun", "src/computer/main.ts", "join", app.url, body.code, "--name", "server", "--home", home, "--no-run"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await joined.exited).toBe(0);
  const cfgPath = join(home, "computer.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.acp = { claude: { disabled: true }, codex: { disabled: true } };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  // A computer without a screen: what a server's environment is (the tests' own may have one).
  const env: Record<string, string | undefined> = { ...process.env, OPENBOT_CHECK_AGENTS: "off" };
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  delete env.XAUTHORITY;
  agent = Bun.spawn(["bun", "src/computer/main.ts", "run", "--home", home], { stdout: "ignore", stderr: "ignore", env });
}, 60_000);

afterAll(async () => {
  if (!real) return;
  agent?.kill("SIGKILL");
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

describe.skipIf(!real)("a Linux computer without a screen", () => {
  let bot: BotDTO;

  test("it joins with a desktop: a screen of OpenBot's own, said to be one", async () => {
    const c = await waitFor("the computer", async () => ((await computer())?.online ? computer() : null));
    expect(c.capabilities.desktop).toEqual({ driver: "x11", ...OWN_SCREEN, scale: 1, screen: true, input: true, own: true });
    // Nothing is missing, so nothing is said to be.
    expect(c.capabilities.ownScreen).toBeUndefined();
    expect(c.capabilities.tools).toContain("screenshot");
    // The screen and its window manager, and its session bus where the system has the accessibility bus.
    const accessible = existsSync(ACCESSIBILITY_SERVICE) && !!Bun.which("dbus-daemon") && !!Bun.which("dbus-send");
    expect(programs()).toHaveLength(accessible ? 3 : 2);
  }, 60_000);

  test("what a bot starts gets that screen, and the bot sees it", async () => {
    const c = (await computer()) as ComputerDTO;
    bot = (
      await api("POST", "/api/bots", {
        name: "Ops",
        computerId: c.id,
        workspace: join(dir, "ws"),
        permissions: { shell: "allow", desktop: "allow" },
      })
    ).body as BotDTO;
    const said = await result(bot, '/sh echo "screen=$DISPLAY password=$XAUTHORITY"');
    expect(said.text).toMatch(/screen=:\d+ /);
    expect(said.text).toContain(`password=${join(home, "screen", "Xauthority")}`);
    // The bot's own look at the desktop: a picture of that screen.
    const look = await result(bot, "/screenshot");
    expect(look.isError).toBe(false);
    expect(look.pictures).toBe(1);
  }, 60_000);

  test("the agent ends, and its screen with it", async () => {
    agent?.kill("SIGTERM");
    await agent?.exited;
    expect(programs()).toEqual([]);
    await waitFor("the computer to be off", async () => (await computer())?.online === false);
  }, 30_000);
});
