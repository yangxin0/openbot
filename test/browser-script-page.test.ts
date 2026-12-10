// A browser script in the chat (the canvas's "A bot using its browser" board), on the developer's relayed link:
// its step says what it is for and where, its actions come by name as they happen, the first one that needs
// the owner waits on a card with the script, and once done it opens to its actions, its script and the page after.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import type { ApprovalDTO, BotDTO, ServerEvent } from "../src/shared/api.ts";
import type { ToolCallMessage } from "../src/shared/protocol.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";
import { FAST, RELAYED, type SlowLink, slowLink } from "./slow-link.ts";

const chrome = detectBrowser(null, realEnv());
const PAGE = [
  '- textbox "Name" [ref_4]',
  '- combobox "Delivery" [ref_9]',
  '- button "Place order" [ref_12]',
  '- button "Pay" [ref_13]',
].join("\n");
const AFTER = '- heading "Thank you" [ref_20]\n- link "Track your order" [ref_21]';

let f: FakeComputer;
let link: SlowLink;
let browser: Browser;
let page: Page;
/** Calls the test answers itself, by the member asked for. */
const waiting: ToolCallMessage[] = [];

beforeAll(async () => {
  if (!chrome) return;
  f = await fakeComputer({ routes: await webRoutes() });
  link = await slowLink(f.app.url);
  browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const [name, value] = f.cookie().split("=");
  await ctx.addCookies([{ name, value, url: link.url }]);
  page = await ctx.newPage();
  // Reads are answered at once; actions wait for the test.
  f.onCall = (call) => {
    const member = String(call.input?.member ?? "");
    // After the first click, the page is the next one.
    const clicked = f.got.some((m) => m.t === "tool.call" && m.input?.member === "left_click");
    if (member === "read_page") return { text: clicked ? AFTER : PAGE, meta: { url: "https://shop.example/order" } };
    // A card names the element as the page's last read named it: the computer says so.
    if (member === "describe") {
      const ref = (call.input?.input as { target?: { ref?: string } })?.target?.ref ?? "";
      const line = new RegExp(`- (\\w+) "([^"]+)" \\[${ref}\\]`).exec(PAGE);
      const meta = { url: "https://shop.example/order", browser: line ? { target: { role: line[1], name: line[2] } } : {} };
      return { text: "", meta: meta as { url: string } };
    }
    waiting.push(call);
    return undefined;
  };
});

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  link?.stop();
  await f?.stop();
});

const answer = (member: string, more: object = {}) => {
  const i = waiting.findIndex((c) => c.input?.member === member);
  const call = waiting.splice(i, 1)[0];
  if (!call) throw new Error(`no ${member} waits`);
  f.send({
    t: "tool.result",
    id: call.id,
    isError: false,
    content: [{ type: "text", text: member }],
    meta: { url: "https://shop.example/order" },
    ...more,
  });
};
const card = () => waitFor(async () => ((await f.api("GET", "/api/approvals")).body as ApprovalDTO[])[0], 10_000);
const rows = () => page.locator(".step-list.script-steps .step-title").allTextContents();

describe.skipIf(!chrome)("a browser script in the chat, on the developer's link", () => {
  let bot: BotDTO;

  test("its actions come by name as they happen; the first that needs the owner waits with the script", async () => {
    bot = await f.bot("Writer");
    link.set(FAST);
    await page.goto(`${link.url}/#/bots/${bot.id}`);
    await page.locator(".composer").waitFor();
    // The bot reads the page first: what it read names the elements of its next script.
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: "/browse await snapshot()" });
    await waitFor(async () => (await f.api("GET", `/api/bots/${bot.id}`)).body.state === "idle", 10_000);

    link.set(RELAYED);
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: '/browse await type(4, "Ada"); await select(9, "Express"); await click(12)' });
    const asked = await card();
    expect(asked).toMatchObject({ group: "browser", site: "shop.example", input: { step: { do: "type", target: { name: "Name" } } } });
    const shown = page.locator(".approval-card");
    await shown.waitFor({ timeout: 10_000 });
    expect(await shown.locator("strong").textContent()).toBe("Use the browser on shop.example");
    expect(await shown.locator(".approval-code code").textContent()).toBe("Type “Ada” in “Name”");
    expect(await shown.locator(".script-part summary").textContent()).toBe(" Its script, 1 line: Used the browser");
    // From the yes on, each change of a step is all that goes to the app: measured on the relayed link.
    link.reset();
    const events: ServerEvent[] = [];
    const start = f.events.length;
    const t0 = Date.now();
    await f.api("PATCH", `/api/approvals/${asked.id}`, { decision: "site" });
    await waitFor(() => waiting.some((c) => c.input?.member === "type"), 10_000);
    await page.locator(".step.running .step-title", { hasText: "Typing “Ada” in “Name”" }).waitFor({ timeout: 10_000 });
    expect(await page.locator(".live .step.running > details > summary .step-title").first().textContent()).toBe(
      "Using the browser on shop.example",
    );
    answer("type");
    await page.locator(".step.running .step-title", { hasText: "Choosing “Express” in “Delivery”" }).waitFor({ timeout: 10_000 });
    expect(await rows()).toEqual(["Typed “Ada” in “Name”", "Choosing “Express” in “Delivery”"]);
    answer("form_input");
    await page.locator(".step.running .step-title", { hasText: "Pressing “Place order”" }).waitFor({ timeout: 10_000 });
    const seconds = (Date.now() - t0) / 1000;
    const bytes = link.bytes.down;
    events.push(...f.events.slice(start).filter((e) => e.type === "tool.progress"));
    answer("left_click");

    // Two changes for each action (it begins, it ends), each small (the first began before the card); a few KB in all.
    expect(events).toHaveLength(4);
    const sizes = events.map((e) => JSON.stringify(e).length);
    expect(Math.max(...sizes)).toBeLessThan(500);
    expect(bytes).toBeLessThan(6000);
    console.log(
      `three actions shown as they happened on the relayed link: ${bytes} bytes down in ${seconds.toFixed(1)} s, step changes ${sizes.join(", ")} bytes`,
    );
  }, 60_000);

  test("once done it says what it was for, where, and how many actions; open, its actions, script and the page after", async () => {
    link.set(FAST);
    await waitFor(async () => (await f.api("GET", `/api/bots/${bot.id}`)).body.state === "idle", 10_000);
    const fold = page.locator(".steps-toggle").last();
    await fold.waitFor();
    await fold.click();
    const step = page.locator(".step-list > .step", { hasText: "Used the browser on shop.example · 3 actions" });
    await step.locator("summary").first().click();
    expect(await step.locator(".script-steps .step-title").allTextContents()).toEqual([
      "Typed “Ada” in “Name”",
      "Chose “Express” in “Delivery”",
      "Pressed “Place order”",
    ]);
    expect(await step.locator(".script-part pre").textContent()).toBe('await type(4, "Ada"); await select(9, "Express"); await click(12)');
    expect(await step.locator(".script-label").textContent()).toBe("The page after");
    expect(await step.locator(".script-label + pre").textContent()).toBe(AFTER);
  }, 30_000);

  test("one that could not happen says why; a page that asks stops the script; a script of one action is that action", async () => {
    // The app draws a run's steps folded once it has heard the run end: open the newest fold when it is there.
    const folds = page.locator(".steps-toggle");
    const openNew = async (before: number) => {
      await waitFor(async () => (await folds.count()) > before, 10_000);
      await folds.last().click();
    };
    // Covered: the step names what was asked and why it could not happen.
    let before = await folds.count();
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: "/browse await click(13)" });
    await waitFor(() => waiting.some((c) => c.input?.member === "left_click"), 10_000);
    const covered = waiting.splice(0, 1)[0]!;
    f.send({
      t: "tool.result",
      id: covered.id,
      isError: true,
      content: [{ type: "text", text: 'Error: ref_13 is covered by an element of the page: <div id="cookies">…</div>.' }],
      meta: { url: "https://shop.example/order", browser: { why: "covered" } },
    });
    await openNew(before);
    const failed = page.locator(".step.failed", { hasText: "Press “Pay” on shop.example: something on the page covers it" });
    await failed.waitFor();
    expect(await failed.locator(".step-status").first().textContent()).toBe("Failed");

    // A page that asks: the click happened, the question is the last row.
    before = await folds.count();
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: "/browse await click(12); await click(13)" });
    await waitFor(() => waiting.some((c) => c.input?.member === "left_click"), 10_000);
    answer("left_click", {
      meta: { url: "https://shop.example/order", browser: { asks: 'A confirm dialog is open: "Delete this order?".' } },
    });
    await openNew(before);
    expect(waiting).toHaveLength(0);
    const asks = page.locator(".step-list > .step", { hasText: "Used the browser on shop.example · 1 action" });
    await asks.locator("summary").first().click();
    expect(await asks.locator(".script-steps .step-title").allTextContents()).toEqual([
      "Pressed “Place order”",
      "The page asks: “Delete this order?”",
    ]);
  }, 30_000);
});
