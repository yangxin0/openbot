// A desktop as video, made by a hidden Chrome of the agent's own (src/computer/screen-video.ts),
// on a real screen: CI runs it under Xvfb. The viewer is a real browser page; what the owner's
// mouse and keyboard do is read back by a window of the test's own on that screen.
// (It never runs on a developer's own screen: that would film it.)

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type CDPSession, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { Connection } from "../src/computer/connection.ts";
import type { InputDriver } from "../src/computer/desktop.ts";
import { X11Driver } from "../src/computer/drivers/x11.ts";
import { NoVideo, ScreenVideo, VideoStopped } from "../src/computer/screen-video.ts";
import type { XEvent } from "../src/computer/x11.ts";
import type { ComputerCapabilities, ComputerInfo, ComputerToServer } from "../src/shared/protocol.ts";
import { type VideoViewer, videoViewer } from "./fixtures/video-peer.ts";
import { watcher } from "./fixtures/x11-watcher.ts";

const named = process.env.OPENBOT_TEST_BROWSER;
const chrome = detectBrowser(named ? { browser: { executable: named } } : null, realEnv());
const enabled = process.env.OPENBOT_TEST_X11 === "1" && !!process.env.DISPLAY && chrome !== null;
const SANDBOX = process.getuid?.() !== 0;
const SCREEN = { width: 1280, height: 800, scale: 1 };

async function waitFor<T>(
  what: string,
  fn: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe.skipIf(!enabled)("a desktop as video", () => {
  let w: Awaited<ReturnType<typeof watcher>>;
  let driver: X11Driver;
  let video: ScreenVideo;
  let browser: Browser;
  const ended: { ids: string[]; reason: string }[] = [];
  /** Done at the very moment viewers are told that their video ended. */
  let atEnd: (() => void) | null = null;
  /** What the agent wrote into its own log. */
  const logged: string[] = [];
  const say = (v: VideoViewer, input: object, channel: "keys" | "pointer" = "keys") =>
    v.says(JSON.stringify({ w: 1280, h: 800, ...input }), channel);
  const buttons = (l: XEvent[]) =>
    l.filter((e) => e.type === 4 || e.type === 5).map((e) => `${e.type === 4 ? "down" : "up"}${e.detail}@${e.x},${e.y}`);
  /** A viewer whose offer the computer answered, with pictures arriving. */
  const watch = async (id: string) => {
    const v = await videoViewer(browser);
    await v.answer(await video.offer(id, v.offer, []));
    await waitFor("pictures", async () => (await v.seen()) > 3);
    return v;
  };

  /**
   * What a system does when the screen that is filmed goes away: it ends the capture, inside the
   * hidden Chrome, and tells nobody else. (A Mac does when another screen takes the place of the
   * one that was filmed: seen on a Mac mini whose screen a remote session replaced, 7 Dec 2026.)
   * A screen in memory is never replaced, so here the capture is ended from inside, which looks
   * the same to the page. `word`: with what a page is told of it; without, it only finds out.
   */
  const systemEndsCapture = async (word: boolean) => {
    const { cdp } = await (video as unknown as { host: Promise<{ cdp: CDPSession }> }).host;
    const kind = await cdp.send("Runtime.evaluate", { expression: "MediaStreamTrack.prototype" });
    const all = await cdp.send("Runtime.queryObjects", { prototypeObjectId: kind.result.objectId as string });
    await cdp.send("Runtime.callFunctionOn", {
      objectId: all.objects.objectId as string,
      functionDeclaration: `function () {
        for (const t of this) t.stop();
        if (${word}) for (const t of this) t.dispatchEvent(new Event("ended"));
      }`,
    });
  };
  /** What an offer came to, in the words a view is told. */
  const asked = (offer: Promise<string>) =>
    offer.then(
      () => "answered" as const,
      (err: Error & { again?: boolean }) => ({ reason: err.message, again: err.again === true }),
    );
  const STOPPED = { reason: "The video of this desktop stopped.", again: true };
  /** The hidden Chrome that films now, and the agent's own line to its page. */
  const filmingNow = () => (video as unknown as { host: Promise<{ cdp: CDPSession; browser: Browser }> }).host;
  /** How many captures live in the hidden Chrome: the screen's one, and a copy for each viewer. */
  const captures = async () => {
    const { cdp } = await filmingNow();
    const kind = await cdp.send("Runtime.evaluate", { expression: "MediaStreamTrack.prototype" });
    const all = await cdp.send("Runtime.queryObjects", { prototypeObjectId: kind.result.objectId as string });
    const n = await cdp.send("Runtime.callFunctionOn", {
      objectId: all.objects.objectId as string,
      functionDeclaration: "function () { return this.filter((t) => t.readyState === 'live').length; }",
      returnByValue: true,
    });
    return n.result.value as number;
  };
  /** Pages of viewers whose video is over are closed: each is a process of its own. */
  const leave = async (...pages: Page[]) => {
    for (const p of pages) await p.close();
  };

  beforeAll(async () => {
    w = await watcher();
    driver = new X11Driver();
    video = new ScreenVideo({
      home: mkdtempSync(join(tmpdir(), "openbot-screen-video-")),
      executable: () => chrome?.executable ?? null,
      screen: () => SCREEN,
      driver: () => driver,
      onEnded: (ids, reason) => {
        ended.push({ ids, reason });
        atEnd?.();
      },
      idleMs: 400,
      sandbox: SANDBOX,
      log: (line) => logged.push(line),
    });
    browser = await chromium.launch({
      executablePath: chrome?.executable,
      headless: true,
      chromiumSandbox: SANDBOX,
      args: ["--autoplay-policy=no-user-gesture-required", "--allow-loopback-in-peer-connection"],
    });
  }, 30_000);
  afterAll(async () => {
    await video?.stopAll();
    await browser?.close();
    w?.x.close();
    await driver?.close();
  }, 15_000);

  let one: VideoViewer;

  test("the screen arrives as video at its own size, with what is on it, and keeps arriving", async () => {
    expect(video.active).toBe(false);
    // (The pointer is in the video too: it is put where the test does not look.)
    await driver.move({ x: 900, y: 120 });
    one = await watch("one");
    expect(video.active).toBe(true);
    // The test's own window is on the screen in blue; beside it the screen is dark.
    expect(await one.look(300, 300)).toEqual({ width: 1280, height: 800, colour: "blue" });
    expect((await one.look(1000, 700))?.colour).toBe("dark");
    const before = await one.seen();
    await waitFor("more pictures", async () => (await one.seen()) > before + 20, 5000);
  }, 40_000);

  test("mouse and keyboard reach the desktop only from whoever is in control", async () => {
    await w.take();
    // Not in control: what this viewer's hand does goes nowhere.
    await say(one, { kind: "move", x: 300, y: 200 }, "pointer");
    await say(one, { kind: "down", x: 300, y: 200 });
    await say(one, { kind: "up", x: 300, y: 200 });
    await say(one, { kind: "type", text: "no" });
    await Bun.sleep(400);
    expect(await w.take()).toEqual([]);

    video.control("one", true);
    await say(one, { kind: "move", x: 300, y: 200 }, "pointer");
    await waitFor("the pointer", async () => (await driver.position()).x === 300);
    expect(await driver.position()).toEqual({ x: 300, y: 200 });
    // A place is said with the size of the picture it counts in: half the size, half the numbers.
    await say(one, { kind: "move", x: 200, y: 150, w: 640, h: 400 }, "pointer");
    await waitFor("the pointer", async () => (await driver.position()).x === 400);
    expect(await driver.position()).toEqual({ x: 400, y: 300 });
    await w.take();

    // A press and its release are two things, as on one's own screen; a Shift click holds Shift around them.
    await say(one, { kind: "down", x: 320, y: 220, mods: ["Shift"] });
    await say(one, { kind: "move", x: 360, y: 240 }, "pointer");
    await say(one, { kind: "up", x: 400, y: 260 });
    await waitFor("the release", () => w.seen.some((e) => e.type === 5));
    let seen = await w.take();
    expect(buttons(seen)).toEqual(["down1@320,220", "up1@400,260"]);
    expect(seen.find((e) => e.type === 4)?.state).toBe(1);
    expect(seen.filter((e) => e.type === 2 || e.type === 3).map((e) => `${e.type === 2 ? "+" : "-"}${e.means}`)).toEqual([
      "+<shift>",
      "-<shift>",
    ]);

    // Text in any script, a named key and a shortcut.
    await say(one, { kind: "type", text: "hé中" });
    await say(one, { kind: "key", key: "Enter" });
    await say(one, { kind: "key", key: "Control+a" });
    await waitFor("the keys", () => w.seen.filter((e) => e.type === 3).length >= 6);
    seen = await w.take();
    expect(seen.filter((e) => e.type === 2).map((e) => e.means)).toEqual(["h", "é", "中", "<return>", "<ctrl>", "a"]);

    // The wheel: said in pixels, turned in whole notches, and what is left over is kept for the next
    // turn. (A notch is 120 of a page's points on this system: 90, 180 and 270 make none, one, two.)
    await say(one, { kind: "scroll", x: 300, y: 300, dx: 0, dy: 90 });
    await say(one, { kind: "scroll", x: 300, y: 300, dx: 0, dy: 90 });
    await say(one, { kind: "scroll", x: 300, y: 300, dx: 0, dy: 90 });
    await Bun.sleep(400);
    expect(buttons(await w.take())).toEqual(["down5@300,300", "up5@300,300", "down5@300,300", "up5@300,300"]);

    // What is not input is not applied, and ends nothing.
    await one.says("not words at all");
    await say(one, { kind: "nonsense" });
    await say(one, { kind: "click", x: 310, y: 310 });
    await waitFor("the click", async () => w.seen.some((e) => e.type === 5));
    expect(buttons(await w.take())).toEqual(["down1@310,310", "up1@310,310"]);
  }, 40_000);

  test("when control ends, what was held is let go on the computer", async () => {
    await say(one, { kind: "down", x: 330, y: 330 });
    await waitFor("the press", async () => w.seen.some((e) => e.type === 4));
    await w.take();
    video.control("one", false);
    await waitFor("the release", async () => w.seen.some((e) => e.type === 5));
    expect(buttons(await w.take())).toEqual(["up1@330,330"]);
    // And from then on this viewer's hand does nothing again.
    await say(one, { kind: "click", x: 340, y: 340 });
    await Bun.sleep(300);
    expect(await w.take()).toEqual([]);
  }, 20_000);

  test("each viewer has a video of their own; one that leaves ends nobody else's; with none left the hidden Chrome goes", async () => {
    const two = await watch("two");
    expect((await two.look(300, 300))?.colour).toBe("blue");
    await video.end("one");
    const before = await two.seen();
    await waitFor("pictures for the other", async () => (await two.seen()) > before + 10, 5000);
    // And whoever comes now still finds the screen being taken.
    const late = await watch("late");
    expect((await late.look(300, 300))?.colour).toBe("blue");
    // A viewer who leaves while in control: what they held is let go, as when control is taken from them.
    video.control("two", true);
    await w.take();
    await say(two, { kind: "down", x: 350, y: 350 });
    await waitFor("the press", () => w.seen.some((e) => e.type === 4));
    await w.take();
    await video.end("two");
    await waitFor("the release", () => w.seen.some((e) => e.type === 5));
    expect(buttons(await w.take())).toEqual(["up1@350,350"]);
    await video.end("late");
    await waitFor("the hidden Chrome to go", () => !video.active, 5000);
    expect(ended).toEqual([]);
    // Asked again, it starts again.
    const three = await watch("three");
    expect((await three.look(300, 300))?.colour).toBe("blue");
    // Stopped and asked again in one breath: the Chrome that is going takes nothing of the new one with it.
    const four = await videoViewer(browser);
    const stopping = video.stopAll();
    const answer = video.offer("four", four.offer, []);
    await stopping;
    await four.answer(await answer);
    await waitFor("pictures", async () => (await four.seen()) > 3);
    // (Long enough for the old one's end to have been heard.)
    await Bun.sleep(500);
    expect(video.active).toBe(true);
    expect((await (await watch("five")).look(300, 300))?.colour).toBe("blue");
    expect(ended).toEqual([]);
    await video.stopAll();
    expect(video.active).toBe(false);
  }, 60_000);

  test("a capture the system ended: whoever asks is told to ask again, never an error; asked again, the screen is filmed anew", async () => {
    // (Every video so far is over: their pages go, a small machine has no room for them.)
    await leave(...browser.contexts().flatMap((c) => c.pages()));
    ended.length = 0;
    const first = await watch("first");
    const filming = await (video as unknown as { host: Promise<{ browser: Browser }> }).host;
    await systemEndsCapture(false);
    // Whoever asks now is not given an error to read: the video stopped, and asking again helps.
    const second = await videoViewer(browser);
    expect(await asked(video.offer("second", second.offer, []))).toEqual(STOPPED);
    // Whoever was watching is told the same, once, and the Chrome that films nothing is gone.
    expect(ended).toEqual([{ ids: ["first"], reason: STOPPED.reason }]);
    expect(video.active).toBe(false);
    await waitFor("the Chrome that films nothing to go", () => !filming.browser.isConnected(), 5000);
    await leave(first.page, second.page);
    // Asked again, each sees the screen that is there.
    expect((await (await watch("second")).look(300, 300))?.colour).toBe("blue");
    one = await watch("first");
    expect((await one.look(300, 300))?.colour).toBe("blue");
  }, 60_000);

  test("the page's own word that its capture ended is enough: nobody has to ask first, and what was held is let go", async () => {
    ended.length = 0;
    const watching = browser.contexts().flatMap((c) => c.pages());
    // One of them is in control, with a button held.
    video.control("first", true);
    await w.take();
    await say(one, { kind: "down", x: 350, y: 350 });
    await waitFor("the press", () => w.seen.some((e) => e.type === 4));
    await w.take();
    await systemEndsCapture(true);
    await waitFor("the viewers to be told", () => ended.length > 0, 5000);
    expect(ended).toEqual([{ ids: ["second", "first"], reason: STOPPED.reason }]);
    expect(video.active).toBe(false);
    await waitFor("the release", () => w.seen.some((e) => e.type === 5));
    expect(buttons(await w.take())).toEqual(["up1@350,350"]);
    await leave(...watching);
    expect((await (await watch("first")).look(300, 300))?.colour).toBe("blue");
  }, 60_000);

  test("a capture that ends while a view is asking: that view is told to ask again, once", async () => {
    ended.length = 0;
    const watching = browser.contexts().flatMap((c) => c.pages());
    const late = await videoViewer(browser);
    const offer = asked(video.offer("late", late.offer, []));
    await systemEndsCapture(true);
    const came = await offer;
    await waitFor("whoever watched to be told", () => ended.some((e) => e.ids.includes("first")), 5000);
    const told = ended.filter((e) => e.ids.includes("late")).length;
    // Either its question was still open (then the question's own end says it), or it had its answer just before
    // (then it is told like whoever watches). Never both, and never neither.
    if (came === "answered") expect(told).toBe(1);
    else expect({ came, told }).toEqual({ came: STOPPED, told: 0 });
    await leave(...watching, late.page);
    expect((await (await watch("late")).look(300, 300))?.colour).toBe("blue");
  }, 60_000);

  test("an answer of a Chrome that ended while the answer was on its way is no answer: that view asks again", async () => {
    ended.length = 0;
    // The moment between an answer and its arrival cannot be met on purpose, so the Chrome is ended exactly then.
    const inner = video as unknown as {
      call(host: object, method: string, ...rest: unknown[]): Promise<unknown>;
      over(host: object): void;
    };
    const call = inner.call;
    inner.call = async function (this: unknown, host, method, ...rest) {
      const answer = await call.call(this, host, method, ...rest);
      if (method === "offer") inner.over(host);
      return answer;
    };
    try {
      const v = await videoViewer(browser);
      expect(await asked(video.offer("next", v.offer, []))).toEqual(STOPPED);
    } finally {
      inner.call = call;
    }
    // Whoever watched is told, whoever asked is told by their own question, and nothing is left running.
    expect(ended).toEqual([{ ids: ["late"], reason: STOPPED.reason }]);
    expect(video.active).toBe(false);
    await leave(...browser.contexts().flatMap((c) => c.pages()));
    expect((await (await watch("next")).look(300, 300))?.colour).toBe("blue");
    await video.stopAll();
  }, 60_000);

  test("let go while it was still starting, and asked again at once: the new Chrome stays the agent's to end", async () => {
    await leave(...browser.contexts().flatMap((c) => c.pages()));
    ended.length = 0;
    const [a, b] = [await videoViewer(browser), await videoViewer(browser)];
    // One Chrome is starting; it is let go (as when the connection to the server breaks); another is asked for.
    const first = asked(video.offer("a", a.offer, []));
    const stopping = video.stopAll();
    const second = video.offer("b", b.offer, []);
    await stopping;
    const came = await first;
    await b.answer(await second);
    await waitFor("pictures", async () => (await b.seen()) > 3);
    // (Long enough for the first one's end to have been heard.)
    await Bun.sleep(500);
    // The agent knows the Chrome that films, so it ends with its last viewer: nothing that sees the screen runs on.
    expect(video.active).toBe(true);
    const filming = await (video as unknown as { host: Promise<{ browser: Browser }> }).host;
    await video.end("b");
    await waitFor("the hidden Chrome to go", () => !video.active, 5000);
    await waitFor("its process to end", () => !filming.browser.isConnected(), 5000);
    // Whoever asked the one that was let go asks again, told in words, like anyone whose video stopped.
    expect(came).toEqual(STOPPED);
    expect(ended).toEqual([]);
  }, 60_000);

  test("a question the page cannot answer is that view's alone: it is told in words for people and asks again, and who watches goes on watching", async () => {
    await leave(...browser.contexts().flatMap((c) => c.pages()));
    ended.length = 0;
    logged.length = 0;
    const v = await watch("steady");
    const filming = await filmingNow();
    const before2 = await captures();
    expect(await asked(video.offer("garbled", "this is no offer", []))).toEqual({ reason: "The picture could not start.", again: true });
    // The fault's own words are in the log, for whoever looks after the computer.
    expect(logged.join("\n")).toContain("setRemoteDescription");
    // Nothing of the question that failed is kept in that Chrome: a view that asks again and again leaves nothing behind.
    expect(await captures()).toBe(before2);
    // A viewer who leaves while it is asked is no fault: nobody is told to ask again, and nothing is logged.
    logged.length = 0;
    const leaver = await videoViewer(browser);
    const leaving = asked(video.offer("leaver", leaver.offer, []));
    await video.end("leaver");
    expect(await leaving).toEqual({ reason: "The picture could not start.", again: false });
    expect(logged).toEqual([]);
    // Whichever reached the page first, their goodbye or their question: nothing of them stays.
    await waitFor("the page to let go of the one who left", async () => (await captures()) === before2, 5000);
    // And one who leaves in the middle of their question, at a moment when what the page waits for will never come
    // (a connection that is closed under a question may leave it hanging: made to, here). They are answered at once.
    const hang = (on: boolean) =>
      filming.cdp.send("Runtime.evaluate", {
        expression: `(() => {
          const p = RTCPeerConnection.prototype;
          if (${on}) { p.realSet = p.setLocalDescription; p.setLocalDescription = () => new Promise(() => {}); }
          else if (p.realSet) { p.setLocalDescription = p.realSet; delete p.realSet; }
        })()`,
      });
    await hang(true);
    try {
      const slow = await videoViewer(browser);
      const midway = asked(video.offer("midway", slow.offer, []));
      await waitFor("the page to be at their question", async () => (await captures()) === before2 + 1, 5000);
      const at = Date.now();
      await video.end("midway");
      expect(await midway).toEqual({ reason: "The picture could not start.", again: false });
      expect(Date.now() - at).toBeLessThan(2000);
      expect(logged).toEqual([]);
      expect(await captures()).toBe(before2);
    } finally {
      await hang(false);
    }
    // It was no fault of the Chrome that films: the same one goes on, and so do its viewer's pictures.
    const before = await v.seen();
    await waitFor("more pictures", async () => (await v.seen()) > before + 3);
    expect(await filmingNow()).toBe(filming);
    expect(ended).toEqual([]);
    await video.end("steady");
  }, 60_000);

  test("its page crashes while the browser stays: that Chrome goes like any that films nothing, and whoever watched asks again", async () => {
    await leave(...browser.contexts().flatMap((c) => c.pages()));
    ended.length = 0;
    const v = await watch("crash");
    const filming = await filmingNow();
    // The agent leaves at the very moment the viewers are told: it waits for this Chrome too, which is on its way out.
    const left: { stillThere?: Promise<boolean> } = {};
    atEnd = () => {
      atEnd = null;
      left.stillThere = video.stopAll().then(() => filming.browser.isConnected());
    };
    // DIAGNOSTIC (a draft pull request, never merged): what Chrome says when its page is crashed.
    const diag = process.env.OPENBOT_DIAG_DIR;
    const t0 = Date.now();
    const seen: string[] = [];
    if (diag) {
      filming.cdp.on("Inspector.targetCrashed", () => seen.push(`Inspector.targetCrashed at ${Date.now() - t0} ms`));
      filming.browser.on("disconnected", () => seen.push(`browser disconnected at ${Date.now() - t0} ms`));
      for (const p of filming.browser.contexts().flatMap((c) => c.pages()))
        p.on("crash", () => seen.push(`page crash event at ${Date.now() - t0} ms (${p.url()})`));
      seen.push(
        `pages: ${filming.browser
          .contexts()
          .flatMap((c) => c.pages())
          .map((p) => p.url())
          .join(", ")}`,
      );
    }
    void filming.cdp
      .send("Page.crash")
      .then((r) => seen.push(`Page.crash answered ${JSON.stringify(r)} at ${Date.now() - t0} ms`))
      .catch((e) => seen.push(`Page.crash failed: ${e instanceof Error ? e.message : e} at ${Date.now() - t0} ms`));
    try {
      await waitFor("the viewer to be told", () => ended.length > 0, 8000);
    } catch (err) {
      if (diag) {
        const ps = () =>
          Bun.spawnSync([
            "sh",
            "-c",
            "ps -eo pid,ppid,stat,etime,pcpu,args | grep -i -E 'chrom|crashpad' | grep -v grep | cut -c1-220",
          ]).stdout.toString();
        const at8 = ps();
        // How long until Chrome says the page crashed, if it ever does.
        const late = Date.now();
        while (Date.now() - late < 60_000 && !seen.some((s) => s.includes("crash event") || s.includes("targetCrashed")))
          await Bun.sleep(200);
        const report = {
          version: filming.browser.version(),
          connected: filming.browser.isConnected(),
          seen,
          logged,
          ended,
          ptraceScope: Bun.spawnSync(["cat", "/proc/sys/kernel/yama/ptrace_scope"]).stdout.toString().trim(),
          processesAt8s: at8,
          processesAfter: ps(),
        };
        writeFileSync(join(diag, "crash.json"), JSON.stringify(report, null, 2));
        console.log("DIAG crash", JSON.stringify(report));
      }
      throw err;
    }
    expect(ended).toEqual([{ ids: ["crash"], reason: STOPPED.reason }]);
    expect(await left.stillThere).toBe(false);
    expect(video.active).toBe(false);
    await leave(v.page);
    expect((await (await watch("crash")).look(300, 300))?.colour).toBe("blue");
  }, 60_000);

  test("its page stops answering: a question is not left waiting, that Chrome goes and the views ask again", async () => {
    ended.length = 0;
    const filming = await filmingNow();
    void filming.cdp.send("Runtime.evaluate", { expression: "for (;;) {}" }).catch(() => {});
    const v = await videoViewer(browser);
    const at = Date.now();
    expect(await asked(video.offer("hang", v.offer, []))).toEqual(STOPPED);
    // (In time for the server, which waits twenty seconds for an answer.)
    expect(Date.now() - at).toBeLessThan(9000);
    expect(ended).toEqual([{ ids: ["crash"], reason: STOPPED.reason }]);
    await waitFor("that Chrome to go", () => !filming.browser.isConnected(), 5000);
    expect(video.active).toBe(false);
    await leave(...browser.contexts().flatMap((c) => c.pages()));
  }, 60_000);

  test("its page stops answering and its last viewer leaves: it is not left filming for nobody", async () => {
    ended.length = 0;
    await watch("last");
    const filming = await filmingNow();
    void filming.cdp.send("Runtime.evaluate", { expression: "for (;;) {}" }).catch(() => {});
    await Bun.sleep(200);
    // The goodbye to the page is never answered: the wait for it ends, and so does that Chrome.
    await video.end("last");
    await waitFor("that Chrome to go", () => !filming.browser.isConnected(), 5000);
    expect(video.active).toBe(false);
    expect(ended).toEqual([]);
    await leave(...browser.contexts().flatMap((c) => c.pages()));
  }, 60_000);

  test("a screen that is never taken, by a Chrome that then answers nobody: the view is told at once, and that Chrome still goes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-screen-video-"));
    // The real browser, but nobody answers its question which screen to share: the screen's name it is told is no screen's.
    const asking = join(dir, "browser-that-asks");
    writeFileSync(
      asking,
      `#!/bin/sh\necho $$ > "${dir}/pid"\nexec "${chrome?.executable}" "$@" --auto-select-desktop-capture-source=NoSuchScreen\n`,
    );
    chmodSync(asking, 0o755);
    const never = new ScreenVideo({
      home: dir,
      executable: () => asking,
      screen: () => SCREEN,
      driver: () => driver,
      onEnded: () => {},
      sandbox: SANDBOX,
      startMs: 8000,
    });
    const v = await videoViewer(browser);
    const at = Date.now();
    const told = asked(never.offer("never", v.offer, []));
    // Once it runs and waits for an answer about the screen, it stops in its tracks: asked to end, it will not answer either.
    const pid = await waitFor(
      "that Chrome to be started",
      () => existsSync(join(dir, "pid")) && Number(readFileSync(join(dir, "pid"), "utf8")),
    );
    await Bun.sleep(3000);
    process.kill(pid, "SIGSTOP");
    try {
      expect(await told).toEqual({ reason: "This computer's screen could not be taken as video.", again: true });
      // When its start ran out, not when it was gone. (The server waits twenty seconds for an answer.)
      expect(Date.now() - at).toBeLessThan(12_000);
      expect(never.active).toBe(false);
    } finally {
      process.kill(pid, "SIGCONT");
    }
    // It is on its way out, and whoever leaves waits until it is gone.
    await never.stopAll();
    expect(() => process.kill(pid, 0)).toThrow();
    await leave(v.page);
  }, 60_000);

  test("the agent leaves while a Chrome is still starting, and the start then fails: that Chrome is waited for all the same", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-screen-video-"));
    // The real browser again, asked which screen to share by nobody: its start runs out after it was let go.
    const asking = join(dir, "browser-that-asks");
    writeFileSync(
      asking,
      `#!/bin/sh\necho $$ > "${dir}/pid"\nexec "${chrome?.executable}" "$@" --auto-select-desktop-capture-source=NoSuchScreen\n`,
    );
    chmodSync(asking, 0o755);
    const never = new ScreenVideo({
      home: dir,
      executable: () => asking,
      screen: () => SCREEN,
      driver: () => driver,
      onEnded: () => {},
      sandbox: SANDBOX,
      startMs: 4000,
    });
    const v = await videoViewer(browser);
    const told = asked(never.offer("never", v.offer, []));
    const pid = await waitFor(
      "that Chrome to be started",
      () => existsSync(join(dir, "pid")) && Number(readFileSync(join(dir, "pid"), "utf8")),
    );
    await Bun.sleep(1500);
    // It leaves now; the start fails two seconds later, and only then is that Chrome ended.
    await never.stopAll();
    expect(() => process.kill(pid, 0)).toThrow();
    expect(await told).toEqual({ reason: "This computer's screen could not be taken as video.", again: true });
    await leave(v.page);
  }, 60_000);

  test("stopped twice in one breath, the second waits like the first: nothing is said to be gone that is still going", async () => {
    await watch("twice");
    const filming = await filmingNow();
    const first = video.stopAll();
    await video.stopAll();
    expect(filming.browser.isConnected()).toBe(false);
    await first;
    await leave(...browser.contexts().flatMap((c) => c.pages()));
  }, 60_000);

  test("the screen is looked at anew when a video of it starts and when its owner takes it: it may be another size by then", async () => {
    await leave(...browser.contexts().flatMap((c) => c.pages()));
    // A computer whose screen changes behind the agent's back. (The screen here stays as it is: what changes is what
    // the agent finds when it looks, which is all this is about.) At first it knows of no screen at all.
    let found = { ...SCREEN };
    let known: typeof SCREEN | null = null;
    let looks = 0;
    let answers = true;
    const sized = new ScreenVideo({
      home: mkdtempSync(join(tmpdir(), "openbot-screen-video-")),
      executable: () => chrome?.executable ?? null,
      screen: () => known,
      // A look takes its time, longer than a browser needs to start: nothing may go ahead of it with an old size.
      look: async () => {
        looks++;
        if (!answers) await new Promise(() => {});
        await Bun.sleep(1500);
        known = { ...found };
      },
      driver: () => driver,
      onEnded: () => {},
      sandbox: SANDBOX,
    });
    try {
      // A screen that was not known is looked for before anyone is told that there is none.
      const a = await videoViewer(browser);
      await a.answer(await sized.offer("a", a.offer, []));
      await waitFor("pictures", async () => (await a.seen()) > 3);
      expect(looks).toBe(1);
      expect(await a.look(300, 300)).toMatchObject({ width: 1280, height: 800 });

      // The screen is half as big now. Its owner takes it: the middle of the picture is the middle of that screen,
      // also for what their hand does while the look is still on its way.
      found = { width: 640, height: 400, scale: 1 };
      sized.control("a", true);
      await say(a, { kind: "move", x: 640, y: 400 }, "pointer");
      await waitFor("the pointer", async () => (await driver.position()).x === 320, 5000);
      expect(await driver.position()).toEqual({ x: 320, y: 200 });
      expect(looks).toBe(2);

      // A video that starts now is made at the size the screen has now: it is big again.
      await sized.stopAll();
      await leave(a.page);
      found = { ...SCREEN };
      const b = await videoViewer(browser);
      await b.answer(await sized.offer("b", b.offer, []));
      await waitFor("pictures", async () => (await b.seen()) > 3);
      expect(looks).toBe(3);
      expect(await b.look(300, 300)).toMatchObject({ width: 1280, height: 800 });
      await sized.stopAll();
      await leave(b.page);

      // A look that never ends holds nobody up for good: what was known is used.
      answers = false;
      const c = await videoViewer(browser);
      const at = Date.now();
      await c.answer(await sized.offer("c", c.offer, []));
      await waitFor("pictures", async () => (await c.seen()) > 3);
      expect(Date.now() - at).toBeLessThan(11_000);
      expect(await c.look(300, 300)).toMatchObject({ width: 1280, height: 800 });
    } finally {
      await sized.stopAll();
    }
  }, 90_000);

  test("what an owner's hand does waits for a slow desktop as it does for a slow page: moves folded, a limit, a release never dropped", async () => {
    await leave(...browser.contexts().flatMap((c) => c.pages()));
    // A desktop that takes a tenth of a second for each thing a hand does.
    const done: string[] = [];
    const slowly = async (what: string) => {
      await Bun.sleep(100);
      done.push(what);
    };
    const hand = {
      move: (p) => slowly(`move ${p.x},${p.y}`),
      button: (p, _button, down) => slowly(`${down ? "down" : "up"} ${p.x},${p.y}`),
      key: (keys, how) => slowly(`key ${keys.join("+")} ${how}`),
      type: (text) => slowly(`type ${text}`),
    } as InputDriver;
    const slow = new ScreenVideo({
      home: mkdtempSync(join(tmpdir(), "openbot-screen-video-")),
      executable: () => chrome?.executable ?? null,
      screen: () => SCREEN,
      driver: () => hand,
      onEnded: () => {},
      sandbox: SANDBOX,
    });
    try {
      const v = await videoViewer(browser);
      await v.answer(await slow.offer("a", v.offer, []));
      await waitFor("pictures", async () => (await v.seen()) > 3);
      slow.control("a", true);

      // One sweep of the hand is a hundred places, then a press and its release: the desktop is told where the hand
      // ended, not every place on the way, and the press lands there without waiting for all of them.
      for (let i = 1; i <= 100; i++) await say(v, { kind: "move", x: i * 10, y: 100 });
      await say(v, { kind: "down", x: 1000, y: 100 });
      await say(v, { kind: "up", x: 1000, y: 100 });
      await waitFor("the release", () => done.includes("up 1000,100"), 15_000);
      const moves = done.filter((d) => d.startsWith("move"));
      expect(moves.length).toBeLessThan(15);
      expect(moves.at(-1)).toBe("move 1000,100");
      expect(done.slice(-2)).toEqual(["down 1000,100", "up 1000,100"]);

      // Sixty keys far ahead of what it can take, with a button held: what is too far ahead is dropped, and the
      // release is not, whatever waits before it.
      done.length = 0;
      await say(v, { kind: "down", x: 500, y: 300 });
      for (let i = 0; i < 60; i++) await say(v, { kind: "key", key: "a" });
      await say(v, { kind: "up", x: 500, y: 300 });
      await waitFor("the release", () => done.includes("up 500,300"), 15_000);
      expect(done[0]).toBe("down 500,300");
      expect(done.at(-1)).toBe("up 500,300");
      const keys = done.filter((d) => d.startsWith("key")).length;
      expect(keys).toBeGreaterThan(20);
      expect(keys).toBeLessThanOrEqual(31);

      // Control ends while a press still waits for its turn: it is let go after the press, not before it
      // (let go first, there would be nothing to let go of yet, and the button would stay down for good).
      done.length = 0;
      for (let i = 0; i < 5; i++) await say(v, { kind: "key", key: "b" });
      await say(v, { kind: "down", x: 200, y: 200 });
      await Bun.sleep(150);
      expect(done.some((d) => d.startsWith("down"))).toBe(false);
      slow.control("a", false);
      await waitFor("the release", () => done.some((d) => d.startsWith("up")), 5000);
      expect(done.filter((d) => !d.startsWith("key"))).toEqual(["down 200,200", "up 200,200"]);

      // The agent leaves while a button is held: it is let go by the time the agent is done, not some time after
      // (an agent that has left lets go of nothing).
      done.length = 0;
      slow.control("a", true);
      await say(v, { kind: "down", x: 300, y: 300 });
      await waitFor("the press", () => done.includes("down 300,300"), 5000);
      await slow.stopAll();
      expect(done).toEqual(["down 300,300", "up 300,300"]);
    } finally {
      await slow.stopAll();
    }
  }, 90_000);

  test("one that could not start after it was let go takes nothing of the next one with it either", async () => {
    await leave(...browser.contexts().flatMap((c) => c.pages()));
    // A computer whose browser is found only at the second look.
    let looks = 0;
    const other = new ScreenVideo({
      home: mkdtempSync(join(tmpdir(), "openbot-screen-video-")),
      executable: () => (looks++ === 0 ? null : (chrome?.executable ?? null)),
      screen: () => SCREEN,
      driver: () => null,
      onEnded: () => {},
      idleMs: 400,
      sandbox: SANDBOX,
    });
    try {
      const [a, b] = [await videoViewer(browser), await videoViewer(browser)];
      const first = asked(other.offer("a", a.offer, []));
      const stopping = other.stopAll();
      const second = other.offer("b", b.offer, []);
      await stopping;
      expect(await first).toEqual({ reason: "This computer has no browser yet, and its desktop is shown with one.", again: false });
      await b.answer(await second);
      await waitFor("pictures", async () => (await b.seen()) > 3);
      expect(other.active).toBe(true);
    } finally {
      await other.stopAll();
    }
  }, 60_000);
});

/** On Linux a hidden Chrome is started only where there is a screen to ask first: without one, a start ends before its browser. */
const reachesBrowser = process.platform !== "linux" || !!process.env.DISPLAY;

describe("a hidden Chrome that could not start", () => {
  test("is forgotten at once: asked again, it is started anew, not answered from what failed before", async () => {
    let executable: string | null = null;
    let starts = 0;
    const said: string[] = [];
    const video = new ScreenVideo({
      home: mkdtempSync(join(tmpdir(), "openbot-screen-video-")),
      executable: () => {
        starts++;
        return executable;
      },
      screen: () => SCREEN,
      driver: () => null,
      onEnded: () => {},
      log: (line) => said.push(line),
    });
    const none = { reason: "This computer has no browser yet, and its desktop is shown with one.", again: false };
    const ask = () =>
      video.offer("v", "v=0", []).then(
        () => "answered",
        (err: Error & { again?: boolean }) => ({ reason: err.message, again: err.again === true }),
      );
    expect(await ask()).toEqual(none);
    expect(video.active).toBe(false);
    // The computer gets a browser meanwhile (here: one that is not there, which is another fault than "none").
    executable = "/nowhere/chrome";
    const next = await ask();
    expect(starts).toBe(2);
    // Another fault than "none", told in words for people; the program's own words are for the log.
    expect(next).toEqual({ reason: "This computer's screen could not be taken as video.", again: true });
    expect(said.length).toBeGreaterThan(0);
    for (const line of said) expect(line).toStartWith("desktop video: ");
    // (Which browser could not be started is said further down in the fault's words: it is still in the line.)
    if (reachesBrowser) expect(said.join("\n")).toContain("/nowhere/chrome");
    expect(video.active).toBe(false);
  }, 30_000);

  // (Not on Windows: the stand-in is a shell script.)
  test.skipIf(process.platform === "win32" || !reachesBrowser)(
    "one that is slow to start: the view is told to ask again before the server stops waiting, and finds the same start; one that never films is ended",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "openbot-screen-video-"));
      // A browser that starts and then says nothing, for longer than anyone waits.
      const stuck = join(dir, "stuck-browser");
      writeFileSync(stuck, `#!/bin/sh\necho $$ > "${dir}/pid"\nexec sleep 120\n`);
      chmodSync(stuck, 0o755);
      let starts = 0;
      const video = new ScreenVideo({
        home: dir,
        executable: () => {
          starts++;
          return stuck;
        },
        screen: () => SCREEN,
        driver: () => null,
        onEnded: () => {},
        startMs: 17_000,
      });
      const ask = (id: string) =>
        video.offer(id, "v=0", []).then(
          () => null,
          (err: Error & { again?: boolean }) => ({ reason: err.message, again: err.again === true }),
        );
      const at = Date.now();
      // The server waits twenty seconds and then says "The computer is not answering": this computer's own word comes first.
      expect(await ask("v1")).toEqual({ reason: "The picture could not start.", again: true });
      expect(Date.now() - at).toBeLessThan(15_000);
      // The start goes on, and whoever asks again finds it: no second one is begun.
      expect(video.active).toBe(true);
      const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
      expect(() => process.kill(pid, 0)).not.toThrow();
      expect(await ask("v2")).toEqual({ reason: "This computer's screen could not be taken as video.", again: true });
      expect(starts).toBe(1);
      expect(Date.now() - at).toBeLessThan(21_000);
      expect(video.active).toBe(false);
      // And what was started is not left running.
      await waitFor("the stand-in browser to be ended", () => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      });
    },
    45_000,
  );
});

// What the agent tells the server when a view's question came to nothing. (No screen is needed for this: the
// video is a stand-in, the agent's own connection is the real one, with nothing at its other end.)
describe("a view that asked for a desktop's video and got none", () => {
  const logged: string[] = [];
  const told = async (offer: () => Promise<string>) => {
    const sent: ComputerToServer[] = [];
    logged.length = 0;
    const conn = new Connection(
      { server: "http://127.0.0.1:9", computerId: "c", name: "c", token: "t" },
      {} as ComputerInfo,
      { desktop: { screen: true } } as unknown as ComputerCapabilities,
      (line) => logged.push(line),
      () => {},
    );
    Object.assign(conn, { ws: { readyState: WebSocket.OPEN, send: (text: string) => sent.push(JSON.parse(text)) } });
    conn.screen = { offer } as unknown as ScreenVideo;
    (conn as unknown as { handle(msg: object): void }).handle({ t: "stream.offer", id: "v1", sdp: "v=0" });
    await waitFor("the agent's word", () => sent.length > 0, 2000);
    return sent;
  };

  test("a video that stopped by itself: the view is told that asking again helps", async () => {
    expect(
      await told(async () => {
        throw new VideoStopped();
      }),
    ).toEqual([{ t: "stream.ended", id: "v1", reason: "The video of this desktop stopped.", again: true }]);
  });

  test("a reason that asking again does not mend is said as it is, and is not asked for again", async () => {
    expect(
      await told(async () => {
        throw new NoVideo("This computer does not let OpenBot see its screen.", false);
      }),
    ).toEqual([{ t: "stream.ended", id: "v1", reason: "This computer does not let OpenBot see its screen." }]);
  });

  test("a fault in a program's own words never reaches the view: it gets words for people and asks again; the fault's own are in the log", async () => {
    expect(
      await told(async () => {
        throw new TypeError("Cannot read properties of undefined (reading 'send')\n    at offer (/somewhere/screen-video.ts:226:14)");
      }),
    ).toEqual([{ t: "stream.ended", id: "v1", reason: "The picture could not start.", again: true }]);
    expect(logged.join("\n")).toContain("Cannot read properties of undefined");
  });

  test("an answer goes to the view", async () => {
    expect(await told(async () => "v=0 answer")).toEqual([{ t: "stream.answer", id: "v1", sdp: "v=0 answer" }]);
  });
});
