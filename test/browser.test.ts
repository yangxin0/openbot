import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserManager, checkUrl, playwrightKey, renderSnapshot } from "../src/computer/browser.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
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

const text = (r: { content: any[] }) =>
  r.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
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
    const img = shot.content.find((c) => c.type === "image") as { data: string };
    expect(Buffer.from(img.data, "base64").subarray(1, 4).toString()).toBe("PNG");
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

describe("browser helpers", () => {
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

  test("snapshots get ref_ tags and lose pointer noise", () => {
    const raw = '- main [ref=e2]:\n  - link "Help" [ref=e7] [cursor=pointer]:\n    - /url: "#x"\n  - heading "Hi" [level=1] [ref=e3]';
    expect(renderSnapshot(raw, false)).toBe(
      '- main [ref_2]:\n  - link "Help" [ref_7]:\n    - /url: "#x"\n  - heading "Hi" [level=1] [ref_3]',
    );
    expect(renderSnapshot(raw, true)).toBe('link "Help" [ref_7]:');
  });
});
