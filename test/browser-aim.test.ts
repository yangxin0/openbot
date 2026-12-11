// Where a click on a ref lands (PLAN 158b). On a sign-in page the snapshot gave "Log in" to a 413 × 109
// wrapper; the element that listens for clicks is a bar inside it, low down, and the wrapper's middle is
// above that bar. Three clicks on the ref did nothing and said nothing; a click on the words, where a
// person clicks, signed in at once.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserManager } from "../src/computer/browser.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";

const cap = detectBrowser(null, realEnv());
let server: ReturnType<typeof Bun.serve>;
let browser: BrowserManager;
let dir: string;
let base = "";

const PAGES: Record<string, string> = {
  // The shape of that sign-in form: the words in a bar at the bottom of a much larger holder.
  "/sign-in": `<!doctype html><title>Sign in</title><body style="margin:0;font:14px sans-serif">
    <div style="position:absolute;left:400px;top:200px;width:480px;padding:20px;background:#fff">
      <div>Your account</div>
      <input placeholder="Account">
      <div class="confirm" style="width:413px;height:109px;padding-top:70px;box-sizing:border-box">
        <div class="confirm-button" style="height:30px;line-height:30px;text-align:center;background:#5b7cf6;color:#fff;cursor:pointer"
          onclick="document.title = 'signed in'" onmouseover="this.dataset.over = 'yes'">Continue</div>
      </div>
    </div></body>`,
  // Clickable parts that are not buttons, which clicks reach today and must still reach (the second reader of
  // 158b: clicking the part with the words moved Playwright's "covered" check onto that part).
  "/icon": `<!doctype html><title>Icon</title><body style="margin:0"><h1>Page</h1>
    <div onclick="document.title = 'icon'" style="position:relative;width:48px;height:48px;border-radius:50%;background:#ccd;cursor:pointer">
      <span style="position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Open settings</span></div></body>`,
  "/through": `<!doctype html><title>Through</title><body style="margin:0"><h1>Page</h1>
    <div onclick="document.title = 'through'" style="position:relative;width:400px;height:120px;background:#eee;cursor:pointer">
      <span style="position:absolute;left:8px;bottom:8px;pointer-events:none">Archive it</span></div></body>`,
  "/cover": `<!doctype html><title>Cover</title><style>.t{position:relative;width:300px;height:100px;background:#eee}
    .t::after{content:"";position:absolute;inset:0}</style><body style="margin:0"><h1>Page</h1>
    <div class="t" onclick="document.title = 'cover'"><span style="position:absolute;left:6px;top:6px">Pick me</span></div></body>`,
  // Words put far off the page for screen readers, the old way: the click stays in the button.
  "/offscreen": `<!doctype html><title>Offscreen</title><body style="margin:0"><h1>Page</h1>
    <div onclick="document.title = 'offscreen'" style="position:relative;width:120px;height:120px;border-radius:50%;background:#ccd;cursor:pointer">
      <span style="position:absolute;left:-9999px">Open menu</span></div></body>`,
  // A holder with a thick border above: the point counts from inside it.
  "/border": `<!doctype html><title>Border</title><body style="margin:0;font:14px sans-serif"><h1>Page</h1>
    <div style="width:413px;height:109px;padding-top:46px;border-top:24px solid #ddd;box-sizing:border-box">
      <div style="height:30px;line-height:30px;background:#5b7cf6;color:#fff;cursor:pointer" onclick="document.title = 'bordered'">Send</div></div></body>`,
  // Words drawn in capitals: the page's own text is "Log in".
  "/capitals": `<!doctype html><title>Capitals</title><body style="margin:0;font:14px sans-serif"><h1>Page</h1>
    <div style="width:413px;height:109px;padding-top:70px;box-sizing:border-box">
      <div style="height:30px;line-height:30px;text-transform:uppercase;background:#5b7cf6;color:#fff"
        onclick="document.title = 'in'">Log in</div></div></body>`,
  // An editor that wraps its text in a span: typing goes on at the end, as it did.
  "/editor": `<!doctype html><title>Editor</title><body style="margin:0">
    <div contenteditable="true" role="textbox" aria-label="Note" style="width:600px;height:200px"><p><span>Hello world</span></p></div></body>`,
  // A card that is itself the link, its words small in one corner: the click goes to the words, still in the card.
  "/card": `<!doctype html><title>Card</title><body style="margin:0">
    <a href="#opened" style="display:block;width:600px;height:300px;background:#eee;position:relative">
      <span style="position:absolute;left:10px;bottom:10px">Open the report</span></a></body>`,
};

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) =>
      new Response(PAGES[new URL(req.url).pathname] ?? "not found", { headers: { "content-type": "text/html; charset=utf-8" } }),
  });
  base = `http://127.0.0.1:${server.port}`;
  dir = mkdtempSync(join(tmpdir(), "openbot-aim-"));
  browser = new BrowserManager(cap, dir);
});

afterAll(async () => {
  await browser.closeAll();
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
}, 15_000);

const read = async () => (await browser.exec("bot", "read_page", {})).content.map((c) => ("text" in c ? c.text : "")).join("\n");
const page = () => browser.pageOf("bot")!;

describe.skipIf(!cap)("a click on a ref aims where a person would", () => {
  test("a holder much larger than its words: the click goes to the words, where the button is", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/sign-in` });
    // As on that page: the ref is the holder's, its words its own.
    const ref = /generic \[(ref_\w+)\]: Continue/.exec(await read())?.[1];
    expect(ref).toBeTruthy();
    const r = await browser.exec("bot", "left_click", { target: { type: "ref", ref } });
    expect(r.isError ?? false).toBe(false);
    expect(await page().title()).toBe("signed in");
  }, 60_000);

  test("hovering it goes to the words too", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/sign-in` });
    const ref = /generic \[(ref_\w+)\]: Continue/.exec(await read())?.[1];
    await browser.exec("bot", "hover", { target: { type: "ref", ref } });
    expect(await page().evaluate(() => (document.querySelector(".confirm-button") as HTMLElement).dataset.over)).toBe("yes");
  }, 60_000);

  test("a round icon button whose words only screen readers get, in its corner: the click goes to its middle", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/icon` });
    const ref = /generic[^\n]*\[(ref_\w+)\][^\n]*Open settings/.exec(await read())?.[1];
    expect(ref).toBeTruthy();
    const r = await browser.exec("bot", "left_click", { target: { type: "ref", ref } });
    expect(r.isError ?? false).toBe(false);
    expect(await page().title()).toBe("icon");
  }, 60_000);

  test("words that let clicks through, and a layer over the words: the click still reaches the part", async () => {
    for (const [path, words, title] of [
      ["/through", "Archive it", "through"],
      ["/cover", "Pick me", "cover"],
    ] as const) {
      await browser.exec("bot", "navigate", { url: `${base}${path}` });
      const ref = new RegExp(`generic[^\\n]*\\[(ref_\\w+)\\]: ${words}`).exec(await read())?.[1];
      expect(ref).toBeTruthy();
      const r = await browser.exec("bot", "left_click", { target: { type: "ref", ref } });
      expect(r.isError ?? false).toBe(false);
      expect(await page().title()).toBe(title);
    }
  }, 60_000);

  test("words outside the element, or a border above them: the click lands inside, on the words", async () => {
    for (const [path, words, title] of [
      ["/offscreen", "Open menu", "offscreen"],
      ["/border", "Send", "bordered"],
    ] as const) {
      await browser.exec("bot", "navigate", { url: `${base}${path}` });
      const ref = new RegExp(`generic[^\\n]*\\[(ref_\\w+)\\]: ${words}`).exec(await read())?.[1];
      expect(ref).toBeTruthy();
      const r = await browser.exec("bot", "left_click", { target: { type: "ref", ref } });
      expect(r.isError ?? false).toBe(false);
      expect(await page().title()).toBe(title);
    }
  }, 60_000);

  test("words drawn in capitals are found as the page has them", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/capitals` });
    const ref = /generic[^\n]*\[(ref_\w+)\]: (?:Log in|LOG IN)/.exec(await read())?.[1];
    expect(ref).toBeTruthy();
    await browser.exec("bot", "left_click", { target: { type: "ref", ref } });
    expect(await page().title()).toBe("in");
  }, 60_000);

  test("typing into a field does not aim at its words: what is added goes at the end", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/editor` });
    const ref = /textbox "Note" \[(ref_\w+)\]/.exec(await read())?.[1];
    expect(ref).toBeTruthy();
    await browser.exec("bot", "type", { target: { type: "ref", ref }, text: "!!", append: true });
    const said = () => page().evaluate(() => (document.querySelector("[contenteditable]") as HTMLElement).textContent?.trim());
    expect(await said()).toBe("Hello world!!");
    // Clicked first, then typed into what has the caret: a click on a field does not aim at its words either.
    await browser.exec("bot", "left_click", { target: { type: "ref", ref } });
    await browser.exec("bot", "type", { text: "??" });
    expect(await said()).toBe("Hello world!!??");
  }, 60_000);

  test("a link that is a whole card: the click on its words still opens it", async () => {
    await browser.exec("bot", "navigate", { url: `${base}/card` });
    const ref = /link "Open the report" \[(ref_\w+)\]/.exec(await read())?.[1];
    expect(ref).toBeTruthy();
    await browser.exec("bot", "left_click", { target: { type: "ref", ref } });
    expect(new URL(page().url()).hash).toBe("#opened");
  }, 60_000);
});
