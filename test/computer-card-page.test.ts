// The computer card and the view of its three parts in a real browser, with the test playing the
// computer: tabs, looking at one and using it, an agent's task, its question and stopping it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import type { BotDTO } from "../src/shared/api.ts";
import { type FakeComputer, fakeComputer, waitFor } from "./fixtures/fake-computer.ts";
import { browserInputs, playBrowser, type VideoPeer, videoPeer } from "./fixtures/video-peer.ts";

const chrome = detectBrowser(null, realEnv());
let f: FakeComputer;
let browser: Browser;
let page: Page;
let bot: BotDTO;
/** The computer's end of the video: where the bot's own browser would be. */
let peer: VideoPeer;
let computer: ReturnType<typeof playBrowser>;
const tabs = [
  { id: "tab-1", title: "Release notes", url: "https://docs.example/notes", active: true },
  { id: "tab-2", title: "Flights", url: "https://flights.example/search" },
  { id: "tab-3", title: "Inbox", url: "https://mail.example/", needs: "dialog" },
];
const tell = (list: object[] | null) => f.send({ t: "browser.tabs", botId: bot.id, tabs: list });
/** The view shows its video, live. */
const live = () => waitFor(async () => (await page.locator(".live-screen video:not(.stale)").count()) === 1, 15_000);
const hint = () => page.locator(".live-hint").textContent();
const starts = () => f.got.filter((m) => m.t === "view.start");
const card = (text: string) => page.locator(".parts-card button", { hasText: text });

beforeAll(async () => {
  if (!chrome) return;
  f = await fakeComputer({ routes: await webRoutes() });
  f.send({ t: "capabilities", capabilities: { ...f.caps, tabs: true } });
  bot = await f.bot("Pal");
  // Loopback addresses are left out of WebRTC unless asked for, and a test machine may have no other.
  browser = await chromium.launch({
    executablePath: chrome.executable,
    headless: true,
    args: ["--allow-loopback-in-peer-connection", "--autoplay-policy=no-user-gesture-required"],
  });
  peer = await videoPeer(browser);
  computer = playBrowser(peer, f.send);
  f.heard = computer;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, value] = f.cookie().split("=");
  await ctx.addCookies([{ name, value, url: f.app.url }]);
  // A test can hold back the server's word that a view started (`holdStarted`, in ms), as a slow way to the server would.
  await ctx.addInitScript(() => {
    const w = window as any;
    const own = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage") as PropertyDescriptor;
    Object.defineProperty(WebSocket.prototype, "onmessage", {
      get() {
        return own.get?.call(this);
      },
      set(handler: ((ev: MessageEvent) => void) | null) {
        const held = (ev: MessageEvent) => {
          if (!w.holdStarted || !this.url.includes("/view") || !String(ev.data).includes('"type":"started"'))
            return handler?.call(this, ev);
          setTimeout(() => {
            handler?.call(this, ev);
            w.startedLate = (w.startedLate ?? 0) + 1;
          }, w.holdStarted);
        };
        own.set?.call(this, handler && held);
      },
    });
  });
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
    // Which screen this is, the switch says (the title line went: the canvas's "The live view, after Grok Bot's").
    expect(await page.locator(".live-switch button[aria-pressed=true]").textContent()).toBe("Browser1");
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
    expect(await hint()).toBe("another tab; Pal stays on its own");
    expect(await page.locator(".live-address").textContent()).toContain("flights.example/search");
    // One row (the canvas's "The live view, after Grok Bot's" board): the tabs, 32 high, the address at its
    // end, 300 wide, the way back after it; the picture's panel under the row.
    const row = await page.evaluate(() => {
      const box = (sel: string) => (document.querySelector(sel) as Element).getBoundingClientRect();
      const [tab, address, back, panel] = [".live-tabs li.on .live-tab", ".live-address", ".live-follow", ".live-screen"].map(
        box,
      ) as DOMRect[];
      return {
        oneRow: tab.top === address.top && address.top === back.top,
        order: tab.right < address.left && address.right < back.left,
        tab: tab.height,
        address: [address.width, address.height],
        under: panel.top - tab.bottom,
        chosen: getComputedStyle(document.querySelector(".live-tabs li.on") as Element).backgroundColor,
      };
    });
    expect(row).toEqual({ oneRow: true, order: true, tab: 32, address: [300, 32], under: 8, chosen: "rgb(31, 31, 31)" });
    // Back to the bot's tab: the pill's few words go, and nothing of it moves the picture (they are inside the pill).
    const frame = async () => JSON.stringify(await page.locator(".live-frame").boundingBox());
    const before = await frame();
    await page.locator(".live-follow").click();
    await waitFor(() => starts().at(-1).tab === undefined || starts().filter((m) => m.tab === undefined).length > 1);
    await waitFor(async () => (await page.locator(".live-hint").count()) === 0);
    expect(await frame()).toBe(before);
    await live();
    await page.locator(".live-tab", { hasText: "Inbox" }).click();
    await waitFor(() => starts().at(-1).tab === "tab-3");
    await live();

    // Two words say that the picture is another tab's now: the server's to this device, and the
    // computer's on the video's own connection. They travel two ways, and the computer's may be
    // first (a server far away, a computer next door): the picture is live all the same.
    await page.evaluate(() => {
      (window as any).holdStarted = 700;
    });
    await page.locator(".live-tab", { hasText: "Flights" }).click();
    await waitFor(() => starts().at(-1).tab === "tab-2");
    await waitFor(() => page.evaluate(() => (window as any).startedLate === 1));
    await page.evaluate(() => {
      (window as any).holdStarted = 0;
    });
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 3000 });
    await Bun.sleep(400);
    expect(await page.locator(".live-screen video.stale").count()).toBe(0);
    await page.locator(".live-tab", { hasText: "Inbox" }).click();
    await waitFor(() => starts().at(-1).tab === "tab-3");
    await live();

    // Until the video shows the tab you chose, the picture of the tab before is not passed off as
    // its picture: it stays, dimmed, and when the new one takes its time, words say so.
    computer.play.quiet = true;
    await page.locator(".live-tab", { hasText: "Flights" }).click();
    await waitFor(() => starts().at(-1).tab === "tab-2");
    await page.locator(".live-screen video.stale").waitFor({ timeout: 3000 });
    await page.getByText("Waiting for the first picture…").waitFor({ timeout: 3000 });
    await computer.play.tell();
    await page.locator(".live-screen video:not(.stale)").waitFor({ timeout: 3000 });
    expect(await page.locator(".live-note").count()).toBe(0);
    computer.play.quiet = false;
    await page.locator(".live-tab", { hasText: "Inbox" }).click();
    await waitFor(() => starts().at(-1).tab === "tab-3");
    await live();
  }, 60_000);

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
    await waitFor(async () => (await browserInputs(peer)).filter((i) => i.kind === "type").length === 2);

    await page.getByRole("button", { name: "New tab" }).click();
    await page.getByRole("button", { name: "Close Flights" }).click();
    await waitFor(() => sent("view.tab").length === 3);
    expect(sent("view.tab").slice(1)).toMatchObject([{ action: "new" }, { action: "close", tab: "tab-2" }]);
    // The computer did both: the new tab is the one looked at.
    tell([tabs[0], tabs[2], { id: "tab-4", title: "", url: "about:blank" }]);
    await page.locator(".live-tabs li.on", { hasText: "New tab" }).waitFor();
    await live();
    // The pill says it, with nothing more to add here.
    expect(await page.locator(".live-state").textContent()).toBe("You're in control");
    await page.getByRole("button", { name: "Stop" }).click();
    await waitFor(() => !f.app.views.controlled(bot.id, "browser"));
    // Its tab closes: the view follows the bot again.
    tell(tabs);
    await waitFor(() => starts().at(-1).tab === undefined);
    await live();
    expect(await page.locator(".live-hint").count()).toBe(0);
  }, 30_000);

  test("an agent's task, its question answered there, and stopping it", async () => {
    f.onCall = () => undefined;
    f.got.length = 0;
    await f.api("POST", `/api/bots/${bot.id}/inbox`, { text: "/code codex Fix the login test" });
    const call = await waitFor(() => f.got.find((m) => m.t === "tool.call"));
    await page.locator(".live-switch button", { hasText: "Agents1" }).click();
    expect(await page.locator(".live-switch button[aria-pressed=true]").textContent()).toContain("Agents");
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
    // The desktop's view is open; its video comes from the computer itself, which this test does not play.
    await page.locator(".live-switch button[aria-pressed=true]", { hasText: "Desktop" }).waitFor();
    await page.locator(".live-switch button", { hasText: "Browser" }).click();
    await page.getByText("The browser of this computer is turned off.").waitFor();
    await page.locator(".live-switch button", { hasText: "Agents" }).click();
    await page.getByText("Agents are turned off on mac-mini.").waitFor();
  }, 30_000);
});

describe.skipIf(!chrome)("Settings, Computers", () => {
  const set = () => page.locator(".computer-set");
  const row = (text: string) => set().locator(".part-row", { hasText: text });

  test("each part has a switch; what is off shows nothing more", async () => {
    await page.locator(".live-top button[title=Close]").click();
    f.got.length = 0;
    f.send({
      t: "capabilities",
      capabilities: {
        ...f.caps,
        tabs: true,
        browser: { ...f.caps.browser, version: "158" },
        desktop: { ...f.caps.desktop, driver: "macos", screen: false },
        acp: [
          { id: "claude", name: "Claude", command: "x", status: "sign-in" },
          { id: "codex", name: "Codex", command: "x", status: "failed", detail: "Error: no such file" },
          { id: "gemini", name: "Gemini", command: "", status: "missing" },
          { id: "goose", name: "Goose", command: "goose acp", status: "new", added: true },
        ],
      },
    });
    await page.goto(`${f.app.url}/#/settings/computers/${f.computerId}`);
    await set().waitFor();
    // Coming to look makes the computer look again.
    await waitFor(() => f.got.some((m) => m.t === "check" && m.agent === undefined));
    expect(await set().locator(".part-row").allTextContents()).toEqual([
      "Mouse and keyboardAllowed",
      "ScreenIt does not let OpenBot see it",
    ]);
    for (const name of ["Browser", "Agents"]) await set().getByRole("switch", { name }).click();
    await row("Google Chrome 158").waitFor();
    await row("Goose").waitFor();
    expect(await row("Google Chrome 158").textContent()).toContain("Pal 3 tabs");
    expect(await set().locator(".part-card").last().locator(".part-row").allTextContents()).toEqual([
      "ClaudeClaude Agent SDK. Not signed inSign in",
      "CodexError: no such fileCheck",
      "GeminiNot installedInstall",
      "GooseNot used yet: it downloads when first usedCheck",
      "Any other agent that speaks ACPAdd an agent",
    ]);
    await row("Goose").getByRole("button", { name: "Check" }).click();
    await waitFor(() => f.got.some((m) => m.t === "check" && m.agent === "goose"));
  }, 30_000);

  test("away from that computer, a sign-in shows the command; closing it leaves Settings open", async () => {
    await row("Claude").getByRole("button", { name: "Sign in" }).click();
    await page.getByText("openbot-computer agents sign-in claude").waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("openbot-computer agents sign-in claude").waitFor({ state: "detached" });
    expect(await page.locator(".settings-dialog").count()).toBe(1);
    await row("Any other agent").getByRole("button", { name: "Add an agent" }).click();
    await page.getByText('openbot-computer agents add Goose "goose acp"').waitFor();
    await page.locator(".modal").getByRole("button", { name: "Done" }).click();
    await page.locator(".modal").waitFor({ state: "detached" });
    expect(await page.locator(".settings-dialog").count()).toBe(1);
  }, 30_000);

  test("Rename", async () => {
    await set().getByRole("button", { name: "Rename" }).click();
    await page.getByLabel("Computer name").fill("studio");
    await page.keyboard.press("Enter");
    await set().getByText("studio", { exact: true }).waitFor();
    expect((await f.api("GET", "/api/computers")).body[0].name).toBe("studio");
  }, 30_000);

  test("a computer without a browser: OpenBot's own on its way, why it failed with Try again, and there", async () => {
    const say = (browser: object | null, ownBrowser?: object) =>
      f.send({ t: "capabilities", capabilities: { ...f.caps, tabs: true, browser, ...(ownBrowser ? { ownBrowser } : {}) } });
    const browserRows = () => set().locator(".part-card", { hasText: "Each bot has a Chrome of its own" }).locator(".part-row");
    // On its way: said with how far it is, and nothing for you to do.
    say(null, { state: "getting", percent: 42 });
    await set().getByText("Getting a browser for bots… 42%").waitFor();
    expect(await browserRows().last().textContent()).toBe(
      "Getting a browser for bots… 42%Chrome for Testing, fetched once and kept in OpenBot's folder",
    );
    expect(await browserRows().last().locator("button").count()).toBe(0);
    // It failed: the computer's own words, and one button.
    say(null, { state: "failed", reason: "The fetch broke off. It goes on from there when it is tried again." });
    await set().getByText("Could not get a browser").waitFor();
    expect(await browserRows().last().locator(".row-hint.need").textContent()).toBe(
      "The fetch broke off. It goes on from there when it is tried again.",
    );
    f.got.length = 0;
    await browserRows().last().getByRole("button", { name: "Try again" }).click();
    await waitFor(() => f.got.some((m) => m.t === "check"));
    // In the bot's details the same, short: the row stays in its place and leads here.
    await page.goto(`${f.app.url}/#/bots/${bot.id}`);
    await page.locator(".nameplate").waitFor();
    await page.waitForTimeout(300);
    if ((await page.locator(".parts-card").count()) === 0) await page.locator(".nameplate").click();
    await page.locator(".parts-card .row-hint.need", { hasText: "Could not get a browser" }).waitFor();
    say(null, { state: "getting", percent: 7 });
    await page.locator(".parts-card .row-hint", { hasText: "Getting a browser for bots… 7%" }).waitFor();
    expect(await page.locator(".parts-card .row-hint.need", { hasText: "browser" }).count()).toBe(0);
    // There: named as what it is, and a browser like any other.
    say({ engine: "chrome", executable: "/x/chrome", version: "158", own: true });
    await page
      .locator(".parts-card .row-hint", { hasText: /tabs? open|Not open now/ })
      .first()
      .waitFor();
    await page.goto(`${f.app.url}/#/settings/computers/${f.computerId}`);
    await set().getByText("Chrome for Testing 158").waitFor();
  }, 30_000);

  test("a Linux server without a monitor: a screen of OpenBot's own, or the one command that adds what is missing", async () => {
    // (The canvas's "A bot's computer" board, "A Linux server without a monitor".)
    const say = (over: object) => f.send({ t: "capabilities", capabilities: { ...f.caps, tabs: true, ...over } });
    const desktopRows = () => set().locator(".part-card", { hasText: "Bots see the screen" }).locator(".part-row");
    const browserRows = () => set().locator(".part-card", { hasText: "Each bot has a Chrome of its own" }).locator(".part-row");
    const linux = { driver: "x11", width: 1280, height: 800, scale: 1, screen: true, input: true };
    const name = (await f.api("GET", "/api/computers")).body[0].name as string;
    await page.goto(`${f.app.url}/#/settings/computers/${f.computerId}`);
    // Its own screen runs: a desktop like any other, and Settings says whose it is.
    say({ desktop: { ...linux, own: true } });
    await set().getByText("OpenBot's own, 1280 × 800, kept in memory").waitFor();
    expect(await desktopRows().allTextContents()).toEqual([
      "Mouse and keyboardAllowed",
      "ScreenOpenBot's own, 1280 × 800, kept in memoryAllowed",
    ]);
    // Said of what is allowed, so not in the colour of a fault.
    expect(await desktopRows().last().locator(".row-hint.need").count()).toBe(0);
    // A real screen says nothing of the kind.
    say({ desktop: linux });
    await set().getByText("OpenBot's own, 1280 × 800, kept in memory").waitFor({ state: "detached" });
    // The two programs are not there: no fault, one button, and the command to run on that computer.
    say({ desktop: null, ownScreen: { state: "missing", lacks: ["Xvfb", "Openbox"], known: true } });
    await set().getByText("OpenBot can give it one of its own, kept in memory").waitFor();
    expect(await desktopRows().last().textContent()).toBe(
      "This computer has no screenOpenBot can give it one of its own, kept in memoryAdd a screen",
    );
    expect(await desktopRows().last().locator(".row-hint.need").count()).toBe(0);
    await desktopRows().last().getByRole("button", { name: "Add a screen" }).click();
    const modal = page.locator(".modal");
    await modal.getByText("openbot-computer install-packages").waitFor();
    expect(await modal.locator("h2, h3").first().textContent()).toBe(`A screen for ${name}`);
    expect(await modal.locator("p").first().textContent()).toBe(
      `Run this on ${name}. It installs what is missing from the system's packages (Xvfb and Openbox) and asks for your password there. OpenBot then starts a screen of its own.`,
    );
    // Done asks the computer to look again, and leaves Settings open.
    f.got.length = 0;
    await modal.getByRole("button", { name: "Done" }).click();
    await modal.waitFor({ state: "detached" });
    await waitFor(() => f.got.some((m) => m.t === "check"));
    expect(await page.locator(".settings-dialog").count()).toBe(1);
    // A system whose packages OpenBot does not know: what to install is named, and there is no button.
    say({ desktop: null, ownScreen: { state: "missing", lacks: ["Openbox"], known: false } });
    await set().getByText("Install Openbox there; the screen then starts by itself").waitFor();
    expect(await desktopRows().last().locator("button").count()).toBe(0);
    // It did not start: the program's own words, and Try again.
    say({ desktop: null, ownScreen: { state: "failed", reason: "Xvfb ended at once: (EE) Cannot establish any listening sockets" } });
    await set().getByText("Its screen did not start").waitFor();
    expect(await desktopRows().last().locator(".row-hint.need").textContent()).toBe(
      "Xvfb ended at once: (EE) Cannot establish any listening sockets",
    );
    f.got.length = 0;
    await desktopRows().last().getByRole("button", { name: "Try again" }).click();
    await waitFor(() => f.got.some((m) => m.t === "check"));
    // The browser OpenBot brought cannot start: a fault, and the same command.
    say({ desktop: null, browser: null, ownBrowser: { state: "lacks", known: true } });
    await set().getByText("Chrome cannot start here").waitFor();
    expect(await browserRows().last().textContent()).toBe("Chrome cannot start hereThis system lacks libraries it needsInstall");
    await browserRows().last().getByRole("button", { name: "Install" }).click();
    await modal.getByText("openbot-computer install-packages").waitFor();
    expect(await modal.locator("h2, h3").first().textContent()).toBe("Libraries for Chrome");
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "detached" });
    expect(await page.locator(".settings-dialog").count()).toBe(1);
    say({ desktop: null, browser: null, ownBrowser: { state: "lacks", known: false } });
    await set().getByText("Install them there; the browser is then found by itself").waitFor();
    expect(await browserRows().last().locator("button").count()).toBe(0);
    // In the bot's details: no screen is not amber and offers "Add"; the browser's fault is amber with "Fix". Both lead here.
    say({
      desktop: null,
      browser: null,
      ownScreen: { state: "missing", lacks: ["Xvfb", "Openbox"], known: true },
      ownBrowser: { state: "lacks", known: true },
    });
    await page.goto(`${f.app.url}/#/bots/${bot.id}`);
    await page.locator(".nameplate").waitFor();
    await page.waitForTimeout(300);
    if ((await page.locator(".parts-card").count()) === 0) await page.locator(".nameplate").click();
    const part = (name: string) => page.locator(".parts-card .card-row", { hasText: name });
    await part("Desktop").getByRole("link", { name: "Add" }).waitFor();
    expect(await part("Desktop").locator(".row-hint").textContent()).toBe("This computer has no screen");
    expect(await part("Desktop").locator(".row-hint.need").count()).toBe(0);
    expect(await part("Browser").locator(".row-hint.need").textContent()).toBe("Chrome cannot start here");
    expect(await part("Desktop").getByRole("link", { name: "Add" }).getAttribute("href")).toBe(`#/settings/computers/${f.computerId}`);
    await part("Browser").getByRole("link", { name: "Fix" }).waitFor();
    // A screen that did not start: amber, with Fix.
    say({ desktop: null, ownScreen: { state: "failed", reason: "Xvfb did not start." } });
    await page.locator(".parts-card .row-hint.need", { hasText: "Its screen did not start" }).waitFor();
    await part("Desktop").getByRole("button", { name: "Fix" }).click();
    await set().getByText("Xvfb did not start.").waitFor();
    // Back as it was for whatever comes after.
    say({});
  }, 60_000);
});
