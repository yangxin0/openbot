// Live view on the computer: what a view of a bot's tab says (the browser is not open, the
// page is stuck, it asks something), the pictures it has ready for the video of whoever
// watches (following tab switches, a screenshot when none comes, never one of the tab
// before), and the owner's mouse and keyboard: applied in order, only for whoever is in
// control, and let go when control ends. What makes the video is a stand-in here that writes
// down the pictures it is given; the real one is in browser-video.test.ts.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserManager } from "../src/computer/browser.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { type VideoMaker, ViewManager } from "../src/computer/view.ts";
import type { ComputerToServer } from "../src/shared/protocol.ts";
import { withSize } from "../src/shared/view-input.ts";

const chrome = detectBrowser(null, realEnv());

type Maybe<T> = T | undefined | null | false;

/** Waits until `fn` gives something (it may ask the page, and so be asynchronous). */
async function waitFor<T>(fn: () => Maybe<T> | Promise<Maybe<T>>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

/** A stand-in for what makes the video: it writes down the pictures it is given, and keeps the newest of each view as the real one does. */
function recorder() {
  const pictures: { view: string; n: number; data: string }[] = [];
  const calls: string[] = [];
  const kept = new Set<string>();
  let said: (id: string, text: string) => void = () => {};
  let lost: (id: string) => void = () => {};
  const video: VideoMaker = {
    offer: async (_bot, id, view) => {
      calls.push(`offer ${id} ${view}`);
      return "the answer";
    },
    point: (id, view) => void calls.push(`point ${id} ${view}`),
    frame: async (_bot, view, n, data) => {
      pictures.push({ view, n, data });
      calls.push(`picture ${view}`);
      kept.add(view);
    },
    again: async (_bot, view) => {
      calls.push(`again ${view}`);
      return kept.has(view);
    },
    forget: (_bot, view) => {
      calls.push(`forget ${view}`);
      kept.delete(view);
    },
    end: (id) => void calls.push(`end ${id}`),
    stopAll: () => {},
  };
  return {
    pictures,
    calls,
    kept,
    make: (s: typeof said, l: typeof lost) => {
      said = s;
      lost = l;
      return video;
    },
    /** What a viewer's connection says, and that its video ended on this computer. */
    says: (id: string, text: string) => said(id, text),
    loses: (id: string) => lost(id),
  };
}

/** The size a JPEG says it has. */
function jpegSize(base64: string): { width: number; height: number } {
  const b = Buffer.from(base64, "base64");
  for (let i = 2; i < b.length - 9; ) {
    const marker = b[i + 1] as number;
    if (b[i] !== 0xff) throw new Error("not a JPEG");
    if (marker >= 0xc0 && marker <= 0xc3) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error("no size in the JPEG");
}

describe.skipIf(!chrome)("browser view", () => {
  let dir: string;
  let bm: BrowserManager;
  const site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) =>
      new Response(
        new URL(req.url).pathname === "/other"
          ? "<!doctype html><title>Other</title><h1 style='color:red'>Other tab</h1>"
          : new URL(req.url).pathname === "/pick"
            ? `<!doctype html><title>Pick</title><body style="margin:40px;font:20px sans-serif"><select id="s" style="font:20px sans-serif"><option>Apple</option><option>Banana</option><option>Cherry</option></select><p id="v">Apple</p><script>s.onchange=()=>{v.textContent=s.value}</script>`
            : new URL(req.url).pathname === "/drag"
              ? // A box that follows the pointer while it is pressed, as a slider or a puzzle piece does. Like those, it
                // keeps the browser from selecting: a press on what is selected is, on Linux, the start of a drag of it.
                `<!doctype html><title>Drag</title><body style="margin:0"><div id="box" style="position:absolute;left:20px;top:20px;width:60px;height:60px;background:#c00"></div><p id="where" style="margin-top:120px">not moved</p>
               <script>let held=false;box.ondblclick=()=>{where.textContent="double click"};box.onmousedown=(e)=>{e.preventDefault();held=true};document.onmousemove=(e)=>{if(held)box.style.left=(e.clientX-30)+"px"};document.onmouseup=(e)=>{if(held){held=false;where.textContent="dropped at "+e.clientX}}</script>`
              : new URL(req.url).pathname === "/sign-in"
                ? `<!doctype html><title>Sign in</title><body style="margin:0"><input id="u" value="me@example" style="position:absolute;left:0;top:0;width:200px;height:40px"><iframe src="/inner" style="position:absolute;left:0;top:60px;width:300px;height:120px;border:0"></iframe><p id="t" style="position:absolute;top:200px">Copy this line</p>`
                : new URL(req.url).pathname === "/inner"
                  ? `<!doctype html><body style="margin:0"><input id="p" type="password" style="position:absolute;left:0;top:0;width:200px;height:40px">`
                  : new URL(req.url).pathname === "/ask"
                    ? `<!doctype html><title>Ask</title><body style="margin:0"><button style="width:200px;height:60px" onclick="v.textContent = 'said ' + confirm('Delete it?')">Delete</button><p id="v">nothing</p>`
                    : `<!doctype html><title>Counter</title><p id="n">0</p><button onclick="n.textContent=+n.textContent+1">Add</button>`,
        { headers: { "content-type": "text/html" } },
      ),
  });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "openbot-view-"));
    bm = new BrowserManager(chrome, dir, { headless: true });
  });
  afterAll(async () => {
    await bm.closeAll();
    site.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }, 15_000);

  test("a view opened before the bot's browser waits for it, then has its pictures", async () => {
    const sent: ComputerToServer[] = [];
    const video = recorder();
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "v0", botId: "late" });
    expect(await waitFor(() => sent[0])).toEqual({ t: "view.state", id: "v0", state: "no-browser" });
    // Whoever asks for its video meanwhile gets no answer and no complaint: there is nothing to make it with.
    await views.offer({ t: "stream.offer", id: "sv0", sdp: "an offer", relay: null, view: "v0" }, []);
    await Bun.sleep(700);
    expect(sent).toHaveLength(1); // said once, and the view goes on
    expect(video.calls).toEqual([]);

    await bm.exec("late", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    await waitFor(() => video.pictures[0]);
    expect(sent.filter((m) => m.t === "view.state").map((m) => m.state)).toEqual(["no-browser", "live"]);
    // Nothing of a view ever goes to the server as a picture.
    expect(sent.every((m) => m.t === "view.state")).toBe(true);
    views.stopAll();
  }, 30_000);

  test("a page that sits still gives one picture; it is shown again now and then, and whoever joins gets it", async () => {
    await bm.exec("still", "navigate", { url: `http://127.0.0.1:${site.port}/other` });
    await Bun.sleep(500);
    const sent: ComputerToServer[] = [];
    const video = recorder();
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "s1", botId: "still" });
    const first = await waitFor(() => video.pictures[0]);
    await waitFor(() => video.calls.filter((c) => c === "again s1").length >= 2, 5000);
    expect(video.pictures).toHaveLength(1);

    // Someone joins: their offer is answered, and the newest picture is shown in their video.
    const shown = video.calls.filter((c) => c === "again s1").length;
    await views.offer({ t: "stream.offer", id: "sv1", sdp: "an offer", relay: null, view: "s1" }, []);
    expect(sent.at(-1)).toEqual({ t: "stream.answer", id: "sv1", sdp: "the answer" });
    await waitFor(() => video.calls.filter((c) => c === "again s1").length > shown);
    // What makes the video has nothing of this view (it started anew): it is given the picture again.
    video.kept.clear();
    await views.offer({ t: "stream.offer", id: "sv2", sdp: "an offer", relay: null, view: "s1" }, []);
    await waitFor(() => video.pictures.length === 2);
    expect(video.pictures[1]?.data).toBe(first.data);
    expect(video.pictures[1]?.n).toBeGreaterThan(first.n);
    views.stopAll();
  }, 30_000);

  test("the owner drags something on the page: press, move, release", async () => {
    await bm.exec("drag", "navigate", { url: `http://127.0.0.1:${site.port}/drag` });
    const page = bm.activePage("drag")!;
    const views = new ViewManager(
      () => {},
      () => bm,
    );
    views.start({ t: "view.start", id: "g0", botId: "drag" });
    await views.input("g0", { kind: "move", x: 50, y: 50 });
    await views.input("g0", { kind: "down", x: 50, y: 50 });
    await views.input("g0", { kind: "move", x: 200, y: 55 });
    expect(await page.locator("#where").textContent()).toBe("not moved"); // still held
    await views.input("g0", { kind: "up", x: 300, y: 50 });
    expect(await page.locator("#where").textContent()).toBe("dropped at 300");
    expect(await page.locator("#box").evaluate((el) => (el as HTMLElement).style.left)).toBe("270px");

    // Two presses in one place, the second counted, are a double click to the page.
    for (const count of [undefined, 2]) {
      await views.input("g0", { kind: "down", x: 300, y: 50, ...(count ? { count } : {}) });
      await views.input("g0", { kind: "up", x: 300, y: 50, ...(count ? { count } : {}) });
    }
    expect(await page.locator("#where").textContent()).toBe("double click");
    views.stopAll();
  }, 30_000);

  test("a password field is known, also in a frame; copied text comes back, a password never", async () => {
    await bm.exec("sign", "navigate", { url: `http://127.0.0.1:${site.port}/sign-in` });
    const page = bm.activePage("sign")!;
    const sent: ComputerToServer[] = [];
    const video = recorder();
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "p0", botId: "sign" });
    const fields = () => sent.flatMap((m) => (m.t === "view.focus" ? [m.field] : []));
    const copied = () => sent.flatMap((m) => (m.t === "view.copied" ? [m.text] : []));
    await waitFor(() => video.pictures[0]);
    const click = async (x: number, y: number) => {
      await views.input("p0", { kind: "down", x, y });
      await views.input("p0", { kind: "up", x, y });
    };
    await click(50, 20);
    await waitFor(() => fields().at(-1) === "text");
    await click(50, 80); // inside the frame
    await waitFor(() => fields().at(-1) === "password");
    await views.input("p0", { kind: "type", text: "hunter2" });
    await page.frames()[1].evaluate(() => (document.querySelector("#p") as HTMLInputElement).select());
    await views.input("p0", { kind: "key", key: "Control+c" });
    expect(copied()).toEqual([]);

    await page.evaluate(() => {
      const u = document.querySelector("#u") as HTMLInputElement;
      u.focus();
      u.setSelectionRange(0, 2);
    });
    await views.input("p0", { kind: "key", key: "Control+c" });
    await page.evaluate(() => {
      (document.activeElement as HTMLElement).blur();
      getSelection()!.selectAllChildren(document.querySelector("#t")!);
    });
    await views.input("p0", { kind: "key", key: "Meta+c" });
    expect(copied()).toEqual(["me", "Copy this line"]);
    views.stopAll();
  }, 30_000);

  test("what is held down when the view ends is let go", async () => {
    await bm.exec("drag2", "navigate", { url: `http://127.0.0.1:${site.port}/drag` });
    const page = bm.activePage("drag2")!;
    const views = new ViewManager(
      () => {},
      () => bm,
      undefined,
      recorder().make,
    );
    views.start({ t: "view.start", id: "h0", botId: "drag2" });
    await views.input("h0", { kind: "down", x: 50, y: 50, mods: ["Shift"] });
    await views.input("h0", { kind: "move", x: 120, y: 50 });
    views.stop("h0");
    expect(await waitFor(async () => (await page.locator("#where").textContent()) === "dropped at 120")).toBe(true);
    // Shift is up too: a letter typed next is a small one.
    await page.evaluate(() => document.addEventListener("keydown", (e) => (document.title = `${e.key} ${e.shiftKey}`)));
    await page.keyboard.press("a");
    expect(await page.title()).toBe("a false");
  }, 30_000);

  test("keys held in a bot's browser are let go when control ends, though a release fails on the way", async () => {
    const ups: string[] = [];
    let fail = new Set(["mouse", "Shift"]);
    const page = {
      viewportSize: () => ({ width: 1440, height: 900 }),
      mouse: {
        move: async () => {},
        down: async () => {},
        up: async () => {
          if (fail.delete("mouse")) throw new Error("the page is busy");
        },
      },
      keyboard: {
        down: async () => {},
        up: async (key: string) => {
          if (fail.delete(key)) throw new Error("the page is busy");
          ups.push(key);
        },
      },
    };
    const views = new ViewManager(
      () => {},
      () => ({ isOpen: () => true, pageOf: () => page }) as unknown as BrowserManager,
      undefined,
      recorder().make,
    );
    views.start({ t: "view.start", id: "h3", botId: "fake" });
    try {
      await views.input("h3", { kind: "down", x: 5, y: 5, mods: ["Shift", "Alt"] });
      // The release fails: the button is not held any more, but its keys are.
      await views.input("h3", { kind: "up", x: 5, y: 5 }).catch(() => {});
      views.stop("h3");
      await waitFor(() => ups.includes("Alt"));
      fail = new Set();
      expect(ups).toContain("Alt");
    } finally {
      views.stopAll();
    }
  }, 30_000);

  test("a key held with two presses stays down until the last of their buttons comes up", async () => {
    await bm.exec("drag5", "navigate", { url: `http://127.0.0.1:${site.port}/drag` });
    const page = bm.activePage("drag5")!;
    await page.evaluate(() => {
      document.addEventListener("contextmenu", (e) => e.preventDefault());
      document.addEventListener("keydown", (e) => (document.title = `${e.key} ${e.shiftKey}`));
    });
    const views = new ViewManager(
      () => {},
      () => bm,
      undefined,
      recorder().make,
    );
    views.start({ t: "view.start", id: "h2", botId: "drag5" });
    try {
      await views.input("h2", { kind: "down", x: 50, y: 50, mods: ["Shift"] });
      await views.input("h2", { kind: "down", x: 60, y: 50, button: "right", mods: ["Shift"] });
      await views.input("h2", { kind: "up", x: 60, y: 50, button: "right" });
      // The left button is still down: its Shift is too.
      await page.keyboard.press("a");
      expect(await page.title()).toBe("a true");
      await views.input("h2", { kind: "up", x: 60, y: 50 });
      await page.keyboard.press("a");
      expect(await page.title()).toBe("a false");
    } finally {
      views.stopAll();
    }
  }, 30_000);

  test("two buttons held when the view ends are both let go, and a key let go between their presses is up", async () => {
    await bm.exec("drag4", "navigate", { url: `http://127.0.0.1:${site.port}/drag` });
    const page = bm.activePage("drag4")!;
    await page.evaluate(() => {
      (window as any).ups = [];
      document.addEventListener("mouseup", (e) => (window as any).ups.push(e.button));
      document.addEventListener("contextmenu", (e) => e.preventDefault());
    });
    const views = new ViewManager(
      () => {},
      () => bm,
      undefined,
      recorder().make,
    );
    views.start({ t: "view.start", id: "h1", botId: "drag4" });
    try {
      await views.input("h1", { kind: "down", x: 50, y: 50, mods: ["Shift"] });
      // Shift let go, then the other button pressed too.
      await views.input("h1", { kind: "down", x: 120, y: 50, button: "right" });
      views.stop("h1");
      expect(await waitFor(async () => (await page.evaluate(() => (window as any).ups.length)) === 2)).toBe(true);
      expect((await page.evaluate(() => (window as any).ups as number[])).sort()).toEqual([0, 2]);
      await page.evaluate(() => document.addEventListener("keydown", (e) => (document.title = `${e.key} ${e.shiftKey}`)));
      await page.keyboard.press("a");
      expect(await page.title()).toBe("a false");
    } finally {
      views.stopAll();
    }
  }, 30_000);

  test("mouse and keyboard come with a viewer's video: they count only in control, and what is held is let go when control ends", async () => {
    await bm.exec("drag3", "navigate", { url: `http://127.0.0.1:${site.port}/drag` });
    const page = bm.activePage("drag3")!;
    const where = () => page.locator("#where").textContent();
    const sent: ComputerToServer[] = [];
    const video = recorder();
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "c0", botId: "drag3" });
    await waitFor(() => video.pictures[0]);
    for (const id of ["one", "two"]) await views.offer({ t: "stream.offer", id, sdp: "an offer", relay: null, view: "c0" }, []);
    const full = { width: 1440, height: 900 };
    /** A drag of the box, said as a view says it: from where the box is, in a picture of this size. */
    const drag = async (id: string, from: number, to: number, size = full) => {
      const k = size.width / full.width;
      video.says(id, withSize({ kind: "down", x: from * k, y: 50 * k }, size));
      video.says(id, withSize({ kind: "move", x: to * k, y: 50 * k }, size));
      video.says(id, withSize({ kind: "up", x: to * k, y: 50 * k }, size));
      await Bun.sleep(400);
    };
    // Nobody is in control: what arrives is not applied, from whoever it comes.
    await drag("one", 50, 200);
    expect(await where()).toBe("not moved");
    // One of them is: theirs counts, the other's still does not, and neither does what no video said.
    views.control("one", true);
    await drag("two", 50, 300);
    await drag("nobody", 50, 300);
    expect(await where()).toBe("not moved");
    await drag("one", 50, 200);
    expect(await where()).toBe("dropped at 200");
    // Their video arrives at half the page's size: a place in it is the same place on the page.
    await drag("one", 200, 400, { width: 720, height: 450 });
    expect(await where()).toBe("dropped at 400");
    // What is no input is dropped, and so is a place without the size it counts in.
    video.says("one", "not json");
    video.says("one", JSON.stringify({ kind: "run", command: "rm" }));
    video.says("one", JSON.stringify({ kind: "down", x: 400, y: 50 }));
    video.says("one", JSON.stringify({ kind: "move", x: 600, y: 50 }));
    video.says("one", JSON.stringify({ kind: "up", x: 600, y: 50 }));
    await Bun.sleep(300);
    expect(await where()).toBe("dropped at 400");

    // Control ends in the middle of a drag: the button is let go where it was, by this computer.
    video.says("one", withSize({ kind: "down", x: 400, y: 50 }, full));
    video.says("one", withSize({ kind: "move", x: 120, y: 50 }, full));
    await Bun.sleep(300);
    views.control("one", false);
    await waitFor(async () => (await where()) === "dropped at 120");
    await drag("one", 120, 500);
    expect(await where()).toBe("dropped at 120");

    // The other viewer takes over and leaves in the middle of a drag: let go again.
    views.control("two", true);
    video.says("two", withSize({ kind: "down", x: 120, y: 50 }, full));
    video.says("two", withSize({ kind: "move", x: 260, y: 50 }, full));
    await Bun.sleep(300);
    views.endVideo("two");
    await waitFor(async () => (await where()) === "dropped at 260");
    expect(video.calls).toContain("end two");

    // A video that ended on this computer is told to the server, which asks its viewer for a new one.
    video.loses("one");
    expect(sent.at(-1)).toEqual({ t: "stream.ended", id: "one", reason: "", again: true });
    views.stopAll();
  }, 30_000);

  test("what the page asks is said, not called stuck; the owner's answer reaches it", async () => {
    await bm.exec("ask", "navigate", { url: `http://127.0.0.1:${site.port}/ask` });
    const page = bm.activePage("ask")!;
    const sent: ComputerToServer[] = [];
    const video = recorder();
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "a0", botId: "ask" });
    const states = () => sent.filter((m) => m.t === "view.state") as Extract<ComputerToServer, { t: "view.state" }>[];
    await waitFor(() => video.pictures[0]);
    // Answers to nothing are dropped.
    views.dialog({ t: "view.dialog", id: "a0", accept: true });
    // The press opens the dialog and waits behind it; the answer does not wait for the press.
    void views.input("a0", { kind: "down", x: 100, y: 30 });
    void views.input("a0", { kind: "up", x: 100, y: 30 });
    const asked = await waitFor(() => states().find((s) => s.state === "dialog"));
    expect(asked.dialog).toEqual({ type: "confirm", message: "Delete it?", site: `127.0.0.1:${site.port}` });
    await Bun.sleep(3500); // longer than a page may take to answer before it counts as stuck
    expect(states().some((s) => s.state === "not-responding")).toBe(false);
    views.dialog({ t: "view.dialog", id: "a0", accept: true });
    await waitFor(() => states().at(-1)!.state === "live");
    expect(await waitFor(async () => (await page.locator("#v").textContent()) === "said true")).toBe(true);
    expect(states().some((s) => s.state === "not-responding")).toBe(false);
    views.stopAll();
  }, 30_000);

  test("a dropdown list is drawn in the page: it shows in the picture and can be picked from", async () => {
    await bm.exec("pick", "navigate", { url: `http://127.0.0.1:${site.port}/pick` });
    const page = bm.activePage("pick")!;
    const sent: ComputerToServer[] = [];
    const video = recorder();
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "p1", botId: "pick" });
    await waitFor(() => video.pictures[0]);
    const frames = () => video.pictures.length;
    const list = (await page.locator("#s").boundingBox())!;
    const press = async (x: number, y: number) => {
      await views.input("p1", { kind: "down", x, y });
      await views.input("p1", { kind: "up", x, y });
    };
    // Opening the list changes the picture (a list in a window of its own would not).
    const before = frames();
    await press(list.x + 20, list.y + list.height / 2);
    await waitFor(() => frames() > before);
    // Its entries are where the page says they are, and one can be picked with the mouse.
    const third = (await page.locator("#s option").nth(2).boundingBox())!;
    expect(third.y).toBeGreaterThan(list.y + list.height - 1);
    await press(third.x + 10, third.y + third.height / 2);
    await waitFor(async () => (await page.locator("#v").textContent()) === "Cherry" || null);
    // And with the keyboard.
    await press(list.x + 20, list.y + list.height / 2);
    await views.input("p1", { kind: "key", key: "ArrowUp" });
    await views.input("p1", { kind: "key", key: "Enter" });
    await waitFor(async () => (await page.locator("#v").textContent()) === "Banana" || null);
    views.stopAll();
  }, 30_000);

  test("a page that stops answering is called not responding, takes no input, and comes back", async () => {
    await bm.exec("stuck", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const page = bm.activePage("stuck")!;
    const sent: ComputerToServer[] = [];
    const video = recorder();
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "k1", botId: "stuck" });
    const states = () => sent.filter((m) => m.t === "view.state").map((m) => m.state);
    await waitFor(() => video.pictures[0]);
    expect(states()).toEqual(["live"]);

    // The page's script loops for seven seconds: nothing on it answers meanwhile.
    void page
      .evaluate(() => {
        const end = Date.now() + 7000;
        while (Date.now() < end);
      })
      .catch(() => {});
    await waitFor(() => states().at(-1) === "not-responding", 7000);
    const started = Date.now();
    await views.input("k1", { kind: "click", x: 10, y: 10 });
    expect(Date.now() - started).toBeLessThan(200); // dropped, not queued behind the stuck page

    await waitFor(() => states().at(-1) === "live", 10_000);
    expect(states()).toEqual(["live", "not-responding", "live"]);
    views.stopAll();
  }, 40_000);

  test("pictures of the whole page, for the tab the bot is on; none once the view stopped", async () => {
    await bm.exec("b1", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const sent: ComputerToServer[] = [];
    const video = recorder();
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
      undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "v1", botId: "b1" });
    const first = await waitFor(() => video.pictures[0]);
    expect(first.view).toBe("v1");
    expect(first.data.startsWith("/9j/")).toBe(true);
    // The page as it is: the video has the page's own size, and a place in it is that place on the page.
    expect(jpegSize(first.data)).toEqual({ width: 1440, height: 900 });

    // Each change of the page is a picture, numbered in the order they were taken.
    const before = video.pictures.length;
    for (let i = 0; i < 3; i++) {
      await bm.activePage("b1")!.click("button");
      await Bun.sleep(120);
    }
    await waitFor(() => video.pictures.length > before);
    expect(video.pictures.map((p) => p.n)).toEqual([...video.pictures.map((p) => p.n)].sort((a, b) => a - b));

    // The bot switches to a new tab: the view follows, and what was kept of the tab before goes first.
    await bm.exec("b1", "new_tab", {});
    await bm.exec("b1", "navigate", { url: `http://127.0.0.1:${site.port}/other` });
    // (A picture of the new tab can come the moment the old one's is forgotten: the order is what counts.)
    await waitFor(() => video.calls.includes("forget v1") && video.calls.lastIndexOf("picture v1") > video.calls.indexOf("forget v1"));
    expect(jpegSize(video.pictures.at(-1)!.data)).toEqual({ width: 1440, height: 900 });

    // The owner takes over: a click at the button's place in the picture presses it.
    await bm.exec("b1", "switch_tab", { tab_id: "tab-1" });
    const page = bm.activePage("b1")!;
    const box = (await page.locator("button").boundingBox())!;
    await views.input("v1", { kind: "click", x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await waitFor(async () => (await page.locator("#n").textContent()) !== "0" || null);
    expect(Number(await page.locator("#n").textContent())).toBeGreaterThan(0);

    views.stop("v1");
    await Bun.sleep(300);
    const after = video.pictures.length;
    await bm.exec("b1", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    await Bun.sleep(500);
    expect(video.pictures.length).toBe(after);
    // And nothing of it ever went to the server as a picture.
    expect(sent.every((m) => m.t === "view.state")).toBe(true);
  }, 30_000);
});

describe("browser view, with a fake tab", () => {
  /** A tab whose DevTools session answers what the test says; `calls` lists what was asked. */
  function fakeTab(answer: (method: string) => unknown) {
    const calls: string[] = [];
    const typed: string[] = [];
    /** Where the pointer was last moved to. */
    let at = "";
    const session = {
      on() {},
      async send(method: string) {
        calls.push(method);
        return answer(method);
      },
      async detach() {},
    };
    const page = {
      context: () => ({ newCDPSession: async () => session }),
      viewportSize: () => ({ width: 1280, height: 800 }),
      mouse: {
        // A click takes a while; what is typed after it must still land after it.
        click: async (x: number, y: number) => {
          await Bun.sleep(80);
          typed.push(`click ${x},${y}`);
        },
        move: async (x: number, y: number) => {
          at = `${x},${y}`;
        },
        down: async (o?: { clickCount?: number }) => {
          typed.push(`down ${at}${(o?.clickCount ?? 1) > 1 ? ` x${o?.clickCount}` : ""}`);
        },
        up: async () => {
          typed.push(`up ${at}`);
        },
        wheel: async (dx: number, dy: number) => {
          typed.push(`wheel ${dx},${dy}`);
        },
      },
      keyboard: {
        type: async (t: string) => {
          typed.push(`type ${t}`);
        },
        press: async (k: string) => {
          typed.push(`key ${k}`);
        },
        down: async (k: string) => {
          typed.push(`hold ${k}`);
        },
        up: async (k: string) => {
          typed.push(`free ${k}`);
        },
      },
    };
    return { calls, typed, page, bm: { pageOf: () => page, dialogOf: () => null, isOpen: () => true } as unknown as BrowserManager };
  }

  test("a screencast that could not start is started again", async () => {
    let failed = false;
    const tab = fakeTab((method) => {
      if (method === "Page.startScreencast" && !failed) {
        failed = true;
        throw new Error("Target is busy");
      }
      return method === "Page.captureScreenshot" ? { data: "U0hPVA==" } : {};
    });
    const logged: string[] = [];
    const views = new ViewManager(
      () => {},
      () => tab.bm,
      (line) => logged.push(line),
      recorder().make,
    );
    views.start({ t: "view.start", id: "r1", botId: "b" });
    await waitFor(() => tab.calls.filter((m) => m === "Page.startScreencast").length >= 2);
    expect(logged).toEqual(["live view: Target is busy"]);
    views.stopAll();
  });

  test("a video that could not be made is said in words for people, and asked for again; the fault's own words are for the log", async () => {
    const tab = fakeTab((method) => (method === "Page.captureScreenshot" ? { data: "U0hPVA==" } : {}));
    const sent: ComputerToServer[] = [];
    const logged: string[] = [];
    const video = recorder();
    const views = new ViewManager(
      (msg) => sent.push(msg),
      () => tab.bm,
      (line) => logged.push(line),
      (said, lost) => ({
        ...video.make(said, lost),
        offer: async () => {
          throw new TypeError("Cannot read properties of undefined (reading 'pc')\n    at offer (/somewhere/browser-video.ts:1:1)");
        },
      }),
    );
    views.start({ t: "view.start", id: "f1", botId: "b" });
    await views.offer({ t: "stream.offer", id: "sv", sdp: "an offer", relay: null, view: "f1" }, []);
    expect(sent.filter((m) => m.t === "stream.ended")).toEqual([
      { t: "stream.ended", id: "sv", reason: "The picture could not start.", again: true },
    ]);
    expect(logged.join("\n")).toContain("Cannot read properties of undefined");
    views.stopAll();
  });

  test("a view that could not start says so in words for people; the fault's own words are for the log", async () => {
    const sent: ComputerToServer[] = [];
    const logged: string[] = [];
    const views = new ViewManager(
      (msg) => sent.push(msg),
      () => {
        throw new TypeError("Cannot read properties of undefined (reading 'pageOf')");
      },
      (line) => logged.push(line),
      recorder().make,
    );
    views.start({ t: "view.start", id: "f2", botId: "b" });
    expect(sent).toEqual([{ t: "view.end", id: "f2", reason: "The view could not start." }]);
    expect(logged.join("\n")).toContain("Cannot read properties of undefined");
  });

  test("after a tab switch, the picture of the tab before is not shown again", async () => {
    const one = fakeTab((method) => (method === "Page.captureScreenshot" ? { data: "T05F" } : {}));
    const two = fakeTab(() => new Promise(() => {})); // nothing of this tab yet
    let active: unknown = one.page;
    const video = recorder();
    const views = new ViewManager(
      () => {},
      () => ({ pageOf: () => active, dialogOf: () => null, isOpen: () => true }) as unknown as BrowserManager,
      () => undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "t1", botId: "b" });
    await waitFor(() => video.pictures[0]);
    active = two.page;
    await waitFor(() => video.calls.includes("forget t1"));
    expect(video.calls.lastIndexOf("picture t1")).toBeLessThan(video.calls.indexOf("forget t1"));
    const before = video.pictures.length;
    // Someone joins now: there is no picture of the new tab yet, and the old one is not theirs to see.
    await views.offer({ t: "stream.offer", id: "sv", sdp: "an offer", relay: null, view: "t1" }, []);
    await Bun.sleep(1300); // longer than a page that sits still waits to show its picture again
    expect(video.pictures.length).toBe(before);
    views.stopAll();
  });

  test("a drag is a press, the way and a release; moves that wait keep only where they end", async () => {
    const tab = fakeTab(() => ({}));
    const views = new ViewManager(
      () => {},
      () => tab.bm,
      () => undefined,
      recorder().make,
    );
    views.start({ t: "view.start", id: "g1", botId: "b" });
    void views.input("g1", { kind: "click", x: 1, y: 1 }); // still on its way while the drag arrives
    void views.input("g1", { kind: "down", x: 10, y: 10 });
    for (let x = 11; x <= 60; x++) void views.input("g1", { kind: "move", x, y: 10 });
    void views.input("g1", { kind: "up", x: 60, y: 12 });
    // The pointer goes on after the release: that is another move, not part of the drag.
    await views.input("g1", { kind: "move", x: 90, y: 90 });
    expect(tab.typed).toEqual(["click 1,1", "down 10,10", "up 60,12"]);

    // A double click is two presses, the second one counted; Shift held with a press is
    // held on the other screen until the release.
    tab.typed.length = 0;
    void views.input("g1", { kind: "down", x: 5, y: 5 });
    void views.input("g1", { kind: "up", x: 5, y: 5 });
    void views.input("g1", { kind: "down", x: 5, y: 5, count: 2 });
    void views.input("g1", { kind: "up", x: 5, y: 5, count: 2 });
    void views.input("g1", { kind: "down", x: 8, y: 8, mods: ["Shift"] });
    await views.input("g1", { kind: "up", x: 8, y: 8 });
    expect(tab.typed).toEqual(["down 5,5", "up 5,5", "down 5,5 x2", "up 5,5", "hold Shift", "down 8,8", "up 8,8", "free Shift"]);
    views.stopAll();
  });

  test("scrolling that waits is added up, and does not push other input out", async () => {
    const tab = fakeTab(() => ({}));
    const views = new ViewManager(
      () => {},
      () => tab.bm,
      () => undefined,
      recorder().make,
    );
    views.start({ t: "view.start", id: "w1", botId: "b" });
    void views.input("w1", { kind: "click", x: 1, y: 1 });
    // A trackpad gesture: a hundred small steps while the click is still on its way.
    for (let i = 0; i < 100; i++) void views.input("w1", { kind: "scroll", x: 9, y: 9, dx: 0, dy: 3 });
    await views.input("w1", { kind: "key", key: "Enter" });
    expect(tab.typed).toEqual(["click 1,1", "wheel 0,300", "key Enter"]);
    views.stopAll();
  });

  test("no screencast picture: a screenshot instead, so the view never just waits", async () => {
    const tab = fakeTab((method) => (method === "Page.captureScreenshot" ? { data: "U0hPVA==" } : {}));
    const video = recorder();
    const views = new ViewManager(
      () => {},
      () => tab.bm,
      () => undefined,
      video.make,
    );
    views.start({ t: "view.start", id: "f1", botId: "b" });
    const f = await waitFor(() => video.pictures[0]);
    expect(f).toMatchObject({ view: "f1", data: "U0hPVA==" });
    expect(tab.calls).toContain("Page.startScreencast");
    await Bun.sleep(1200);
    expect(video.pictures).toHaveLength(1); // once, not at every look
    views.stopAll();
  });

  test("what the owner does lands in the order they did it", async () => {
    const tab = fakeTab(() => ({}));
    const views = new ViewManager(
      () => {},
      () => tab.bm,
      () => undefined,
      recorder().make,
    );
    views.start({ t: "view.start", id: "o1", botId: "b" });
    // As they arrive from the server: not awaited one by one.
    void views.input("o1", { kind: "click", x: 5, y: 6 });
    void views.input("o1", { kind: "type", text: "a" });
    await views.input("o1", { kind: "key", key: "Enter" });
    expect(tab.typed).toEqual(["click 5,6", "type a", "key Enter"]);
    views.stopAll();
  });
});
