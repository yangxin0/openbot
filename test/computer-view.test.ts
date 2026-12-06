// Live view on the computer: Chrome's screencast of a bot's tab (following
// tab switches), desktop captures, pacing (at most two unacknowledged
// frames, newest wins), and never just waiting: a view says why it has no
// picture (the browser is not open, the page is stuck) and comes back.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserManager } from "../src/computer/browser.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { ViewManager } from "../src/computer/view.ts";
import type { ComputerToServer } from "../src/shared/protocol.ts";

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

describe.skipIf(!chrome)("browser view", () => {
  let dir: string;
  let bm: BrowserManager;
  const site = Bun.serve({
    port: 0,
    fetch: (req) =>
      new Response(
        new URL(req.url).pathname === "/other"
          ? "<!doctype html><title>Other</title><h1 style='color:red'>Other tab</h1>"
          : new URL(req.url).pathname === "/pick"
            ? `<!doctype html><title>Pick</title><body style="margin:40px;font:20px sans-serif"><select id="s" style="font:20px sans-serif"><option>Apple</option><option>Banana</option><option>Cherry</option></select><p id="v">Apple</p><script>s.onchange=()=>{v.textContent=s.value}</script>`
            : new URL(req.url).pathname === "/drag"
              ? // A box that follows the pointer while it is pressed, as a slider or a puzzle piece does.
                `<!doctype html><title>Drag</title><body style="margin:0"><div id="box" style="position:absolute;left:20px;top:20px;width:60px;height:60px;background:#c00"></div><p id="where" style="margin-top:120px">not moved</p>
               <script>let held=false;box.ondblclick=()=>{where.textContent="double click"};box.onmousedown=()=>{held=true};document.onmousemove=(e)=>{if(held)box.style.left=(e.clientX-30)+"px"};document.onmouseup=(e)=>{if(held){held=false;where.textContent="dropped at "+e.clientX}}</script>`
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

  test("a view opened before the bot's browser waits for it, then shows it", async () => {
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
    );
    views.start({ t: "view.start", id: "v0", botId: "late", source: "browser", maxWidth: 800, fps: 2 });
    expect(await waitFor(() => sent[0])).toEqual({ t: "view.state", id: "v0", state: "no-browser" });
    await Bun.sleep(700);
    expect(sent).toHaveLength(1); // said once, and the view goes on

    await bm.exec("late", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    await waitFor(() => sent.find((m) => m.t === "view.frame"));
    expect(sent.filter((m) => m.t === "view.state").map((m) => m.state)).toEqual(["no-browser", "live"]);
    views.stopAll();
  }, 30_000);

  test("a page that sits still sends one picture; it is sent again for a viewer who joins", async () => {
    await bm.exec("still", "navigate", { url: `http://127.0.0.1:${site.port}/other` });
    await Bun.sleep(500);
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => {
        sent.push(m);
        if (m.t === "view.frame") views.ack(m.id, m.seq);
      },
      () => bm,
    );
    views.start({ t: "view.start", id: "s1", botId: "still", source: "browser", maxWidth: 800, fps: 4 });
    const frames = () => sent.filter((m) => m.t === "view.frame") as Extract<ComputerToServer, { t: "view.frame" }>[];
    await waitFor(() => frames()[0]);
    await Bun.sleep(1200);
    const before = frames().length;
    views.refresh("s1");
    await waitFor(() => frames().length > before);
    expect(frames().at(-1)!.data).toBe(frames()[before - 1].data);
    views.stopAll();
  }, 30_000);

  test("the owner drags something on the page: press, move, release", async () => {
    await bm.exec("drag", "navigate", { url: `http://127.0.0.1:${site.port}/drag` });
    const page = bm.activePage("drag")!;
    const views = new ViewManager(
      () => {},
      () => bm,
    );
    views.start({ t: "view.start", id: "g0", botId: "drag", source: "browser", maxWidth: 800, fps: 2 });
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
    const views = new ViewManager(
      (m) => {
        sent.push(m);
        if (m.t === "view.frame") views.ack(m.id, m.seq);
      },
      () => bm,
    );
    views.start({ t: "view.start", id: "p0", botId: "sign", source: "browser", maxWidth: 800, fps: 4 });
    const fields = () => sent.flatMap((m) => (m.t === "view.focus" ? [m.field] : []));
    const copied = () => sent.flatMap((m) => (m.t === "view.copied" ? [m.text] : []));
    await waitFor(() => sent.find((m) => m.t === "view.frame"));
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
    );
    views.start({ t: "view.start", id: "h0", botId: "drag2", source: "browser", maxWidth: 800, fps: 2 });
    await views.input("h0", { kind: "down", x: 50, y: 50, mods: ["Shift"] });
    await views.input("h0", { kind: "move", x: 120, y: 50 });
    views.stop("h0");
    expect(await waitFor(async () => (await page.locator("#where").textContent()) === "dropped at 120")).toBe(true);
    // Shift is up too: a letter typed next is a small one.
    await page.evaluate(() => document.addEventListener("keydown", (e) => (document.title = `${e.key} ${e.shiftKey}`)));
    await page.keyboard.press("a");
    expect(await page.title()).toBe("a false");
  }, 30_000);

  test("what the page asks is said, not called stuck; the owner's answer reaches it", async () => {
    await bm.exec("ask", "navigate", { url: `http://127.0.0.1:${site.port}/ask` });
    const page = bm.activePage("ask")!;
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => {
        sent.push(m);
        if (m.t === "view.frame") views.ack(m.id, m.seq);
      },
      () => bm,
    );
    views.start({ t: "view.start", id: "a0", botId: "ask", source: "browser", maxWidth: 800, fps: 4 });
    const states = () => sent.filter((m) => m.t === "view.state") as Extract<ComputerToServer, { t: "view.state" }>[];
    await waitFor(() => sent.find((m) => m.t === "view.frame"));
    // Answers to nothing are dropped.
    await views.input("a0", { kind: "dialog", accept: true });
    // The press opens the dialog and waits behind it; the answer does not wait for the press.
    void views.input("a0", { kind: "down", x: 100, y: 30 });
    void views.input("a0", { kind: "up", x: 100, y: 30 });
    const asked = await waitFor(() => states().find((s) => s.state === "dialog"));
    expect(asked.dialog).toEqual({ type: "confirm", message: "Delete it?", site: `127.0.0.1:${site.port}` });
    await Bun.sleep(3500); // longer than a page may take to answer before it counts as stuck
    expect(states().some((s) => s.state === "not-responding")).toBe(false);
    await views.input("a0", { kind: "dialog", accept: true });
    await waitFor(() => states().at(-1)!.state === "live");
    expect(await waitFor(async () => (await page.locator("#v").textContent()) === "said true")).toBe(true);
    expect(states().some((s) => s.state === "not-responding")).toBe(false);
    views.stopAll();
  }, 30_000);

  test("a dropdown list is drawn in the page: it shows in the picture and can be picked from", async () => {
    await bm.exec("pick", "navigate", { url: `http://127.0.0.1:${site.port}/pick` });
    const page = bm.activePage("pick")!;
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => {
        sent.push(m);
        if (m.t === "view.frame") views.ack(m.id, m.seq);
      },
      () => bm,
    );
    views.start({ t: "view.start", id: "p1", botId: "pick", source: "browser", maxWidth: 800, fps: 4 });
    await waitFor(() => sent.find((m) => m.t === "view.frame"));
    const frames = () => sent.filter((m) => m.t === "view.frame").length;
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
    const views = new ViewManager(
      (m) => {
        sent.push(m);
        if (m.t === "view.frame") views.ack(m.id, m.seq);
      },
      () => bm,
    );
    views.start({ t: "view.start", id: "k1", botId: "stuck", source: "browser", maxWidth: 800, fps: 2 });
    const states = () => sent.filter((m) => m.t === "view.state").map((m) => m.state);
    await waitFor(() => sent.find((m) => m.t === "view.frame"));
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

  test("screencast frames, at most two unacknowledged, following the active tab", async () => {
    await bm.exec("b1", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => sent.push(m),
      () => bm,
    );
    views.start({ t: "view.start", id: "v1", botId: "b1", source: "browser", maxWidth: 800, fps: 4 });
    const frames = () => sent.filter((m) => m.t === "view.frame") as Extract<ComputerToServer, { t: "view.frame" }>[];
    const first = await waitFor(() => frames()[0]);
    expect(first).toMatchObject({ id: "v1", seq: 1, mime: "image/jpeg" });
    expect(first.width).toBeGreaterThan(0);
    expect(first.data.startsWith("/9j/")).toBe(true);

    // Without acknowledgements, changes on the page send no more than two frames.
    for (let i = 0; i < 6; i++) {
      await bm.activePage("b1")!.click("button");
      await Bun.sleep(120);
    }
    expect(frames().length).toBeLessThanOrEqual(2);
    views.ack("v1", 2);
    await waitFor(() => frames().length >= 3);

    // The bot switches to a new tab: the view follows.
    const before = frames().length;
    views.ack("v1", frames().length);
    await bm.exec("b1", "new_tab", { url: `http://127.0.0.1:${site.port}/other` });
    await waitFor(() => frames().length > before);
    // A settled frame has the page's viewport as its size (the coordinates input uses).
    expect(frames().at(-1)).toMatchObject({ width: 1440, height: 900 });

    // The owner takes over: a click at the button's place in the picture presses it.
    await bm.exec("b1", "switch_tab", { tab_id: "tab-1" });
    const page = bm.activePage("b1")!;
    const box = (await page.locator("button").boundingBox())!;
    await views.input("v1", { kind: "click", x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await waitFor(async () => (await page.locator("#n").textContent()) !== "0" || null);
    expect(Number(await page.locator("#n").textContent())).toBeGreaterThan(0);

    views.stop("v1");
    const after = frames().length;
    await bm.exec("b1", "navigate", { url: `http://127.0.0.1:${site.port}/` });
    await Bun.sleep(500);
    expect(frames().length).toBe(after);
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
    return { calls, typed, page, bm: { pageOf: () => page, dialogOf: () => null } as unknown as BrowserManager };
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
    );
    views.start({ t: "view.start", id: "r1", botId: "b", source: "browser", maxWidth: 1280, fps: 2 });
    await waitFor(() => tab.calls.filter((m) => m === "Page.startScreencast").length >= 2);
    expect(logged).toEqual(["live view: Target is busy"]);
    views.stopAll();
  });

  test("after a tab switch, the picture of the tab before is not sent again", async () => {
    const one = fakeTab((method) => (method === "Page.captureScreenshot" ? { data: "T05F" } : {}));
    const two = fakeTab(() => new Promise(() => {})); // nothing of this tab yet
    let active: unknown = one.page;
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => {
        sent.push(m);
        if (m.t === "view.frame") views.ack(m.id, m.seq);
      },
      () => ({ pageOf: () => active, dialogOf: () => null }) as unknown as BrowserManager,
      () => undefined,
    );
    views.start({ t: "view.start", id: "t1", botId: "b", source: "browser", maxWidth: 1280, fps: 4 });
    await waitFor(() => sent.find((m) => m.t === "view.frame"));
    active = two.page;
    await Bun.sleep(700);
    const before = sent.filter((m) => m.t === "view.frame").length;
    views.refresh("t1"); // someone joins now
    await Bun.sleep(400);
    expect(sent.filter((m) => m.t === "view.frame").length).toBe(before);
    views.stopAll();
  });

  test("a drag is a press, the way and a release; moves that wait keep only where they end", async () => {
    const tab = fakeTab(() => ({}));
    const views = new ViewManager(
      () => {},
      () => tab.bm,
      () => undefined,
    );
    views.start({ t: "view.start", id: "g1", botId: "b", source: "browser", maxWidth: 1280, fps: 2 });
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
    );
    views.start({ t: "view.start", id: "w1", botId: "b", source: "browser", maxWidth: 1280, fps: 2 });
    void views.input("w1", { kind: "click", x: 1, y: 1 });
    // A trackpad gesture: a hundred small steps while the click is still on its way.
    for (let i = 0; i < 100; i++) void views.input("w1", { kind: "scroll", x: 9, y: 9, dx: 0, dy: 3 });
    await views.input("w1", { kind: "key", key: "Enter" });
    expect(tab.typed).toEqual(["click 1,1", "wheel 0,300", "key Enter"]);
    views.stopAll();
  });

  test("no screencast frame: a screenshot is sent instead, so the view never just waits", async () => {
    const tab = fakeTab((method) => (method === "Page.captureScreenshot" ? { data: "U0hPVA==" } : {}));
    const sent: ComputerToServer[] = [];
    const views = new ViewManager(
      (m) => sent.push(m),
      () => tab.bm,
      () => undefined,
    );
    views.start({ t: "view.start", id: "f1", botId: "b", source: "browser", maxWidth: 1280, fps: 2 });
    const f = await waitFor(() => sent.find((m) => m.t === "view.frame"));
    expect(f).toMatchObject({ mime: "image/jpeg", data: "U0hPVA==", width: 1280, height: 800 });
    expect(tab.calls).toContain("Page.startScreencast");
    await Bun.sleep(1200);
    expect(sent.filter((m) => m.t === "view.frame")).toHaveLength(1); // once, not at every look
    views.stopAll();
  });

  test("what the owner does lands in the order they did it", async () => {
    const tab = fakeTab(() => ({}));
    const views = new ViewManager(
      () => {},
      () => tab.bm,
      () => undefined,
    );
    views.start({ t: "view.start", id: "o1", botId: "b", source: "browser", maxWidth: 1280, fps: 2 });
    // As they arrive from the server: not awaited one by one.
    void views.input("o1", { kind: "click", x: 5, y: 6 });
    void views.input("o1", { kind: "type", text: "a" });
    await views.input("o1", { kind: "key", key: "Enter" });
    expect(tab.typed).toEqual(["click 5,6", "type a", "key Enter"]);
    views.stopAll();
  });
});
