// Tries a bot on this computer's apps the whole way (manual; a person should know it runs):
//
//   bun scripts/try-desktop-apps.ts
//
// A server of its own (in this process, nothing on disk), this computer's agent from the sources
// (with Cua Driver from vendor/: bun scripts/fetch-cua.ts), and a bot whose model is a script. The
// bot starts on the desktop (its card is allowed for the task, as a person would), opens the
// system's calculator in the background, reads its window, presses 7 × 6 = by name in one step,
// and reads the result. It prints each step as the chat words it, and "ok" or what was seen.
// Your pointer, keyboard and front app stay yours. It stops at once if the calculator is already
// open (it would press keys in your copy), and closes the copy it opened.
// The tests cannot do this: it needs the system's permission to read apps, and a screen.

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopIndexOf, desktopWords } from "../src/client/desktop-words.ts";
import { type App, startApp } from "../src/server/app.ts";
import { loadConfig } from "../src/server/config.ts";
import type { ApprovalDTO, BotDTO, ComputerDTO, MessageDTO } from "../src/shared/api.ts";
import { scriptedModel, type Turn } from "../test/fixtures/scripted-model.ts";

// Each system's calculator: how it is opened, and its buttons for 7 × 6 = (by name, or by an id that is the
// same in every language: Windows names them in the system's language).
const CALCULATOR: Record<string, { launch: Record<string, string>; process: string; keys: { name?: string; id?: string }[] }> = {
  darwin: {
    launch: { bundle_id: "com.apple.calculator" },
    process: "Calculator",
    keys: [{ name: "7" }, { name: "Multiply" }, { name: "6" }, { name: "Equals" }],
  },
  win32: {
    launch: { bundle_id: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" },
    process: "CalculatorApp",
    keys: [{ id: "num7Button" }, { id: "multiplyButton" }, { id: "num6Button" }, { id: "equalButton" }],
  },
  linux: {
    launch: { name: "gnome-calculator" },
    process: "gnome-calculator",
    keys: [{ name: "7" }, { name: "×" }, { name: "6" }, { name: "=" }],
  },
};
const calc = CALCULATOR[process.platform];
if (!calc) throw new Error(`No calculator known for ${process.platform}.`);
const running = (name: string) =>
  process.platform === "win32"
    ? Bun.spawnSync(["tasklist", "/FI", `IMAGENAME eq ${name}.exe`])
        .stdout.toString()
        .includes(name)
    : Bun.spawnSync(["pgrep", "-x", name]).exitCode === 0;
if (running(calc.process)) {
  console.log(`${calc.process} is open already: close it first (this would press keys in your copy).`);
  process.exit(2);
}

let failed = 0;
const say = (what: string, ok: boolean, saw?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok " : "NOT"}  ${what}${ok || saw === undefined ? "" : `: saw ${JSON.stringify(saw).slice(0, 300)}`}`);
};

/** The text of the newest tool result the model was sent. */
const lastResult = (turn: Turn) => {
  const r = [...turn.context.messages].reverse().find((m: any) => m.role === "toolResult") as any;
  return (r?.content ?? []).map((c: any) => c.text ?? "").join("\n") as string;
};
let pid = 0;
let windowId = 0;
const call = (name: string, input: Record<string, unknown>) => ({ calls: [{ id: crypto.randomUUID(), name, input }] });
const steps = [
  () => call("desktop", { purpose: "Work out 7 times 6 in the calculator" }),
  () => call("launch_app", calc.launch),
  (turn: Turn) => {
    // "(pid 123)" on a Mac, "pid=123" elsewhere: each system's driver words it its own way.
    pid = Number(/pid[ =](\d+)/.exec(lastResult(turn))?.[1] ?? 0);
    return call("list_windows", { pid });
  },
  (turn: Turn) => {
    // A window that is on the screen (an app may also have hidden panels).
    const line = lastResult(turn)
      .split("\n")
      .find((l) => /window_id[:=]/.test(l) && !l.includes("off-screen"));
    windowId = Number(/window_id[:=] ?(\d+)/.exec(line ?? "")?.[1] ?? 0);
    return call("get_window_state", { pid, window_id: windowId });
  },
  (turn: Turn) => {
    const tree = lastResult(turn);
    const snapshot = /snapshot_id=(s[0-9a-f]+)/.exec(tree)?.[1];
    // A row: "[5] AXButton (7)" or '[28] Button "七" [id=num7Button ...]'.
    const row = (key: { name?: string; id?: string }) =>
      key.id
        ? new RegExp(`\\[(\\d+)\\] [^\\n]*\\[id=${key.id}[ \\]]`).exec(tree)?.[1]
        : new RegExp(`\\[(\\d+)\\] \\S+ (?:"${key.name}"|\\(${key.name}\\))`).exec(tree)?.[1];
    if (!snapshot || calc.keys.some((k) => !row(k))) console.log(`(the window read lacks a button to press: ${tree.slice(0, 600)})`);
    const presses = calc.keys.map((k) => ({ tool: "click", args: { element_token: `${snapshot}:${row(k)}` } }));
    return call("run_steps", { steps: presses, observe: { pid, window_id: windowId } });
  },
  // "42" on a Mac, "Display is 42" (in the system's language) on Windows.
  (turn: Turn) => ({ text: /"(?:[^"\n]*\s)?42"/.test(lastResult(turn)) ? "7 × 6 = 42." : "I could not read the result." }),
];

const dir = realpathSync(mkdtempSync(join(tmpdir(), "openbot-try-apps-")));
let app: App | null = null;
let agent: ReturnType<typeof Bun.spawn> | null = null;
let cookie = "";
const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(app!.url + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0] as string;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
};
const waitFor = async <T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`Timed out waiting for ${what}.`);
};

try {
  app = await startApp({ ...loadConfig({}), host: "127.0.0.1", port: 0, dbPath: ":memory:", mockModel: true });
  const model = scriptedModel(steps, "scripted");
  app.models.add(model.entry);
  let cards = 0;
  app.events.listen((_user, e) => {
    if (e.type === "approval") cards++;
  });
  await api("POST", "/api/users", { username: "owner", password: "password123" });
  const { code } = await api("POST", "/api/pairing-codes", {});
  const home = join(dir, "agent");
  const joined = Bun.spawn(
    [process.execPath, "src/computer/main.ts", "join", app.url, code, "--name", "this", "--home", home, "--no-run"],
    {
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  if ((await joined.exited) !== 0) throw new Error("The agent could not join.");
  const cfg = JSON.parse(readFileSync(join(home, "computer.json"), "utf8"));
  cfg.acp = { claude: { disabled: true }, codex: { disabled: true } };
  writeFileSync(join(home, "computer.json"), JSON.stringify(cfg));
  agent = Bun.spawn([process.execPath, "src/computer/main.ts", "run", "--home", home], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, OPENBOT_CHECK_AGENTS: "off" },
  });
  const computer = await waitFor("the agent with Cua Driver's tools", async () => {
    const c = ((await api("GET", "/api/computers")) as ComputerDTO[])[0];
    // The tools stay on the server (apps never get them): asked of its own records.
    return c?.online && app?.store.capabilitiesOf(c.id).desktop?.tools?.length ? c : null;
  });
  const tools = app.store.capabilitiesOf(computer.id).desktop?.tools ?? [];
  say(`Cua Driver's tools reached the server: ${tools.map((t) => t.name).join(", ")}`, true);
  say("apps get the computer without them", !computer.capabilities.desktop?.tools, computer.capabilities.desktop);
  const bot = (await api("POST", "/api/bots", {
    name: "Tryer",
    computerId: computer.id,
    workspace: join(dir, "ws"),
    model: "scripted/any",
  })) as BotDTO;
  await api("PATCH", `/api/bots/${bot.id}`, { model: "scripted/any", permissions: { desktop: "ask" } });
  await api("POST", `/api/bots/${bot.id}/inbox`, { text: "What is 7 times 6? Use the calculator." });
  const card = await waitFor("the desktop card", async () => ((await api("GET", "/api/approvals")) as ApprovalDTO[])[0]);
  say(
    `the first desktop step asks (${card.group}, ${card.tool}: "${(card.input as { purpose?: string }).purpose}")`,
    card.group === "desktop" && card.tool === "desktop",
    card,
  );
  await api("PATCH", `/api/approvals/${card.id}`, { decision: "run" });
  await waitFor("the bot to finish", async () => ((await api("GET", `/api/bots/${bot.id}`)) as BotDTO).state === "idle", 120_000);
  const messages = ((await api("GET", `/api/bots/${bot.id}/messages`)) as { messages: MessageDTO[] }).messages;
  const results = messages.filter((m) => m.role === "toolResult");
  const index = desktopIndexOf(results);
  for (const r of results) {
    const call = messages
      .flatMap((m) => (m.role === "assistant" ? m.content : []))
      .find((c: any) => c.type === "toolCall" && c.id === r.toolCallId) as any;
    const words = desktopWords(String(r.toolName), r.input ?? call?.arguments, r.desktop, index, "done");
    say(
      words,
      !r.isError,
      r.content.map((c: any) => c.text ?? c.type),
    );
  }
  say("one card for the whole task", cards === 1, cards);
  const reply = messages
    .filter((m) => m.role === "assistant")
    .at(-1)
    ?.content.find((c: any) => c.type === "text") as { text?: string } | undefined;
  say(`the bot's answer: ${reply?.text}`, reply?.text === "7 × 6 = 42.");
} finally {
  if (pid && running(calc.process)) {
    try {
      process.kill(pid);
    } catch {}
  }
  agent?.kill("SIGTERM");
  await Promise.race([agent?.exited, Bun.sleep(5000)]);
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} not as expected` : "all as expected");
process.exit(failed ? 1 : 0);
