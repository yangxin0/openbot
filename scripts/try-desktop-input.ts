// Tries this computer's real mouse and keyboard driver on a real screen (manual; a person
// should know it runs):
//
//   bun scripts/try-desktop-input.ts
//
// For about half a minute a small window opens, and the pointer, clicks, the wheel and keys
// go into it by themselves. Its page writes down what arrived, and this prints each thing as
// "ok" or as what was seen instead. The pointer is put back where it was. Nothing is judged
// from a picture of the screen. On a Mac nothing is clicked or typed while another window is
// in front: the trial stops. (It once clicked into the window of a person who was working;
// elsewhere the system is not asked, so run it where nobody is working.)
// The tests cannot do this: it needs the system's permission to use mouse and keyboard, and
// a screen somebody looks at. On Linux the driver has a test of its own on a real screen
// (test/desktop-x11.test.ts).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { detectBrowser, detectDesktop, realEnv } from "../src/computer/capabilities.ts";
import { parseChord } from "../src/computer/desktop.ts";
import { driverFor } from "../src/computer/drivers/index.ts";

const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
const env = realEnv();
const desktop = await detectDesktop(env);
// (A computer whose only browser is one OpenBot brought names it, as the tests do.)
const named = process.env.OPENBOT_TEST_BROWSER;
const chrome = named ? { executable: named } : detectBrowser(null, env);
const home = mkdtempSync(join(tmpdir(), "openbot-try-input-"));
const driver = driverFor(desktop, home);
if (!desktop || !driver || !chrome) {
  console.log(!chrome ? "No Chrome, Edge or Chromium found for the test window." : "This computer has no desktop that bots can control.");
  process.exit(1);
}
if (!desktop.input) console.log("This computer does not let the agent use mouse and keyboard: expect nothing to arrive.");

/** Whether the test's own window is the one in front (asked of the system on a Mac; elsewhere it is taken on trust). */
function inFront(): boolean {
  return process.platform !== "darwin" || frontApp().mine;
}

/** The app in front on a Mac, as the system says it, and whether it is the trial's own browser. */
function frontApp(): { name: string; mine: boolean } {
  const front = String(Bun.spawnSync(["lsappinfo", "front"]).stdout).trim();
  // The system's whole answer about that app: asked for the one field alone, it gave an empty
  // answer (seen 7 Dec 2026), and the check then said "not in front" whatever was in front.
  const info = String(Bun.spawnSync(["lsappinfo", "info", front]).stdout);
  const pid = /\bpid = (\d+)/.exec(info)?.[1];
  const args = pid ? String(Bun.spawnSync(["ps", "-o", "command=", "-p", pid]).stdout) : "";
  return {
    name: `${/"([^"]+)"/.exec(info)?.[1] ?? "nothing the system names"}${pid ? "" : " (no process told)"}`,
    mine: args.includes("playwright_chromiumdev_profile") && !args.includes("--headless"),
  };
}

/**
 * A Mac lets no program put its window in front of the one a person is in (asked to, the
 * system says yes and leaves it where it is). So the person brings the test window there
 * with one click, and the trial waits for that; it begins by itself where the window is in
 * front already.
 */
async function untilInFront(ms = 60_000): Promise<boolean> {
  if (inFront()) return true;
  console.log("Click the small test window once to begin, then leave the mouse and keyboard alone.");
  const end = Date.now() + ms;
  let seen = "";
  while (Date.now() < end) {
    await sleep(250);
    // Which app is in front, said when it changes: whoever runs this sees what the trial waits for.
    const now = frontApp().name;
    if (now !== seen) console.log(`  in front now: ${now}`);
    seen = now;
    if (inFront()) {
      // The click that brought it there is over before anything is sent.
      await sleep(800);
      return true;
    }
  }
  return false;
}

let failed = 0;
const say = (what: string, ok: boolean, saw: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok " : "NOT"}  ${what}${ok ? "" : `: saw ${JSON.stringify(saw)}`}`);
};
const was = await driver.position();
const browser = await chromium.launch({
  executablePath: chrome.executable,
  headless: false,
  args: ["--window-position=60,90", "--window-size=540,520"],
});
try {
  const page = await (await browser.newContext({ viewport: null })).newPage();
  await page.setContent(`<!doctype html><title>OpenBot input trial</title><body style="margin:0;font:14px system-ui;overflow:hidden">
<button id="b" style="position:absolute;left:20px;top:20px;width:120px;height:40px">Button</button>
<input id="t" style="position:absolute;left:160px;top:20px;width:300px;height:36px;font-size:16px">
<div id="d" style="position:absolute;left:20px;top:80px;width:440px;height:90px;background:#dde"></div>
<div id="s" style="position:absolute;left:20px;top:190px;width:440px;height:170px;overflow:auto;background:#eed"><div style="height:6000px;width:2000px"></div></div>
<script>
window.log = [];
const rec = (e) => log.push({ t: e.type, x: Math.round(e.clientX), y: Math.round(e.clientY), sx: e.screenX, sy: e.screenY, b: e.button, bs: e.buttons, d: e.detail, k: e.key, shift: e.shiftKey });
for (const n of ["mousemove", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "wheel", "keydown", "keyup"]) addEventListener(n, (e) => { if (n === "contextmenu") e.preventDefault(); rec(e); }, true);
</script>`);
  await sleep(700);
  if (!(await untilInFront())) throw new Error("its window was never in front, so nothing was sent");
  type Seen = { t: string; x: number; y: number; sx: number; sy: number; b: number; bs: number; d: number; k: string; shift: boolean };
  const take = async () => (await page.evaluate("(() => { const l = window.log; window.log = []; return l; })()")) as Seen[];
  /** Nothing is sent while another window is in front: it would be clicked, dragged and scrolled instead. */
  const mine = () => {
    if (!inFront()) throw new Error("another window came in front, so nothing more was sent (it would have gone there)");
  };
  const after = async (fn: () => Promise<unknown>, settle = 350) => {
    await take();
    mine();
    await fn();
    await sleep(settle);
    return take();
  };
  // Where the page is on the screen, and how the driver's measure stands to the page's: the
  // pointer is sent to two places in the window, and the page says where it saw it. (A page
  // counts in its own points. A driver may count the screen's real pixels, which on a screen
  // that shows text larger are more: 1.25 for one on a Windows laptop.)
  const sent = [
    { x: 300, y: 360 },
    { x: 420, y: 450 },
  ] as const;
  const seenAt: Seen[] = [];
  for (const p of sent) {
    const got = (await after(() => driver.move(p))).filter((e) => e.t === "mousemove").at(-1);
    if (!got) throw new Error("The pointer did not arrive in the test window.");
    seenAt.push(got);
  }
  const [a, b] = seenAt as [Seen, Seen];
  if (b.x === a.x || b.y === a.y) throw new Error("The pointer did not move in the test window.");
  const kx = (sent[1].x - sent[0].x) / (b.x - a.x);
  const ky = (sent[1].y - sent[0].y) / (b.y - a.y);
  console.log(`(one point of the page is ${kx.toFixed(2)} x ${ky.toFixed(2)} of the driver's)`);
  const at = (x: number, y: number) => ({ x: Math.round(sent[0].x + (x - a.x) * kx), y: Math.round(sent[0].y + (y - a.y) * ky) });
  const names = (l: Seen[], types: RegExp) =>
    l.filter((e) => types.test(e.t)).map((e) => `${e.t}${e.t === "click" ? e.d : ""}@${e.x},${e.y}${e.shift ? "+shift" : ""}`);
  const buttons = /^(mousedown|mouseup|click|dblclick|contextmenu)$/;
  const near = (e: Seen | undefined, x: number, y: number) => !!e && Math.abs(e.x - x) <= 1 && Math.abs(e.y - y) <= 1;

  let l = await after(() => driver.click(at(80, 40), "left", 1, []));
  say(
    "a click, at its place",
    l.filter((e) => e.t === "click").length === 1 &&
      near(
        l.find((e) => e.t === "mousedown"),
        80,
        40,
      ),
    names(l, buttons),
  );
  l = await after(() => driver.click(at(80, 40), "left", 2, []));
  say(
    "a double click",
    l.some((e) => e.t === "dblclick"),
    names(l, buttons),
  );
  l = await after(() => driver.click(at(240, 120), "right", 1, []));
  say(
    "a right click",
    l.some((e) => e.t === "contextmenu"),
    names(l, buttons),
  );
  await page.keyboard.press("Escape").catch(() => {});
  l = await after(() => driver.click(at(80, 40), "left", 1, ["shift"]));
  say(
    "a click with Shift held",
    l.some((e) => e.t === "click" && e.shift),
    names(l, buttons),
  );
  l = await after(async () => {
    // With a moment between them, as a hand has: a page is told of the pointer once a frame, not of every place it passed.
    await driver.button(at(60, 120), "left", true);
    await sleep(60);
    await driver.move(at(200, 140));
    await sleep(60);
    await driver.button(at(400, 150), "left", false);
  });
  say(
    "a button pressed, the pointer moved, the button let go (three calls)",
    near(
      l.find((e) => e.t === "mousedown"),
      60,
      120,
    ) &&
      near(
        l.find((e) => e.t === "mouseup"),
        400,
        150,
      ) &&
      l.some((e) => e.t === "mousemove" && e.bs === 1),
    names(l, /^(mousedown|mouseup)$/),
  );
  // A drag as the live view sends it: press, move, release.
  l = await after(async () => {
    await driver.button(at(60, 120), "left", true);
    await driver.move(at(230, 135));
    await driver.move(at(400, 150));
    await driver.button(at(400, 150), "left", false);
  });
  say(
    "a drag",
    near(
      l.find((e) => e.t === "mousedown"),
      60,
      120,
    ) &&
      near(
        l.find((e) => e.t === "mouseup"),
        400,
        150,
      ) &&
      l.filter((e) => e.t === "mousemove" && e.bs === 1).length >= 3,
    names(l, /^(mousedown|mouseup)$/),
  );
  l = await after(() => driver.scroll(at(240, 240), 0, 3, []), 600);
  const moved = (await page.evaluate("document.getElementById('s').scrollTop")) as number;
  say(
    "the wheel, where the pointer was sent",
    moved > 0 &&
      near(
        l.find((e) => e.t === "wheel"),
        240,
        240,
      ),
    { moved, wheel: names(l, /^wheel$/) },
  );

  // Several notches in one turn move that many times as far (a program that is sent them as
  // one message, or with no time between them, scrolls a page of the box at most; the box is
  // taller than one notch on any system, 120 points on Linux, and lower than five).
  const top = async () => (await page.evaluate("document.getElementById('s').scrollTop")) as number;
  const turned = async (notches: number) => {
    const before = await top();
    mine();
    await driver.scroll(at(240, 240), 0, notches, []);
    await sleep(1500);
    return (await top()) - before;
  };
  const one = await turned(1);
  const five = await turned(5);
  say("five notches of the wheel, five times as far as one", one > 0 && Math.abs(five / one - 5) <= 0.25, { one, five });

  await after(() => driver.click(at(300, 38), "left", 1, []));
  const field = () =>
    page.evaluate("(() => { const t = document.getElementById('t'); return [t.value, t.selectionStart, t.selectionEnd]; })()") as Promise<
      [string, number, number]
    >;
  if (!inFront()) {
    failed++;
    console.log("NOT  the keyboard: the test window is not in front, so nothing was typed");
  } else {
    const text = "Grüße @ 中文 😀";
    await after(() => driver.type(text), 500);
    say("text in any script", (await field())[0] === text, await field());
    const all = process.platform === "darwin" ? "cmd+a" : "ctrl+a";
    if (inFront()) await after(() => driver.key(parseChord(all), "press"), 450);
    const [value, from, to] = await field();
    say(`a shortcut (${all} selects everything)`, from === 0 && to === value.length && value.length > 0, [value, from, to]);
    if (inFront()) await after(() => driver.key(parseChord("backspace"), "press"), 400);
    say("a key that makes no character (it deletes what is selected)", (await field())[0] === "", await field());
    if (inFront()) {
      l = await after(async () => {
        await driver.key(["shift"], true);
        await sleep(150);
        await driver.key(["shift"], false);
      });
      const keys = l.filter((e) => /^key/.test(e.t)).map((e) => `${e.t}:${e.k}`);
      say("a key held, then let go", keys.join() === "keydown:Shift,keyup:Shift", keys);
    }
  }
} catch (err) {
  failed++;
  console.log(`The trial stopped: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await browser.close().catch(() => {});
  await driver.move(was).catch(() => {});
  await (driver as { close?: () => Promise<void> }).close?.();
  rmSync(home, { recursive: true, force: true });
}
console.log(failed ? `${failed} thing(s) did not arrive as they should.` : "Everything arrived.");
process.exit(failed ? 1 : 0);
