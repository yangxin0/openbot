// The computer card and the view of its three parts in a real browser, with the test playing the
// computer: tabs, looking at one and using it, an agent's task, its question and stopping it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";

const chrome = detectBrowser(null, realEnv());
let f: FakeComputer;
let browser: Browser;
let page: Page;
let bot: BotDTO;
let picture = "";
const tabs = [
  { id: "tab-1", title: "Release notes", url: "https://docs.example/notes", active: true },
  { id: "tab-2", title: "Flights", url: "https://flights.example/search" },
  { id: "tab-3", title: "Inbox", url: "https://mail.example/", needs: "dialog" },
];
const tell = (list: object[] | null) => f.send({ t: "browser.tabs", botId: bot.id, tabs: list });
/** The computer answers every view that has none with a picture. */
const pictured = new Set<string>();
const pictures = () => {
  for (const m of f.got)
    if (m.t === "view.start" && !pictured.has(m.id)) {
      pictured.add(m.id);
      f.send({ t: "view.frame", id: m.id, seq: 1, mime: "image/jpeg", data: picture, width: 1280, height: 800 });
    }
};
const live = () =>
  waitFor(async () => {
    pictures();
    return (await page.locator(".live-screen img:not(.stale)").count()) === 1;
  });
const hint = () => page.locator(".live-hint").textContent();
const starts = () => f.got.filter((m) => m.t === "view.start");
const card = (text: string) => page.locator(".parts-card button", { hasText: text });

beforeAll(async () => {
  if (!chrome) return;
  f = await fakeComputer({ routes: await webRoutes() });
  f.send({ t: "capabilities", capabilities: { ...f.caps, tabs: true } });
  bot = await f.bot("Pal");
  browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
  const blank = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  picture = (await blank.screenshot({ type: "jpeg", quality: 50 })).toString("base64");
  await blank.close();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, value] = f.cookie().split("=");
  await ctx.addCookies([{ name, value, url: f.app.url }]);
  page = await ctx.newPage();
  await page.goto(`${f.app.url}/#/bots/${bot.id}`);
  await page.locator(".nameplate").click();
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  await f.stop();
}, 15_000);

describe.skipIf(!chrome)("the card", () => {
  test("a browser that is not open can be opened from it", async () => {
    await page.locator(".parts-card .row-hint", { hasText: "Not open now" }).waitFor();
    f.onCall = (call) => {
      tell([tabs[0]]);
      return { text: call.tool };
    };
    await card("Open").click();
    await page.locator(".live-dialog").waitFor();
    await live();
    expect(await page.locator(".live-status").textContent()).toBe("Pal's browser on mac-mini");
    await page.locator(".live-top button[title=Close]").click();
  }, 30_000);

  test("every tab, the bot's own and the one that asks; the lists stay as you left them", async () => {
    tell(tabs);
    await page.locator(".parts-card .row-hint", { hasText: "3 tabs open" }).waitFor();
    expect(await page.locator(".part-list").first().locator("li").allTextContents()).toEqual([
      "DRelease notesHere",
      "FFlights",
      "MInboxAsks you",
    ]);
    await page.locator(".part-fold .card-row", { hasText: "Browser" }).click();
    expect(await card("Flights").count()).toBe(0);
    await page.reload();
    await page.locator(".parts-card .row-hint", { hasText: "3 tabs open" }).waitFor();
    expect(await card("Flights").count()).toBe(0);
    await page.locator(".part-fold .card-row", { hasText: "Browser" }).click();
    await card("Flights").waitFor();
  }, 30_000);

  test("Change moves the bot", async () => {
    await card("Change").click();
    await page.locator("[role=menuitemradio]", { hasText: "No computer" }).click();
    await page.locator(".parts-card", { hasText: "It can chat but not run commands" }).waitFor();
    await card("Choose").click();
    await page.locator("[role=menuitemradio]", { hasText: "mac-mini" }).click();
    await page.locator(".parts-card .row-hint", { hasText: "3 tabs open" }).waitFor();
  }, 30_000);
});

describe.skipIf(!chrome)("the view", () => {
  test("looking at a tab, and back to the bot's", async () => {
    await card("Flights").click();
    await live();
    expect(starts().at(-1)).toMatchObject({ tab: "tab-2" });
    expect(await hint()).toBe("You are looking at another tab. Pal stays on its own.");
    expect(await page.locator(".live-address").textContent()).toContain("flights.example/search");
    await page.locator(".live-follow").click();
    await waitFor(async () => (await hint()) === "You are following Pal.");
    await live();
    await page.locator(".live-tab", { hasText: "Inbox" }).click();
    await waitFor(() => starts().at(-1).tab === "tab-3");
    await live();
  }, 30_000);

  test("in control: an address, a new tab, closing one; keys still reach the page", async () => {
    expect(await page.locator(".live-field, .live-plus, .live-tab-close").count()).toBe(0);
    await page.getByRole("button", { name: "Take control" }).click();
    const field = page.getByLabel("Address");
    await field.fill("not an address");
    await field.press("Enter");
    await page.getByText("That is not a web address.").waitFor();
    await field.fill("example.com/x");
    await field.press("Enter");
    const sent = (t: string) => f.got.filter((m) => m.t === t);
    await waitFor(() => sent("view.tab").length === 1);
    expect(sent("view.tab")[0]).toMatchObject({ action: "go", url: "https://example.com/x" });
    // The keyboard is the page's again.
    await page.keyboard.type("hi");
    await waitFor(() => sent("view.input").filter((m) => m.input.kind === "type").length === 2);

    await page.getByRole("button", { name: "New tab" }).click();
    await page.getByRole("button", { name: "Close Flights" }).click();
    await waitFor(() => sent("view.tab").length === 3);
    expect(sent("view.tab").slice(1)).toMatchObject([{ action: "new" }, { action: "close", tab: "tab-2" }]);
    // The computer did both: the new tab is the one looked at.
    tell([tabs[0], tabs[2], { id: "tab-4", title: "", url: "about:blank" }]);
    await page.locator(".live-tabs li.on", { hasText: "New tab" }).waitFor();
    await live();
    expect(await hint()).toBe("You are in control. Pal waits until you give it back.");
    await page.getByRole("button", { name: "Give back to Pal" }).click();
    await waitFor(() => !f.app.views.controlled(bot.id, "browser"));
    // Its tab closes: the view follows the bot again.
    tell(tabs);
    await waitFor(() => starts().at(-1).tab === undefined);
    await live();
    expect(await hint()).toBe("You are following Pal.");
  }, 30_000);

  test("an agent's task, its question answered there, and stopping it", async () => {
    f.onCall = () => undefined;
    f.got.length = 0;
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: "/code codex Fix the login test" });
    const call = await waitFor(() => f.got.find((m) => m.t === "tool.call"));
    await page.locator(".live-switch button", { hasText: "Agents1" }).click();
    expect(await page.locator(".live-status").textContent()).toBe("Agents on mac-mini");
    f.send({
      t: "agent.steps",
      id: call.id,
      reply: "",
      steps: [
        { id: "1", title: "Edit", kind: "edit", status: "done", files: [{ path: "src/login.ts", added: 12, removed: 3 }] },
        { id: "2", title: "git push", kind: "execute", status: "running" },
      ],
    });
    await page.locator(".agents-steps li", { hasText: "Edited src/login.ts" }).waitFor();
    expect(await page.locator(".agents-steps li").allTextContents()).toEqual(["Edited src/login.ts+12-3", "Run git push"]);
    expect(await page.locator(".agents-from").first().textContent()).toContain(`Pal asked Codex, in ${bot.workspace}`);
    f.send({
      t: "approval.request",
      id: "apr1",
      callId: call.id,
      group: "shell",
      title: "`git push`",
      detail: '{"command":"git push origin"}',
    });
    await page.locator(".agents-ask", { hasText: "Codex wants to run git push" }).waitFor();
    // What exactly is asked can be read before it is allowed.
    expect(await page.locator(".agents-ask pre").textContent()).toContain("git push origin");
    expect(await hint()).toBe("Codex waits for your answer.");
    await page.locator(".agents-ask button", { hasText: "Deny" }).click();
    await waitFor(() => f.got.some((m) => m.t === "approval.response" && m.allow === false));
    await page.locator(".agents-ask").waitFor({ state: "detached" });
    expect(await hint()).toBe("Codex is working.");

    await page.getByRole("button", { name: "Stop Codex" }).click();
    await page.getByText("Stopped by you.").waitFor();
    expect(f.got.some((m) => m.t === "tool.cancel" && m.id === call.id)).toBe(true);
    expect(await page.getByRole("button", { name: "Stop Codex" }).count()).toBe(0);
    await page.locator(".live-top button[title=Close]").click();
  }, 30_000);

  test("a part that is turned off says so", async () => {
    await f.api("PATCH", `/api/computers/${f.computerId}`, { parts: { browser: false, agents: false } });
    await waitFor(async () => (await page.locator(".parts-card .row-hint", { hasText: "Turned off in Settings" }).count()) === 2);
    await page.locator(".parts-card .pill", { hasText: "Watch" }).click();
    await live();
    expect(await hint()).toBe("Every bot on this computer shares this desktop.");
    await page.locator(".live-switch button", { hasText: "Browser" }).click();
    await page.getByText("The browser of this computer is turned off.").waitFor();
    await page.locator(".live-switch button", { hasText: "Agents" }).click();
    await page.getByText("Agents are turned off on mac-mini.").waitFor();
  }, 30_000);
});
