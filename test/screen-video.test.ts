// A desktop as video, made by a hidden Chrome of the agent's own (src/computer/screen-video.ts),
// on a real screen: CI runs it under Xvfb. The viewer is a real browser page; what the owner's
// mouse and keyboard do is read back by a window of the test's own on that screen.
// (It never runs on a developer's own screen: that would film it.)

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type CDPSession, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { Connection } from "../src/computer/connection.ts";
import { X11Driver } from "../src/computer/drivers/x11.ts";
import { ScreenVideo, VideoStopped } from "../src/computer/screen-video.ts";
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
      onEnded: (ids, reason) => ended.push({ ids, reason }),
      idleMs: 400,
      sandbox: SANDBOX,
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

describe("a hidden Chrome that could not start", () => {
  test("is forgotten at once: asked again, it is started anew, not answered from what failed before", async () => {
    let executable: string | null = null;
    let starts = 0;
    const video = new ScreenVideo({
      home: mkdtempSync(join(tmpdir(), "openbot-screen-video-")),
      executable: () => {
        starts++;
        return executable;
      },
      screen: () => SCREEN,
      driver: () => null,
      onEnded: () => {},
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
    expect(next).not.toEqual(none);
    expect(video.active).toBe(false);
  }, 30_000);
});

// What the agent tells the server when a view's question came to nothing. (No screen is needed for this: the
// video is a stand-in, the agent's own connection is the real one, with nothing at its other end.)
describe("a view that asked for a desktop's video and got none", () => {
  const told = async (offer: () => Promise<string>) => {
    const sent: ComputerToServer[] = [];
    const conn = new Connection(
      { server: "http://127.0.0.1:9", computerId: "c", name: "c", token: "t" },
      {} as ComputerInfo,
      { desktop: { screen: true } } as unknown as ComputerCapabilities,
      () => {},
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

  test("anything else is said as it is, and is not asked for again", async () => {
    expect(
      await told(async () => {
        throw new Error("This computer does not let OpenBot see its screen.");
      }),
    ).toEqual([{ t: "stream.ended", id: "v1", reason: "This computer does not let OpenBot see its screen." }]);
  });

  test("an answer goes to the view", async () => {
    expect(await told(async () => "v=0 answer")).toEqual([{ t: "stream.answer", id: "v1", sdp: "v=0 answer" }]);
  });
});
