import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { BrowserManager, checkUrl, partOf, playwrightKey, renderSnapshot, unreachable } from "../src/computer/browser.ts";
import { reportedUrl, safeName, uploadPaths } from "../src/computer/browser-files.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { checkOf } from "../src/computer/human-check.ts";
import { ownRefOf } from "../src/shared/browser-steps.ts";
import type { BrowserStateBlock } from "../src/shared/protocol.ts";

const cap = detectBrowser(null, realEnv());
let server: ReturnType<typeof Bun.serve>;
let browser: BrowserManager;
let dir: string;
let base = "";

const PAGES: Record<string, string> = {
  "/": `<!doctype html><title>Shop</title><main>
    <h1>Shop</h1>
    <label>Search <input id="q" name="q"></label>
    <button onclick="document.getElementById('result').textContent = 'Searching for ' + document.getElementById('q').value">Go</button>
    <p id="result"></p>
    <label><input type="checkbox" id="agree"> Agree</label>
    <label>Size <select id="size"><option>S</option><option>M</option><option>L</option></select></label>
    <a href="/docs">Docs</a>
    <a href="/other" target="_blank">Open other</a>
  </main>`,
  "/docs": "<!doctype html><title>Docs</title><main><h1>Docs</h1><p>How to shop.</p></main>",
  "/other": "<!doctype html><title>Other</title><h1>Other page</h1>",
};

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const path = new URL(req.url).pathname;
      // What the site sees of the browser.
      if (path === "/agent")
        return new Response(`<!doctype html><title>Agent</title><p>${req.headers.get("user-agent")}</p>`, {
          headers: { "content-type": "text/html" },
        });
      return new Response(PAGES[path] ?? "not found", { headers: { "content-type": "text/html" } });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  dir = mkdtempSync(join(tmpdir(), "openbot-browser-"));
  browser = new BrowserManager(cap, dir); // headless unless asked: no window takes focus
});

afterAll(async () => {
  await browser.closeAll();
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
}, 15_000);

/** What the bot is told of an action: its text, and what else happened (a script says these after it). */
const text = (r: { content: any[]; meta?: { browser?: { asks?: string; notes?: string[] } } }) =>
  [
    ...r.content.filter((c) => c.type === "text").map((c) => c.text),
    ...(r.meta?.browser?.asks ? [r.meta.browser.asks] : []),
    ...(r.meta?.browser?.notes ?? []),
  ].join("\n");
const state = (r: { content: any[] }) => r.content.find((c) => c.type === "browser_state") as BrowserStateBlock | undefined;
const refOf = (snapshot: string, pattern: RegExp) => pattern.exec(snapshot)?.[1] ?? "";

describe.skipIf(!cap)("browser", () => {
  test("navigate reports the page and the tabs", async () => {
    const r = await browser.exec("bot1", "navigate", { url: `${base}/` });
    expect(r.isError).toBe(false);
    expect(text(r)).toBe(`Navigated to ${base}/`);
    expect(r.meta?.url).toBe(`${base}/`);
    expect(state(r)?.tabs).toEqual([{ tab_id: "tab-1", title: "Shop", url: `${base}/`, active: true }]);
  }, 30_000);

  test("read_page tags elements with refs; forms and clicks work through them", async () => {
    const page = text(await browser.exec("bot1", "read_page", {}));
    expect(page).toContain('heading "Shop"');
    const box = refOf(page, /textbox "Search" \[(ref_\d+)\]/);
    const go = refOf(page, /button "Go" \[(ref_\d+)\]/);
    expect(box).toMatch(/^ref_\d+$/);

    const interactive = text(await browser.exec("bot1", "read_page", { filter: "interactive" }));
    expect(interactive).not.toContain("heading");
    expect(interactive).toContain(`button "Go" [${go}]`);

    expect(text(await browser.exec("bot1", "find", { query: "search box" }))).toContain(`[${box}]`);

    expect(text(await browser.exec("bot1", "form_input", { target: { type: "ref", ref: box }, value: "socks" }))).toBe(
      `Set ${box} to "socks".`,
    );
    expect(text(await browser.exec("bot1", "left_click", { target: { type: "ref", ref: go } }))).toBe(`Clicked element ${go}.`);
    expect(text(await browser.exec("bot1", "get_page_text", {}))).toContain("Searching for socks");

    const agree = refOf(page, /checkbox "Agree" \[(ref_\d+)\]/);
    const size = refOf(page, /combobox "Size" \[(ref_\d+)\]/);
    await browser.exec("bot1", "form_input", { target: { type: "ref", ref: agree }, value: true });
    await browser.exec("bot1", "form_input", { target: { type: "ref", ref: size }, value: "L" });
    const after = text(await browser.exec("bot1", "read_page", { filter: "interactive" }));
    expect(after).toMatch(new RegExp(`checkbox "Agree" \\[checked\\].*\\[${agree}\\]`));
  }, 30_000);

  test("screenshot and zoom return images", async () => {
    const shot = await browser.exec("bot1", "screenshot", {});
    const img = shot.content.find((c) => c.type === "image") as { data: string; mediaType: string };
    // JPEG: a page with a photo behind it was a 1.1 MB PNG, 31 s on a computer's link (PLAN 158).
    expect(img.mediaType).toBe("image/jpeg");
    expect([...Buffer.from(img.data, "base64").subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const zoom = await browser.exec("bot1", "zoom", { region: [0, 0, 320, 200] });
    expect(zoom.content[0].type).toBe("image");
  }, 30_000);

  test("a link that opens a new tab is reported; tabs can be listed, switched and closed", async () => {
    const page = text(await browser.exec("bot1", "read_page", {}));
    const open = refOf(page, /link "Open other" \[(ref_\d+)\]/);
    const clicked = await browser.exec("bot1", "left_click", { target: { type: "ref", ref: open } });
    expect(state(clicked)?.state_changes).toEqual([{ type: "tab_opened", tab_id: "tab-2" }]);

    const switched = await browser.exec("bot1", "switch_tab", { tab_id: "tab-2" });
    expect(switched.content).toHaveLength(1);
    expect(state(switched)?.tabs.find((t) => t.active)?.tab_id).toBe("tab-2");
    expect(text(await browser.exec("bot1", "get_page_text", {}))).toContain("Other page");

    const closed = await browser.exec("bot1", "close_tab", { tab_id: "tab-2" });
    expect(state(closed)?.tabs.map((t) => t.tab_id)).toEqual(["tab-1"]);

    const opened = await browser.exec("bot1", "new_tab", {});
    expect(state(opened)).toMatchObject({ state_changes: [{ type: "tab_opened", tab_id: "tab-3" }] });
    expect(state(opened)?.tabs.find((t) => t.active)?.url).toBe("about:blank");
    await browser.exec("bot1", "close_tab", { tab_id: "tab-3" });
  }, 30_000);

  test("unsafe URLs, stale refs and disabled members are errors", async () => {
    expect(text(await browser.exec("bot1", "navigate", { url: "file:///etc/passwd" }))).toContain("file: scheme is not allowed");
    expect(text(await browser.exec("bot1", "navigate", { url: "javascript:alert(1)" }))).toContain("not allowed");
    expect((await browser.exec("bot1", "javascript_exec", { text: "1" })).isError).toBe(true);
    await browser.exec("bot1", "navigate", { url: `${base}/docs` });
    const stale = await browser.exec("bot1", "left_click", { target: { type: "ref", ref: "ref_999" } });
    expect(stale.isError).toBe(true);
    expect((await browser.exec("bot1", "switch_tab", { tab_id: "tab-99" })).isError).toBe(true);
  }, 30_000);

  test("headless, yet sites see the user agent of Chrome with a window", async () => {
    await browser.exec("bot1", "navigate", { url: `${base}/agent` });
    const seen = text(await browser.exec("bot1", "get_page_text", {}));
    expect(seen).toContain("Chrome/");
    expect(seen).not.toContain("Headless");
    expect(await browser.activePage("bot1")?.evaluate(() => navigator.userAgent)).not.toContain("Headless");
  }, 30_000);

  test("each bot has its own browser", async () => {
    const r = await browser.exec("bot2", "list_tabs", {});
    expect(state(r)?.tabs).toEqual([{ tab_id: "tab-1", title: "", url: "about:blank", active: true }]);
  }, 30_000);
});

/** The main Chrome processes that run with a profile under `folder`. */
function chromes(folder: string): number[] {
  const r = spawnSync("ps", ["-ax", "-o", "pid=,args="], { encoding: "utf8" });
  if (r.error || r.stdout == null) throw new Error(`ps failed: ${r.error?.message} status=${r.status} stderr=${r.stderr}`);
  return r.stdout
    .split("\n")
    .filter((line) => line.includes(folder) && !line.includes("--type="))
    .map((line) => Number.parseInt(line, 10));
}

/** What a busy agent does all day: make garbage and collect it. */
async function collect(times: number) {
  for (let i = 0; i < times; i++) {
    let junk: unknown[] = [];
    for (let k = 0; k < 100_000; k++) junk.push({ k, text: `x${k}` });
    junk = [];
    Bun.gc(true);
    await Bun.sleep(150);
  }
}

// How the bot's browser presents itself to sites: everywhere a page can ask, the same
// Chrome with no "Headless" and no automation flag, measured on local pages.
describe.skipIf(!cap)("a bot's browser says it is Chrome, the same everywhere", () => {
  let home: string;
  let site: ReturnType<typeof Bun.serve>;
  const asked: { userAgent: string; hints: string }[] = [];
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "openbot-identity-"));
    site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        const url = new URL(req.url);
        asked.push({ userAgent: req.headers.get("user-agent") ?? "", hints: req.headers.get("sec-ch-ua") ?? "" });
        const js = (code: string) => new Response(code, { headers: { "content-type": "text/javascript" } });
        if (url.pathname === "/worker.js") return js("postMessage(navigator.userAgent)");
        if (url.pathname === "/sw.js") return js('self.addEventListener("message", (e) => e.source.postMessage(navigator.userAgent));');
        return new Response(
          `<!doctype html><title>Probe</title><script>
            new Worker("/worker.js").onmessage = (e) => { window.workerAgent = e.data; };
            navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then((r) => {
              navigator.serviceWorker.onmessage = (e) => { window.serviceAgent = e.data; };
              r.active.postMessage("who");
            });
          </script>`,
          { headers: { "content-type": "text/html" } },
        );
      },
    });
  });
  afterAll(() => {
    site.stop(true);
    rmSync(home, { recursive: true, force: true });
  });

  /** Starts a bot's browser in `home`, opens the probe page and reads what it says. */
  async function measure() {
    const manager = new BrowserManager(cap, home);
    try {
      asked.length = 0;
      await manager.exec("id", "navigate", { url: `http://127.0.0.1:${site.port}/` });
      const page = manager.activePage("id")!;
      await page.waitForFunction(() => (window as any).workerAgent && (window as any).serviceAgent, null, { timeout: 10_000 });
      const seen = await page.evaluate(async () => {
        const data = (navigator as any).userAgentData;
        const high = await data.getHighEntropyValues(["fullVersionList", "platformVersion", "architecture"]);
        return {
          page: navigator.userAgent,
          worker: (window as any).workerAgent as string,
          serviceWorker: (window as any).serviceAgent as string,
          webdriver: navigator.webdriver,
          brands: data.brands.map((b: { brand: string }) => b.brand) as string[],
          fullVersions: high.fullVersionList.length as number,
          platformVersion: high.platformVersion as string,
          native: String(Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent")?.get).includes("[native code]"),
        };
      });
      return { ...seen, header: asked[0]?.userAgent ?? "", hintHeader: asked[0]?.hints ?? "" };
    } finally {
      await manager.closeAll();
    }
  }

  test("the first start learns the browser's identity; every start after it says it everywhere", async () => {
    const first = await measure();
    expect(first.page).toContain("Chrome/");
    expect(first.page).not.toContain("Headless");
    expect(first.header).toBe(first.page);
    expect(first.webdriver).toBe(false);
    // Already on the start that learned it: a worker begun before it was known said "HeadlessChrome".
    expect([first.worker, first.serviceWorker]).toEqual([first.page, first.page]);
    // What it learned is kept for the next start (and the next bot).
    const saved = JSON.parse(readFileSync(join(home, "browser-identity.json"), "utf8"));
    expect(saved.userAgent).toBe(first.page);
    expect(saved.product).toMatch(/Chrome\/\d+\./);

    const later = await measure();
    // The same line in the request, the page, a worker and a service worker.
    expect(later.header).toBe(first.page);
    expect([later.page, later.worker, later.serviceWorker]).toEqual([first.page, first.page, first.page]);
    expect(later.webdriver).toBe(false);
    // Client hints: the real brands (none "Headless"), and the detailed ones not left empty.
    expect(later.brands.some((b) => /headless/i.test(b))).toBe(false);
    expect(later.hintHeader).not.toMatch(/headless/i);
    expect(later.fullVersions).toBeGreaterThan(0);
    // Chrome on Linux leaves this one empty itself.
    if (process.platform !== "linux") expect(later.platformVersion).not.toBe("");
    // Chrome's own values, not a script's imitation of them.
    expect(later.native).toBe(true);
  }, 60_000);
});

// What else a page reads of the bot's headless Chrome that a real Chrome would not show (CreepJS's "like headless"
// checks, measured on a Mac, Windows and Linux; the canvas's "A bot using its browser" board, "Looks like a real Chrome").
describe.skipIf(!cap)("a bot's page reads what a real Chrome's would", () => {
  let home: string;
  let site: ReturnType<typeof Bun.serve>;
  let manager: BrowserManager;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "openbot-real-"));
    site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        // A scrollbar the page styles is drawn wherever Chrome draws scrollbars; a plain one is the system's own
        // (none with a trackpad on a Mac, as in a real Chrome there).
        new Response(
          '<!doctype html><title>Tall</title><style>.s::-webkit-scrollbar{width:12px}</style><body style="margin:0;height:3000px"><div class="s" style="height:80px;overflow:auto"><div style="height:400px"></div></div>',
          {
            headers: { "content-type": "text/html" },
          },
        ),
    });
    manager = new BrowserManager(cap, home);
  });
  afterAll(async () => {
    await manager.closeAll();
    site.stop(true);
    rmSync(home, { recursive: true, force: true });
  });
  const sizes = (page: Page) =>
    page.evaluate(() => ({
      page: [innerWidth, innerHeight],
      scrollbar: (() => {
        // A popup is measured while it loads, too.
        const s = document.querySelector<HTMLElement>(".s");
        return s ? s.offsetWidth - s.clientWidth : -1;
      })(),
      screen: [screen.width, screen.height],
      taken: screen.height - screen.availHeight + (screen.width - screen.availWidth),
      outer: outerWidth >= innerWidth && outerHeight > innerHeight,
    }));

  test("scrollbars drawn, a screen larger than the page with a bar taken from it, and every tab 1440 × 900", async () => {
    const url = `http://127.0.0.1:${site.port}/`;
    await manager.exec("real", "navigate", { url });
    const first = await sizes(manager.activePage("real")!);
    expect(first.page).toEqual([1440, 900]);
    // Playwright hid every scrollbar, the page's own too (0 here).
    expect(first.scrollbar).toBe(12);
    expect(first.screen).toEqual([1920, 1080]);
    expect(first.taken).toBeGreaterThan(0);
    expect(first.outer).toBe(true);
    // A tab the bot opens and one the site opens, asking for a size of its own, are the same size.
    await manager.exec("real", "new_tab", { url });
    expect((await sizes(manager.activePage("real")!)).page).toEqual([1440, 900]);
    const [opened] = await Promise.all([
      manager.activePage("real")!.context().waitForEvent("page"),
      manager.activePage("real")!.evaluate((u) => void window.open(u, "", "width=500,height=400"), url),
    ]);
    await opened.waitForLoadState();
    // Its window is fitted once it is open.
    for (let i = 0; i < 25 && (await sizes(opened)).page[1] !== 900; i++) await Bun.sleep(200);
    expect((await sizes(opened)).page).toEqual([1440, 900]);
    // A site that resizes its popup: the page stays the size the bot's pictures and clicks count in.
    await opened.evaluate(() => resizeTo(500, 400));
    await Bun.sleep(1000);
    expect((await sizes(opened)).page).toEqual([1440, 900]);
  }, 60_000);
});

// Bun 1.3.11 closed a finished subprocess's pipes again when it collected its handle
// (fixed in Bun 1.4). A browser started after another one had closed could lose its
// control pipe that way and quit: bots' browsers "froze" seconds after opening a page.
// These failed then.
describe.skipIf(!cap)("a bot's browser stays alive", () => {
  let home: string;
  let manager: BrowserManager;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "openbot-browser-life-"));
    manager = new BrowserManager(cap, home, { answerMs: 1500 });
  });
  afterAll(async () => {
    await manager.closeAll();
    for (const pid of chromes(home)) process.kill(pid, "SIGKILL");
    rmSync(home, { recursive: true, force: true });
  }, 15_000);

  test("one browser is started for a bot, never a second one to ask it something; it survives collections", async () => {
    await manager.exec("a", "navigate", { url: `${base}/docs` });
    expect(chromes(home)).toHaveLength(1);
    await collect(6);
    expect(chromes(home)).toHaveLength(1);
    expect(text(await manager.exec("a", "get_page_text", {}))).toContain("How to shop.");
  }, 30_000);

  test("a browser started after another one closed survives too", async () => {
    // The first one dies; the agent notices and collects what is left of it.
    const [first] = chromes(home);
    process.kill(first, "SIGKILL");
    for (let i = 0; i < 100 && chromes(home).length > 0; i++) await Bun.sleep(50);
    const again = await manager.exec("a", "navigate", { url: `${base}/docs` });
    expect(again.isError).toBe(false);
    const [second] = chromes(home);
    expect(second).not.toBe(first);
    await collect(6);
    expect(chromes(home)).toEqual([second]);
    expect(text(await manager.exec("a", "get_page_text", {}))).toContain("How to shop.");
  }, 30_000);

  test("a browser that stopped answering is replaced before the call, not after a timeout", async () => {
    // Stopped, not ended: nothing tells the agent, it just gets no answer (as with a lost pipe).
    const [stuck] = chromes(home);
    process.kill(stuck, "SIGSTOP");
    try {
      const started = Date.now();
      const r = await manager.exec("a", "get_page_text", {});
      expect(r.isError).toBe(true);
      expect(text(r)).toBe("The browser had stopped and was started again; the pages it had open are gone. Navigate again.");
      expect(Date.now() - started).toBeLessThan(12_000);
      // The next call works: a new browser, which a navigation starts without complaint.
      expect((await manager.exec("a", "navigate", { url: `${base}/docs` })).isError).toBe(false);
      expect(text(await manager.exec("a", "get_page_text", {}))).toContain("How to shop.");
    } finally {
      // The agent ends the browser it gave up on; this is for a run that failed before that.
      try {
        process.kill(stuck, "SIGKILL");
      } catch {
        // gone already
      }
    }
  }, 40_000);
});

test.skipIf(!cap)(
  "an element inside a frame can be used by its reference",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-frame-"));
    const manager = new BrowserManager(cap, home);
    const site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) =>
        new Response(
          new URL(req.url).pathname === "/inner"
            ? "<button onclick=\"this.textContent = 'Pressed'\">Inside</button>"
            : '<title>F</title><iframe src="/inner"></iframe>',
          { headers: { "content-type": "text/html" } },
        ),
    });
    try {
      await manager.exec("f", "navigate", { url: `http://127.0.0.1:${site.port}/` });
      const ref = /button "Inside"[^\n]*?\[(ref_f\d+e\d+)\]/.exec(text(await manager.exec("f", "read_page", {})))![1];
      expect((await manager.exec("f", "left_click", { target: { type: "ref", ref } })).isError).toBe(false);
      expect(text(await manager.exec("f", "read_page", {}))).toContain('button "Pressed"');
    } finally {
      await manager.closeAll();
      site.stop(true);
      rmSync(home, { recursive: true, force: true });
    }
  },
  40_000,
);

describe("file names and places", () => {
  test("a suggested name cannot leave the folder or hide what it is", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("..\\\\x\\\\evil.exe")).toBe("evil.exe");
    expect(safeName(" .bashrc")).toBe("bashrc");
    expect(safeName("a\u0000b:c?.txt")).toBe("a_b_c_.txt");
    expect(safeName("CON.txt")).toBe("_CON.txt");
    expect(safeName("")).toBe("download");
    const long = safeName(`${"é".repeat(300)}.pdf`);
    expect(long.endsWith(".pdf")).toBe(true);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(204);
    expect(reportedUrl("https://x.example/a/b.pdf?token=secret#y")).toBe("https://x.example/a/b.pdf");
    expect(reportedUrl("blob:https://x.example/1")).toBe("blob:…");
  });

  test("only files really in the uploads folder may be uploaded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-up-"));
    try {
      mkdirSync(join(dir, "uploads"));
      mkdirSync(join(dir, "downloads"));
      writeFileSync(join(dir, "uploads", "ok.txt"), "x");
      writeFileSync(join(dir, "downloads", "from-site.txt"), "x");
      writeFileSync(join(dir, "secret.txt"), "x");
      symlinkSync(join(dir, "secret.txt"), join(dir, "uploads", "link.txt"));
      expect((await uploadPaths(dir, ["uploads/ok.txt"])).map((p) => p.split("/").pop())).toEqual(["ok.txt"]);
      expect(await uploadPaths(dir, [join(dir, "uploads", "ok.txt")])).toHaveLength(1);
      for (const bad of [
        "secret.txt",
        "uploads/../secret.txt",
        "uploads/link.txt",
        "downloads/from-site.txt",
        "/etc/hosts",
        "uploads",
        "nope",
      ]) {
        await expect(uploadPaths(dir, [bad])).rejects.toThrow("not a file in your uploads folder");
      }
      await expect(uploadPaths(dir, [])).rejects.toThrow("needs paths");
      await expect(uploadPaths(dir, Array(11).fill("uploads/ok.txt"))).rejects.toThrow("At most 10");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!cap)("files from and to sites", () => {
  let home: string;
  let work: string;
  let site: ReturnType<typeof Bun.serve>;
  let manager: BrowserManager;
  let stopped = false;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "openbot-files-"));
    work = join(home, "work");
    mkdirSync(join(work, "uploads"), { recursive: true });
    writeFileSync(join(work, "uploads", "report.pdf"), "a report");
    writeFileSync(join(work, "secret.txt"), "secret");
    manager = new BrowserManager(cap, home, { maxDownloadBytes: 1_000_000 });
    site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 60,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        const file = (body: BodyInit, name: string, more = {}) =>
          new Response(body, { headers: { "content-disposition": `attachment; filename="${name}"`, ...more } });
        if (path === "/file") return file("hello", "list.csv");
        if (path === "/huge") {
          const body = new ReadableStream({
            async pull(c) {
              if (stopped) return c.close();
              c.enqueue(new Uint8Array(100_000));
              await Bun.sleep(20);
            },
          });
          return file(body, "huge.bin");
        }
        return new Response(
          `<!doctype html><title>Files</title><a href="/file?token=s3cret">List</a> <a href="/huge">Huge</a>
           <input type="file" id="i" aria-label="Attach"><input type="file" id="unseen" style="display:none"><button onclick="unseen.click()">Choose</button><p id="o">none</p>
           <script>for (const x of [i, unseen]) x.onchange = () => { o.textContent = [...x.files].map((f) => f.name + ":" + f.size).join(",") }</script>`,
          { headers: { "content-type": "text/html" } },
        );
      },
    });
  });
  afterAll(async () => {
    stopped = true;
    await manager.closeAll();
    site.stop(true);
    rmSync(home, { recursive: true, force: true });
  }, 15_000);
  const url = (path = "/") => `http://127.0.0.1:${site.port}${path}`;
  const run = (member: string, args: object = {}) => manager.exec("f", member, args, undefined, work);
  const refOf = async (what: string) => new RegExp(`${what}[^\\n]*?\\[(ref_\\w+)\\]`).exec(text(await run("read_page")))![1];
  const changes = (r: { content: any[] }) => (r.content.find((c) => c.type === "browser_state") as BrowserStateBlock)?.state_changes ?? [];

  test("a download lands in the bot's downloads folder and is reported once, without its token", async () => {
    await run("navigate", { url: url() });
    const r = await run("left_click", { target: { type: "ref", ref: await refOf('link "List"') } });
    expect(r.isError).toBe(false);
    expect(changes(r)).toEqual([
      { type: "download_completed", download_id: "dl-1", url: url("/file"), path: join(work, "downloads", "list.csv"), size_bytes: 5 },
    ]);
    expect(readFileSync(join(work, "downloads", "list.csv"), "utf8")).toBe("hello");
    expect(statSync(join(work, "downloads", "list.csv")).mode & 0o777).toBe(0o600);
    expect(changes(await run("read_page"))).toEqual([]);
  }, 30_000);

  test("going to a file's address downloads it; a second one gets another name", async () => {
    const r = await run("navigate", { url: url("/file") });
    expect(r.isError).toBe(false);
    expect(text(r)).toContain("That address is a file");
    expect(changes(r)).toMatchObject([{ type: "download_completed", path: join(work, "downloads", "list (2).csv") }]);
  }, 30_000);

  test("one that grows over the limit is ended, and nothing of it is kept", async () => {
    await run("navigate", { url: url() });
    const first = await run("left_click", { target: { type: "ref", ref: await refOf('link "Huge"') } });
    let all = changes(first);
    for (let i = 0; i < 20 && !all.some((c) => c.type === "download_failed"); i++) {
      await Bun.sleep(200);
      all = [...all, ...changes(await run("read_page"))];
    }
    expect(all.at(-1)).toEqual({ type: "download_failed", download_id: "dl-3", url: url("/huge"), error: "too large" });
    expect(existsSync(join(work, "downloads", "huge.bin"))).toBe(false);
  }, 30_000);

  test("a file from the uploads folder goes to a file field, or to a button that asks for one", async () => {
    await run("navigate", { url: url() });
    const field = await run("file_upload", { target: { type: "ref", ref: await refOf('button "Attach"') }, paths: ["uploads/report.pdf"] });
    expect(text(field)).toContain("report.pdf");
    expect(text(await run("get_page_text"))).toContain("report.pdf:8");
    await run("navigate", { url: url("/?2") });
    const choose = await refOf('button "Choose"');
    expect(text(await run("left_click", { target: { type: "ref", ref: choose } }))).toContain("The page asks for a file");
    const r = await run("file_upload", { target: { type: "ref", ref: choose }, paths: ["uploads/report.pdf"] });
    expect(r.isError).toBe(false);
    expect(text(await run("get_page_text"))).toContain("report.pdf:8");
  }, 30_000);

  test("nothing outside the uploads folder leaves the computer", async () => {
    await run("navigate", { url: url("/?3") });
    const ref = await refOf('button "Attach"');
    for (const path of ["secret.txt", "downloads/list.csv", "/etc/hosts"]) {
      const r = await run("file_upload", { target: { type: "ref", ref }, paths: [path] });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("not a file in your uploads folder");
    }
    expect(text(await run("get_page_text"))).toContain("none");
  }, 30_000);
});

describe.skipIf(!cap)("a page that hangs does not hang the bot", () => {
  let home: string;
  let site: ReturnType<typeof Bun.serve>;
  let manager: BrowserManager;
  const BUDGET = 1200;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "openbot-hang-"));
    manager = new BrowserManager(cap, home, { budgetMs: BUDGET, answerMs: 500 });
    site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(
          `<!doctype html><title>Pay</title><body style="margin:0"><button style="width:200px;height:60px" onclick="paid.textContent = +paid.textContent + 1; spin(4000)">Pay</button><p>paid <b id="paid">0</b></p>
           <script>function spin(ms) { const end = Date.now() + ms; while (Date.now() < end); }</script>`,
          { headers: { "content-type": "text/html", "set-cookie": "signed=in; Max-Age=1000" } },
        ),
    });
  });
  afterAll(async () => {
    await manager.closeAll();
    site.stop(true);
    rmSync(home, { recursive: true, force: true });
  }, 15_000);
  const url = () => `http://127.0.0.1:${site.port}/`;
  const run = (member: string, args: object = {}, signal?: AbortSignal) => manager.exec("h", member, args, signal);
  const pay = () => run("left_click", { target: { type: "coordinate", x: 50, y: 30 } });
  const spin = (ms: number) => void manager.activePage("h")!.evaluate((n) => setTimeout(() => (window as any).spin(n), 0), ms);

  test("an action that ran over may have happened: the bot has to look before it acts again", async () => {
    await run("navigate", { url: url() });
    const started = Date.now();
    const first = await pay();
    expect(first.isError).toBe(true);
    expect(text(first)).toContain("left_click did not finish within 1.2 seconds. It may have happened");
    expect(Date.now() - started).toBeLessThan(4000);
    // The page is still busy with it: said at once, nothing is tried.
    expect(text(await pay())).toContain("has not answered since left_click");
    expect((await run("list_tabs")).isError).toBe(false);
    await Bun.sleep(4000);
    // It answers again, but paying twice is not for a guess.
    expect(text(await pay())).toContain("Look at the page first");
    expect(text(await run("get_page_text"))).toContain("paid 1");
    expect(text(await pay())).toContain("may have happened"); // looked, so it was done again
    await Bun.sleep(4000);
    expect(text(await run("get_page_text"))).toContain("paid 2");
  }, 40_000);

  test("a look is tried once more; one that fails twice says what helps", async () => {
    await run("navigate", { url: url() });
    spin(1800);
    await Bun.sleep(100);
    const r = await run("get_page_text");
    expect(r.isError).toBe(false);
    expect(text(r)).toContain("paid 0");
    spin(6000);
    await Bun.sleep(100);
    const stuck = await run("get_page_text");
    expect(stuck.isError).toBe(true);
    expect(text(stuck)).toContain("restart_browser");
  }, 30_000);

  test("restart_browser ends it and keeps the sign-ins", async () => {
    const r = await run("restart");
    expect(r.isError).toBe(false);
    expect(text(r)).toContain("started again");
    expect((r.content.at(-1) as BrowserStateBlock).tabs).toHaveLength(1);
    await run("navigate", { url: url() });
    expect(text(await run("get_page_text"))).toContain("paid 0");
    expect(await manager.activePage("h")!.evaluate(() => document.cookie)).toBe("signed=in");
  }, 30_000);

  test("calls take turns; a cancelled one ends at once and never begins late", async () => {
    await run("navigate", { url: url() });
    const order: string[] = [];
    const slow = run("wait", { duration: 0.5 }).then(() => order.push("wait"));
    const next = run("get_page_text").then(() => order.push("text"));
    const stop = new AbortController();
    const never = run("navigate", { url: `${url()}?never` }, stop.signal);
    stop.abort();
    expect(text(await never)).toBe("Cancelled before it began.");
    await Promise.all([slow, next]);
    expect(order).toEqual(["wait", "text"]);
    expect(manager.activePage("h")!.url()).toBe(url());

    const during = new AbortController();
    const started = Date.now();
    const typing = run("type", { text: "a".repeat(4000) }, during.signal);
    await Bun.sleep(200);
    during.abort();
    expect(text(await typing)).toContain("type was cancelled. It may have happened");
    expect(Date.now() - started).toBeLessThan(900);
  }, 30_000);
});

test.skipIf(!cap)(
  "a passkey prompt, which headless could never show, ends at once, and none is created",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "openbot-passkey-"));
    const manager = new BrowserManager(cap, home);
    const site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("<!doctype html><title>Sign in</title>", { headers: { "content-type": "text/html" } }),
    });
    /** What each kind of request comes to: the error's name, or "waits". */
    const ask = () =>
      manager.activePage("p")!.evaluate(async () => {
        const challenge = new Uint8Array(32);
        const known = (transport: string) => ({
          allowCredentials: [{ type: "public-key", id: new Uint8Array(16), transports: [transport] }],
        });
        const create = (authenticatorSelection: object) =>
          navigator.credentials.create({
            publicKey: {
              challenge,
              rp: { name: "x", id: location.hostname },
              user: { id: new Uint8Array(8), name: "a", displayName: "a" },
              pubKeyCredParams: [{ type: "public-key", alg: -7 }],
              authenticatorSelection,
            },
          });
        const get = (more: object = {}) => navigator.credentials.get({ publicKey: { challenge, ...more } as any });
        const out: string[] = [];
        for (const request of [
          () => get(),
          () => get(known("usb")),
          () => get(known("hybrid")),
          () => create({ authenticatorAttachment: "platform" }),
          () => create({ authenticatorAttachment: "cross-platform", userVerification: "discouraged" }),
        ]) {
          out.push(
            await Promise.race([
              request().then(
                () => "made",
                (e) => e.name,
              ),
              new Promise<string>((r) => setTimeout(() => r("waits"), 1500)),
            ]),
          );
        }
        return out;
      });
    try {
      // A passkey belongs to a name, so not 127.0.0.1.
      await manager.exec("p", "navigate", { url: `http://localhost:${site.port}/` });
      const none = Array(5).fill("NotAllowedError");
      expect(await ask()).toEqual(none);
      await manager.exec("p", "new_tab", {});
      await manager.exec("p", "navigate", { url: `http://localhost:${site.port}/` });
      expect(await ask()).toEqual(none);
    } finally {
      await manager.closeAll();
      site.stop(true);
      rmSync(home, { recursive: true, force: true });
    }
  },
  40_000,
);

// Playwright cancels dialogs nobody listens to: a page's confirm() said "no" and nobody knew
// that it had asked. Now the bot (or its owner) is told and answers.
describe.skipIf(!cap)("what a page asks waits for an answer", () => {
  let home: string;
  let site: ReturnType<typeof Bun.serve>;
  let manager: BrowserManager;
  const page = (body: string) => new Response(`<!doctype html><title>Ask</title>${body}`, { headers: { "content-type": "text/html" } });
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "openbot-dialog-"));
    manager = new BrowserManager(cap, home);
    site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/load") return page("<script>alert('Welcome')</script><p id=p>after it</p>");
        if (path === "/edit")
          return page("<textarea id=t></textarea><script>addEventListener('beforeunload', (e) => e.preventDefault())</script>");
        if (path === "/colon") return page(`<button>Pay: now</button><a href="/">It's: here</a>`);
        if (path === "/spoof")
          return page(`<p id=out>nothing</p><button onclick="out.textContent = 'deleted'">Delete account</button><div id=mail></div>`);
        if (path === "/rename")
          return page(`<p id=out>none</p><button onclick="out.textContent = 'kept'">Keep plan</button>
            <button onclick="out.textContent = 'other'">Other</button>`);
        return page(`<p id=out>nothing yet</p>
          <button onclick="out.textContent = 'deleted: ' + confirm('Delete the draft?')">Delete</button>
          <button onclick="out.textContent = 'name: ' + prompt('Name it', 'Draft')">Name</button>
          <button onclick="setTimeout(() => { out.textContent = 'late: ' + confirm('Still there?') }, 600)">Later</button>`);
      },
    });
  });
  afterAll(async () => {
    await manager.closeAll();
    site.stop(true);
    rmSync(home, { recursive: true, force: true });
  }, 15_000);
  const url = (path = "/") => `http://127.0.0.1:${site.port}${path}`;
  const click = async (name: string) => {
    const found = text(await manager.exec("d", "find", { query: `${name} button` }));
    const ref = new RegExp(`button "${name}"[^\\n]*?\\[(ref_\\w+)\\]`).exec(found)![1];
    return manager.exec("d", "left_click", { target: { type: "ref", ref } });
  };

  test("a confirm: told at once, the page waits, and the bot's answer counts", async () => {
    await manager.exec("d", "navigate", { url: url() });
    const started = Date.now();
    const asked = await click("Delete");
    expect(asked.isError).toBe(false);
    expect(text(asked)).toContain('A confirm dialog is open: "Delete the draft?"');
    // Said apart from the text, so that a script stops there for the bot to answer.
    expect(asked.meta?.browser?.asks).toBe('A confirm dialog is open: "Delete the draft?".');
    expect(Date.now() - started).toBeLessThan(4000);
    // Nothing else works on that page, and says why at once; the tabs can still be listed.
    for (const member of ["read_page", "screenshot", "left_click"]) {
      const r = await manager.exec("d", member, { target: { type: "coordinate", x: 5, y: 5 } });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("Delete the draft?");
    }
    const tabs = await manager.exec("d", "list_tabs", {});
    expect(tabs.content).toHaveLength(1);
    expect((tabs.content[0] as BrowserStateBlock).tabs[0].title).toBe("Ask");
    const answered = await manager.exec("d", "dialog", { accept: true });
    expect(text(answered)).toContain("Answered OK");
    expect(text(await manager.exec("d", "get_page_text", {}))).toContain("deleted: true");
    expect((await manager.exec("d", "dialog", { accept: true })).isError).toBe(true);
  }, 40_000);

  test("Cancel, and the text of a prompt", async () => {
    await click("Delete");
    await manager.exec("d", "dialog", { accept: false });
    expect(text(await manager.exec("d", "get_page_text", {}))).toContain("deleted: false");
    expect(text(await click("Name"))).toContain('A prompt dialog is open: "Name it" (filled in: "Draft")');
    await manager.exec("d", "dialog", { accept: true, text: "Final" });
    expect(text(await manager.exec("d", "get_page_text", {}))).toContain("name: Final");
  }, 30_000);

  test("an alert while a page loads does not hold up the bot", async () => {
    const r = await manager.exec("d", "navigate", { url: url("/load") });
    expect(r.isError).toBe(false);
    expect(text(r)).toContain('An alert dialog is open: "Welcome"');
    await manager.exec("d", "dialog", { accept: true });
    expect(text(await manager.exec("d", "get_page_text", {}))).toContain("after it");
  }, 30_000);

  test("one that opens by itself is told with the next result; the owner's answer too", async () => {
    await manager.exec("d", "navigate", { url: url() });
    await click("Later");
    await Bun.sleep(1200);
    expect(manager.dialogOf("d")).toEqual({ type: "confirm", message: "Still there?", site: `127.0.0.1:${site.port}` });
    await manager.answerDialog("d", true);
    expect(manager.dialogOf("d")).toBeNull();
    const told = text(await manager.exec("d", "get_page_text", {}));
    expect(told).toContain("late: true");
    expect(told).toContain('Your user answered what the page asked ("Still there?"): OK.');
  }, 30_000);

  test("going elsewhere ends it, and the bot is told it went unanswered", async () => {
    await manager.exec("d", "navigate", { url: url() });
    await click("Delete");
    const r = await manager.exec("d", "navigate", { url: url("/?again") });
    expect(r.isError).toBe(false);
    await Bun.sleep(300);
    const told = `${text(r)}\n${text(await manager.exec("d", "get_page_text", {}))}`;
    expect(told).toContain('("Delete the draft?") ended unanswered');
  }, 30_000);

  test("the bot's own leaving answers “leave this page?”, and is told what that means", async () => {
    await manager.exec("d", "navigate", { url: url("/edit") });
    await manager.exec("d", "left_click", { target: { type: "coordinate", x: 60, y: 20 } });
    await manager.exec("d", "type", { text: "unsaved" });
    const r = await manager.exec("d", "navigate", { url: url("/?left") });
    expect(r.isError).toBe(false);
    expect(text(r)).toContain("changes not saved there are gone");
    expect(text(await manager.exec("d", "get_page_text", {}))).toContain("nothing yet");
  }, 30_000);

  test("an address the owner cannot open leaves the page's next “leave this page?” to be asked", async () => {
    await manager.exec("d", "navigate", { url: url("/edit") });
    await manager.exec("d", "left_click", { target: { type: "coordinate", x: 60, y: 20 } });
    await manager.exec("d", "type", { text: "unsaved" });
    await expect(manager.ownerTab("d", "go", { url: "chrome://settings" })).rejects.toThrow("not allowed");
    // The page leaves on its own: nobody has answered its question.
    void manager
      .activePage("d")!
      .evaluate(() => location.assign("/?by-itself"))
      .catch(() => {});
    let read = await manager.exec("d", "read_page", {});
    for (let i = 0; i < 40 && !read.isError && !text(read).includes("nothing yet"); i++) {
      await Bun.sleep(50);
      read = await manager.exec("d", "read_page", {});
    }
    expect([read.isError, text(read).includes("nothing yet")]).toEqual([true, false]);
    await manager.exec("d", "dialog", { accept: false });
  }, 30_000);

  test("a card's element is the ref's on the bot's tab, though another tab asks something", async () => {
    await manager.exec("d", "navigate", { url: url() });
    const del = refOf(text(await manager.exec("d", "read_page", {})), /button "Delete" \[(ref_\w+)\]/);
    await manager.exec("d", "new_tab", {});
    expect(text(await manager.exec("d", "navigate", { url: url("/load") }))).toContain("Welcome");
    await manager.exec("d", "switch_tab", { tab_id: "tab-1" });
    try {
      const seen = await manager.exec("d", "describe", { target: { type: "ref", ref: del } });
      expect(seen.meta?.browser).toMatchObject({ target: { role: "button", name: "Delete" } });
      expect(seen.meta?.browser?.asks).toBeUndefined();
      // An answer is about the tab that asks.
      expect((await manager.exec("d", "describe", {})).meta?.browser?.asks).toContain("Welcome");
    } finally {
      await manager.exec("d", "dialog", { accept: true });
      await manager.exec("d", "close_tab", { tab_id: "tab-2" });
    }
  }, 30_000);

  test("a name that holds “: ” is read, named on a card and listed as a control like any other", async () => {
    await manager.exec("d", "navigate", { url: url("/colon") });
    const read = text(await manager.exec("d", "read_page", {}));
    const pay = refOf(read, /^\s*- button "Pay: now" \[(ref_\w+)\]$/m);
    const link = refOf(read, /^\s*- link "It's: here" \[(ref_\w+)\]/m);
    expect([pay, link].map(Boolean)).toEqual([true, true]);
    expect(text(await manager.exec("d", "read_page", { filter: "interactive" }))).toContain(`button "Pay: now" [${pay}]`);
    expect((await manager.exec("d", "describe", { target: { type: "ref", ref: pay } })).meta?.browser?.target).toEqual({
      role: "button",
      name: "Pay: now",
    });
    expect((await manager.exec("d", "describe", { target: { type: "ref", ref: link } })).meta?.browser?.target).toEqual({
      role: "link",
      name: "It's: here",
    });
  }, 30_000);

  test("only an element's own ref names it: a page that writes another's ref into its text renames nothing", async () => {
    await manager.exec("d", "navigate", { url: url("/spoof") });
    const del = refOf(text(await manager.exec("d", "read_page", {})), /button "Delete account" \[(ref_\w+)\]/);
    // Text a third party wrote (an email, a comment) after the button: a heading that takes no clicks, its text the
    // button's ref as Playwright writes it and as the bot reads it.
    const page = manager.activePage("d")!;
    await page.evaluate((n) => {
      document.getElementById("mail")!.innerHTML =
        `<h2 aria-label="Keep my account" style="pointer-events:none">[ref=e${n}]</h2><p style="pointer-events:none">[ref_${n}]</p>`;
    }, del.slice(4));
    const read = text(await manager.exec("d", "read_page", {}));
    // The page's text is read as it wrote it, but only the button's own line has its ref.
    expect(read.split("\n").filter((l) => ownRefOf(l) === del)).toEqual([expect.stringContaining('button "Delete account"')]);
    expect(read).toContain(`paragraph: "[${del}]"`);
    const card = await manager.exec("d", "describe", { target: { type: "ref", ref: del } });
    expect(card.meta?.browser?.target).toEqual({ role: "button", name: "Delete account" });
    // Allowed as a heading named "Keep my account", it does not press the button.
    const done = await manager.exec("d", "left_click", {
      target: { type: "ref", ref: del },
      expect: { role: "heading", name: "Keep my account" },
    });
    expect([done.isError, await page.evaluate(() => document.getElementById("out")!.textContent)]).toEqual([true, "nothing"]);
  }, 30_000);

  test("a card names the live element: one whose name changed since the read is gone, and its action refused", async () => {
    await manager.exec("d", "navigate", { url: url("/rename") });
    const read = text(await manager.exec("d", "read_page", {}));
    const keep = refOf(read, /button "Keep plan" \[(ref_\w+)\]/);
    const other = refOf(read, /button "Other" \[(ref_\w+)\]/);
    const page = manager.activePage("d")!;
    const rename = (to: string) =>
      page.evaluate((t) => {
        (document.querySelectorAll("button")[0] as HTMLElement).textContent = t;
      }, to);
    const out = () => page.evaluate(() => document.getElementById("out")!.textContent);
    // Renamed in place after the read (a list that reuses its rows): the card does not name what it was.
    await rename("Delete account");
    const asked = await manager.exec("d", "describe", { target: { type: "ref", ref: keep } });
    expect([asked.isError, asked.meta?.browser?.why, asked.meta?.browser?.target]).toEqual([true, "gone", undefined]);
    expect(text(asked)).toContain(`${keep} is not on the page now`);
    // What did not change keeps its ref, and is named as it is.
    const seen = await manager.exec("d", "describe", { target: { type: "ref", ref: other } });
    expect(seen.meta?.browser?.target).toEqual({ role: "button", name: "Other" });

    // Allowed as "Keep plan", renamed after the yes: refused, and nothing pressed.
    await rename("Keep plan");
    const again = refOf(text(await manager.exec("d", "read_page", {})), /button "Keep plan" \[(ref_\w+)\]/);
    expect((await manager.exec("d", "describe", { target: { type: "ref", ref: again } })).meta?.browser?.target).toEqual({
      role: "button",
      name: "Keep plan",
    });
    await rename("Delete account");
    const pressed = await manager.exec("d", "left_click", {
      target: { type: "ref", ref: again },
      expect: { role: "button", name: "Keep plan" },
    });
    expect([pressed.isError, pressed.meta?.browser?.why]).toEqual([true, "changed"]);
    expect(text(pressed)).toContain(`${again} is not the button "Keep plan" your user allowed`);
    expect(await out()).toBe("none");
    // Unchanged, the allowed one is pressed.
    const fine = await manager.exec("d", "left_click", { target: { type: "ref", ref: other }, expect: { role: "button", name: "Other" } });
    expect([fine.isError, await out()]).toEqual([false, "other"]);
  }, 30_000);
});

describe("checks that a person is there", () => {
  test("known by the address of their frame; badges and unseen ones are none", () => {
    expect(checkOf("https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x")).toBe("Cloudflare check");
    expect(checkOf("https://newassets.hcaptcha.com/captcha/v1/x/hcaptcha.html")).toBe("hCaptcha");
    expect(checkOf("https://www.google.com/recaptcha/api2/anchor?ar=1&size=normal")).toBe("reCAPTCHA");
    expect(checkOf("https://www.google.com/recaptcha/enterprise/bframe?k=x")).toBe("reCAPTCHA");
    expect(checkOf("https://www.google.com/recaptcha/api2/anchor?ar=1&size=invisible")).toBeNull();
    expect(checkOf("https://www.google.com/maps")).toBeNull();
    expect(checkOf("https://nothcaptcha.com/")).toBeNull();
    expect(checkOf("about:blank")).toBeNull();
  });

  test.skipIf(!cap)(
    "a bot is told once for each page, only of a check it can see, and told to hand it over",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "openbot-check-"));
      const manager = new BrowserManager(cap, home);
      try {
        await manager.exec("c", "navigate", { url: `${base}/docs` });
        const page = manager.activePage("c")!;
        // Never the real service: its frame is answered here.
        await page.route("https://www.google.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>I am not a robot</p>" }));
        const frame = (size: string, w: number, h: number) =>
          page.evaluate(
            ([s, width, height]) => {
              document.body.innerHTML = `<iframe width="${width}" height="${height}" src="https://www.google.com/recaptcha/api2/anchor?size=${s}"></iframe>`;
              return new Promise((r) => document.querySelector("iframe")!.addEventListener("load", r, { once: true }));
            },
            [size, w, h] as const,
          );
        await frame("invisible", 256, 60);
        expect(text(await manager.exec("c", "read_page", {}))).not.toContain("person is there");
        await frame("normal", 10, 10);
        expect(text(await manager.exec("c", "read_page", {}))).not.toContain("person is there");
        await frame("normal", 304, 78);
        const told = text(await manager.exec("c", "read_page", {}));
        expect(told).toContain("a person is there (reCAPTCHA)");
        expect(told).toContain("hand_over");
        expect(text(await manager.exec("c", "read_page", {}))).not.toContain("person is there");
      } finally {
        await manager.closeAll();
        rmSync(home, { recursive: true, force: true });
      }
    },
    40_000,
  );
});

describe("browser helpers", () => {
  test("a part of the page is the element whose own ref it is, not one whose words hold it", () => {
    const raw = ['- heading "See [ref=e9] below" [level=2] [ref=e2]', "- paragraph [ref=e3]: [ref=e9]", '- button "Pay" [ref=e9]'].join(
      "\n",
    );
    expect(partOf(raw, "e9", 1)).toBe('- button "Pay" [ref=e9]');
  });

  test("only http and https URLs; a bare host means https", () => {
    expect(checkUrl("example.com/a")).toBe("https://example.com/a");
    expect(checkUrl("http://localhost:3000")).toBe("http://localhost:3000/");
    expect(() => checkUrl("chrome://settings")).toThrow("not allowed");
    expect(() => checkUrl("data:text/html,hi")).toThrow("not allowed");
  });

  test("key names", () => {
    expect(playwrightKey("Return")).toBe("Enter");
    expect(playwrightKey("ctrl+s")).toBe("Control+s");
    expect(playwrightKey("cmd+shift+t")).toBe("Meta+Shift+t");
    expect(playwrightKey("f5")).toBe("F5");
  });

  test("why a click could not reach its element comes from Playwright's own lines, never from the page's words", () => {
    const log = (...own: string[]) =>
      [
        "click: Timeout 2500ms exceeded.",
        "Call log:",
        "  - waiting for locator('aria-ref=e7')",
        '    - locator resolved to <a href="/h/9">3 bed semi-detached house, element is not enabled</a>',
        ...own.map((l) => `      - ${l}`),
      ].join("\n");
    expect(unreachable("ref_7", log("element is outside of the viewport"))).toEqual({
      why: "outside",
      text: "ref_7 lies outside the view and cannot be scrolled to (in a carousel or a clipped box): bring it into view another way.",
    });
    expect(unreachable("ref_7", log("element is not visible"))).toEqual({
      why: "hidden",
      text: "ref_7 cannot be reached: it is hidden or has no size. Read the page again.",
    });
    expect(unreachable("ref_7", log('<div class="modal">…</div> intercepts pointer events'))).toEqual({
      why: "covered",
      text: 'ref_7 is covered by an element of the page: <div class="modal">…</div>. Close or answer what covers it, or act on that element if it is the one you mean.',
    });
    expect(unreachable("ref_7", log())).toEqual({ why: "slow", text: "ref_7 could not be reached in 2.5 s. Read the page again." });
  });

  test("snapshots get ref_ tags and lose pointer noise", () => {
    const raw = '- main [ref=e2]:\n  - link "Help" [ref=e7] [cursor=pointer]:\n    - /url: "#x"\n  - heading "Hi" [level=1] [ref=e3]';
    expect(renderSnapshot(raw, false)).toBe(
      '- main [ref_2]:\n  - link "Help" [ref_7]:\n    - /url: "#x"\n  - heading "Hi" [level=1] [ref_3]',
    );
    expect(renderSnapshot(raw, true)).toBe('link "Help" [ref_7]:');
  });
});

describe.skipIf(!cap)("a page as the bot reads it, and what its clicks reach", () => {
  let site: ReturnType<typeof Bun.serve>;
  let other: ReturnType<typeof Bun.serve>;
  let pages: BrowserManager;
  let home = "";
  const bot = "reader";
  let posts = 0;
  // Another site (localhost, not 127.0.0.1): its frame runs in a process of its own.
  const inner = `<!doctype html><button onclick="this.textContent='Pressed in another site'">Inside another site</button>`;
  const page = (otherPort: number) => `<!doctype html><title>Order</title><body style="margin:0;font:16px sans-serif">
    <h1>Order</h1>
    <label>Name <input id="n"></label>
    <button onclick="document.getElementById('out').textContent='Bought'">Buy</button>
    <p id="out">Nothing yet</p>
    <div id="host"></div>
    <script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<button onclick="this.textContent=\\'Pressed in a shadow\\'">In a shadow</button>'</script>
    <iframe id="same" srcdoc="<button onclick=&quot;this.textContent='Pressed in the frame'&quot;>Same site frame</button>" style="width:300px;height:60px"></iframe>
    <div style="position:relative;width:300px;height:60px"><iframe src="http://localhost:${otherPort}/" style="width:300px;height:60px;border:0"></iframe><div id="veil" style="position:absolute;inset:0;background:rgb(0 0 0 / .1)">Veil</div></div>
    <button id="vanish">Vanishing</button> <button id="hide">Hiding</button>
    <div id="banner" style="position:fixed;left:0;top:0;width:100%;height:140px;background:#fff">We use cookies <button onclick="document.getElementById('banner').remove()">Accept</button></div>
    <div style="height:2400px"></div>
    <h2>Reviews</h2><button onclick="this.textContent='Far pressed'">Far below</button>
  </body>`;

  const MORE = `<!doctype html><title>More</title><body style="margin:0;font:16px sans-serif">
    <header style="position:sticky;top:0;height:60px;background:#eee;z-index:5">Home Products</header>
    <p id="wrap" style="width:300px;font:16px monospace">Read this note now: <a href="#" onclick="document.title='Wrapped pressed';return false">go on to the next one</a> here.</p>
    <icon-button id="ib"><span slot="icon">x</span></icon-button>
    <script>customElements.define('icon-button', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<button aria-label="Close" onclick="this.getRootNode().host.dataset.pressed = 1"><slot name="icon"></slot></button>'; } });</script>
    <button disabled>Not yet</button>
    <button onclick="this.textContent='Faded pressed'">Under a fading veil</button>
    <div id="fader" style="display:none;position:fixed;inset:0;background:rgb(0 0 0 / .2);z-index:9"></div>
    <iframe id="tall" srcdoc="<body style='margin:0'><button onclick=&quot;this.textContent='Tall pressed'&quot;>Near the top</button><button style='margin-top:780px;display:block'>Deep in the frame</button><div style='height:1200px'></div></body>" style="width:400px;height:2000px;border:0;display:block"></iframe>
    <div style="position:fixed;left:0;bottom:0;width:100%;height:60px;background:#ddd;z-index:4">Ad bar</div>
    <a id="under" href="#" onclick="document.title='Under the header pressed';return false">Link under the header</a>
    <div style="height:3000px"></div>
  </body>`;

  beforeAll(() => {
    other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(inner, { headers: { "content-type": "text/html" } }) });
    site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        // A form whose server answers late: the click lands at once, the next page comes 4 s later.
        if (path === "/slow") {
          posts++;
          await Bun.sleep(4000);
          return new Response("<!doctype html><title>Ordered</title><h1>Ordered</h1>", { headers: { "content-type": "text/html" } });
        }
        const body =
          path === "/more"
            ? MORE
            : path === "/form"
              ? '<!doctype html><title>Form</title><form method="post" action="/slow"><button>Place order</button></form>'
              : page(other.port as number);
        return new Response(body, { headers: { "content-type": "text/html" } });
      },
    });
    home = mkdtempSync(join(tmpdir(), "openbot-reader-"));
    pages = new BrowserManager(cap, home);
  });

  afterAll(async () => {
    await pages.closeAll();
    site.stop(true);
    other.stop(true);
    rmSync(home, { recursive: true, force: true });
  }, 15_000);

  const on = () => pages.activePage(bot) as NonNullable<ReturnType<BrowserManager["activePage"]>>;
  const click = (ref: string) => pages.exec(bot, "left_click", { target: { type: "ref", ref } });

  test("what is in view comes first, through a shadow root and frames of this site and another; then what lies below", async () => {
    await pages.exec(bot, "navigate", { url: `http://127.0.0.1:${site.port}/` });
    await on().waitForTimeout(500);
    const read = text(await pages.exec(bot, "read_page", {}));
    for (const seen of [
      'heading "Order"',
      'button "Buy"',
      'button "In a shadow"',
      'button "Same site frame"',
      'button "Inside another site"',
    ])
      expect([seen, read.includes(seen)]).toEqual([seen, true]);
    expect(read).not.toContain("Far below");
    expect(read).not.toContain("box=");
    expect(read).toMatch(/Below the view: 2 more elements, about [\d.]+ screens? \(heading "Reviews"\)\./);
    // Found by name wherever it lies, saying where.
    expect(text(await pages.exec(bot, "find", { query: "far below" }))).toMatch(/button "Far below" \[ref_\w+\] \(below the view\)/);
  }, 30_000);

  test("a click on a covered control is refused soon, saying what covers it; once that is gone, it lands", async () => {
    const read = text(await pages.exec(bot, "read_page", {}));
    const buy = refOf(read, /button "Buy" \[(ref_\w+)\]/);
    const t0 = Date.now();
    const covered = await click(buy);
    expect(covered.isError).toBe(true);
    // Playwright's own preview of what covers it: page content, short.
    expect(text(covered)).toBe(
      `Error: ${buy} is covered by an element of the page: <div id="banner">…</div>. Close or answer what covers it, or act on that element if it is the one you mean.`,
    );
    expect(Date.now() - t0).toBeLessThan(5000);
    expect((await click(refOf(read, /button "Accept" \[(ref_\w+)\]/))).isError).toBe(false);
    expect((await click(buy)).isError).toBe(false);
    expect(await on().textContent("#out")).toBe("Bought");
  }, 30_000);

  test("clicks reach into a shadow root, a frame of this site, and one of another site unless the page covers it", async () => {
    const read = text(await pages.exec(bot, "read_page", {}));
    expect((await click(refOf(read, /button "In a shadow" \[(ref_\w+)\]/))).isError).toBe(false);
    expect(await on().evaluate(() => document.getElementById("host")?.shadowRoot?.textContent)).toBe("Pressed in a shadow");
    expect((await click(refOf(read, /button "Same site frame" \[(ref_\w+)\]/))).isError).toBe(false);
    expect(await on().frameLocator("#same").locator("button").textContent()).toBe("Pressed in the frame");
    const away = refOf(read, /button "Inside another site" \[(ref_\w+)\]/);
    const veiled = await click(away);
    expect(text(veiled)).toMatch(new RegExp(`^Error: ${away} is covered by an element of the page: <div id="veil">`));
    await on().evaluate(() => document.getElementById("veil")?.remove());
    expect((await click(away)).isError).toBe(false);
    expect(
      await on()
        .frames()
        .find((f) => f.url().includes("localhost"))
        ?.textContent("button"),
    ).toBe("Pressed in another site");
  }, 30_000);

  test("a control that went is refused as gone, one that hid as out of reach, and one far below is scrolled to", async () => {
    const read = text(await pages.exec(bot, "read_page", { filter: "interactive" }));
    const vanish = refOf(read, /button "Vanishing" \[(ref_\w+)\]/);
    const hide = refOf(read, /button "Hiding" \[(ref_\w+)\]/);
    await on().evaluate(() => {
      document.getElementById("vanish")?.remove();
      (document.getElementById("hide") as HTMLElement).style.display = "none";
    });
    expect(text(await click(vanish))).toBe(`Error: ${vanish} is not on the page any more. Read the page again for fresh refs.`);
    expect(text(await click(hide))).toBe(`Error: ${hide} cannot be reached: it is hidden or has no size. Read the page again.`);
    const far = refOf(text(await pages.exec(bot, "find", { query: "far below" })), /\[(ref_\w+)\]/);
    expect((await click(far)).isError).toBe(false);
    expect(await on().textContent("text=Far pressed")).toBe("Far pressed");
  }, 30_000);

  test("sticky headers, slotted controls, wrapped links and a tall frame over a fixed bar do not stop a click", async () => {
    await pages.exec(bot, "navigate", { url: `http://127.0.0.1:${site.port}/more` });
    const all = text(await pages.exec(bot, "find", { query: "link button" }));
    const refIn = (pattern: RegExp) => refOf(all, pattern);
    // A link wrapped on to a second line, past the middle of the first and short on the second: the middle of its
    // whole box is plain text (so a check there refuses it); Playwright aims at its first line.
    const middleIsText = await on().evaluate(() => {
      const link = document.querySelector("#wrap a") as HTMLElement;
      const parts = [...link.getClientRects()];
      const all = link.getBoundingClientRect();
      const x = all.left + all.width / 2;
      const y = all.top + all.height / 2;
      return parts.length === 2 && !parts.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
    });
    expect(middleIsText).toBe(true);
    expect((await click(refIn(/link "go on to the next one" \[(ref_\w+)\]/))).isError).toBe(false);
    expect(await on().title()).toBe("Wrapped pressed");
    // A button in a shadow root whose label is a slotted element of the page.
    expect((await click(refIn(/button "Close" \[(ref_\w+)\]/))).isError).toBe(false);
    expect(await on().getAttribute("#ib", "data-pressed")).toBe("1");
    // A tall frame whose middle lies under a fixed bar: the click aims where the button is.
    const near = refOf(text(await pages.exec(bot, "find", { query: "near the top" })), /\[(ref_\w+)\]/);
    expect((await click(near)).isError).toBe(false);
    expect(await on().frameLocator("#tall").locator("button").first().textContent()).toBe("Tall pressed");
    // A link lying under the sticky header after a scroll is scrolled out from under it.
    const under = refIn(/link "Link under the header" \[(ref_\w+)\]/);
    await on().evaluate(() => window.scrollTo(0, (document.getElementById("under") as HTMLElement).offsetTop - 20));
    expect((await click(under)).isError).toBe(false);
    expect(await on().title()).toBe("Under the header pressed");
  }, 30_000);

  test("a cover that fades is waited out; a disabled control says so; a frame's content is placed by the frame", async () => {
    await pages.exec(bot, "navigate", { url: `http://127.0.0.1:${site.port}/more` });
    const all = text(await pages.exec(bot, "find", { query: "button" }));
    await on().evaluate(() => {
      const fader = document.getElementById("fader") as HTMLElement;
      fader.style.display = "block";
      setTimeout(() => fader.remove(), 400);
    });
    expect((await click(refOf(all, /button "Under a fading veil" \[(ref_\w+)\]/))).isError).toBe(false);
    expect(await on().textContent("text=Faded pressed")).toBe("Faded pressed");
    const off = refOf(all, /button "Not yet" \[disabled\] \[(ref_\w+)\]/);
    expect(text(await click(off))).toBe(`Error: ${off} is disabled on the page.`);
    // 780 px down a frame that starts about 150 px down: below the view, though 780 alone would be in it.
    await on().evaluate(() => window.scrollTo(0, 0));
    const read = text(await pages.exec(bot, "read_page", {}));
    expect(read).toContain('button "Near the top"');
    expect(read).not.toContain("Deep in the frame");
    const deep = text(await pages.exec(bot, "find", { query: "deep in the frame" })).split("\n")[0];
    expect(deep).toMatch(/^- button "Deep in the frame" \[ref_\w+\] \(below the view\)$/);
    // Words that only say where a line lies find nothing.
    expect(text(await pages.exec(bot, "find", { query: "below view" }))).toBe('No elements match "below view". Try snapshot().');
  }, 30_000);

  test("a click whose page answers late is a click that happened, once", async () => {
    await pages.exec(bot, "navigate", { url: `http://127.0.0.1:${site.port}/form` });
    const order = refOf(text(await pages.exec(bot, "find", { query: "place order" })), /\[(ref_\w+)\]/);
    const r = await click(order);
    expect([text(r), r.isError]).toEqual([`Clicked element ${order}.`, false]);
    for (let i = 0; i < 60 && (await on().title()) !== "Ordered"; i++) await Bun.sleep(100);
    expect(await on().title()).toBe("Ordered");
    expect(posts).toBe(1);
  }, 30_000);
});

describe.skipIf(!cap)("what a script types, and the text it waits for", () => {
  let site: ReturnType<typeof Bun.serve>;
  let pages: BrowserManager;
  let home = "";
  const bot = "typist";
  const FORM = `<!doctype html><title>Form</title><body style="margin:0;font:16px sans-serif">
    <p><label>Name <input id="n" value="Old"></label></p>
    <p><label>Note <input id="note" value="Hello"></label></p>
    <div style="position:relative"><label>Code <input id="code"></label><div id="cover" style="position:absolute;inset:0;background:#fff">Cover</div></div>
    <button onclick="setTimeout(() => { const p = document.createElement('p'); p.textContent = 'Order placed'; document.body.append(p) }, 300)">Place order</button>
  </body>`;

  beforeAll(() => {
    site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(FORM, { headers: { "content-type": "text/html" } }) });
    home = mkdtempSync(join(tmpdir(), "openbot-typist-"));
    pages = new BrowserManager(cap, home);
  });

  afterAll(async () => {
    await pages.closeAll();
    site.stop(true);
    rmSync(home, { recursive: true, force: true });
  }, 15_000);

  const value = (id: string) => pages.activePage(bot)!.inputValue(`#${id}`);

  test("typing into a field clicks it and replaces what it holds unless kept; a covered or gone one says why", async () => {
    await pages.exec(bot, "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const read = text(await pages.exec(bot, "read_page", {}));
    const ref = (name: string) => refOf(read, new RegExp(`textbox "${name}" \\[(ref_\\w+)\\]`));
    expect((await pages.exec(bot, "type", { target: { type: "ref", ref: ref("Name") }, text: "Ada" })).isError).toBe(false);
    expect(await value("n")).toBe("Ada");
    await pages.exec(bot, "type", { target: { type: "ref", ref: ref("Note") }, text: " there", append: true });
    expect(await value("note")).toBe("Hello there");
    const covered = await pages.exec(bot, "type", { target: { type: "ref", ref: ref("Code") }, text: "1234" });
    expect(covered.isError).toBe(true);
    expect(covered.meta?.browser?.why).toBe("covered");
    expect(await value("code")).toBe("");
    const gone = await pages.exec(bot, "left_click", { target: { type: "ref", ref: "ref_999" } });
    expect(gone.meta?.browser?.why).toBe("gone");
    // Without a ref, where the focus is.
    await pages.exec(bot, "type", { text: "!" });
    expect(await value("note")).toBe("Hello there!");
  }, 30_000);

  test("what an action is on is what the page's last whole read named; given the one allowed, it acts only on that", async () => {
    await pages.exec(bot, "navigate", { url: `http://127.0.0.1:${site.port}/` });
    const read = text(await pages.exec(bot, "read_page", {}));
    const name = refOf(read, /textbox "Name" \[(ref_\w+)\]/);
    const note = refOf(read, /textbox "Note" \[(ref_\w+)\]/);
    // A look for a card: the element, as the page's last whole read named it.
    const seen = await pages.exec(bot, "describe", { target: { type: "ref", ref: name } });
    expect([seen.isError, seen.meta?.browser?.target]).toEqual([false, { role: "textbox", name: "Name" }]);
    // Done on the one allowed; refused on another, and nothing typed.
    const typed = await pages.exec(bot, "type", {
      target: { type: "ref", ref: name },
      text: "Bea",
      expect: { role: "textbox", name: "Name" },
    });
    expect([typed.isError, typed.meta?.browser?.target]).toEqual([false, { role: "textbox", name: "Name" }]);
    const other = await pages.exec(bot, "type", {
      target: { type: "ref", ref: note },
      text: "x",
      expect: { role: "textbox", name: "Name" },
    });
    expect(other.isError).toBe(true);
    expect(other.meta?.browser?.why).toBe("changed");
    expect(text(other)).toContain(`${note} is textbox "Note" now, not the textbox "Name" your user allowed`);
    expect(await value("note")).toBe("Hello");
    // Reading one part keeps every ref of the page found (any snapshot of Playwright's replaces its refs).
    expect(text(await pages.exec(bot, "read_page", { ref: name }))).toBe(`- textbox "Name" [active] [${name}]: Bea`);
    expect((await pages.exec(bot, "left_click", { target: { type: "ref", ref: note } })).isError).toBe(false);
    // Another tab has refs of its own: what the first one's ref_N was says nothing there.
    await pages.exec(bot, "new_tab", {});
    await pages.exec(bot, "navigate", { url: `http://127.0.0.1:${site.port}/?other` });
    expect((await pages.exec(bot, "describe", { target: { type: "ref", ref: name } })).meta?.browser?.target).toBeUndefined();
  }, 30_000);

  test("waiting for a text: true once it shows, false when it does not, and neither is a failure", async () => {
    const read = text(await pages.exec(bot, "read_page", {}));
    await pages.exec(bot, "left_click", { target: { type: "ref", ref: refOf(read, /button "Place order" \[(ref_\w+)\]/) } });
    const seen = await pages.exec(bot, "wait_for", { text: "Order placed", duration: 3 });
    expect([seen.isError, seen.meta?.browser?.seen]).toEqual([false, true]);
    const t0 = Date.now();
    const not = await pages.exec(bot, "wait_for", { text: "Never there", duration: 0.5 });
    expect([not.isError, not.meta?.browser?.seen, text(not)]).toEqual([false, false, '"Never there" did not show within 0.5 s.']);
    expect(Date.now() - t0).toBeLessThan(3000);
  }, 30_000);
});
