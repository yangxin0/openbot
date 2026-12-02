// Browser use: runs the members of Anthropic's browser toolset
// (browser_toolset_20260801) against a real browser through Playwright.
// Each bot gets its own persistent profile, so its logins survive restarts.
// The browser runs headless (a window would take focus from what you are doing);
// you watch it and take over in live view.
//
// One browser process per bot: what the agent needs to know about the browser it asks
// that browser. A browser that stopped answering (it quit, or was killed) is noticed
// before a call, not after the call timed out.
//
// Element references: read_page and find return tags such as [ref_5]; they map
// to Playwright's AI snapshot refs (aria-ref=e5), which stay stable for an
// element until the page navigates.

import { readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, type CDPSession, chromium, type Frame, type Page } from "playwright-core";
import type { BrowserCapability, BrowserStateBlock, ToolResultContent } from "../shared/protocol.ts";
import { humanChecks } from "./human-check.ts";

export const VIEWPORT = { width: 1280, height: 800 };
const MAX_TEXT = 50_000;
const IDLE_MS = 30 * 60 * 1000;
/** How long a browser may take to answer "are you there" before it counts as gone. */
const ANSWER_MS = 3000;
// Chrome refuses to start sandboxed only as root.
const SANDBOX = process.getuid?.() !== 0;

const DISABLED_MEMBERS = new Set(["javascript_exec", "file_upload", "read_console", "read_network"]);

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "slider",
  "spinbutton",
  "switch",
  "treeitem",
]);

export interface BrowserOutcome {
  isError: boolean;
  content: ToolResultContent[];
  meta?: { url?: string; title?: string };
}

interface Session {
  context: BrowserContext;
  /** The bot's profile folder, and the browser process that holds it (null if unknown). */
  profile: string;
  pid: number | null;
  tabs: Map<string, Page>;
  ids: Map<Page, string>;
  active: string | null;
  nextTab: number;
  /** Tabs opened since the last result (reported as tab_opened). */
  opened: string[];
  /** The checks that a person is there the bot was told about, by tab, page and kind. */
  toldChecks: Set<string>;
  lastUsed: number;
}

type Target = { type: "coordinate"; x: number; y: number } | { type: "ref"; ref: string };

/**
 * How this computer's Chrome presents itself, learned from Chrome itself: its user agent with
 * "HeadlessChrome" said as "Chrome", and its detailed client hints (version list, platform
 * version, architecture). `product` is the exact build ("HeadlessChrome/158.0.8127.107"),
 * to notice an update.
 */
interface Identity {
  executable: string;
  product: string;
  userAgent: string;
  metadata: Record<string, unknown>;
}

/** What a secure page reads of its browser's client hints: everything Chrome's override takes. */
const HINTS = ["architecture", "bitness", "formFactors", "fullVersionList", "model", "platformVersion", "wow64"];

/**
 * The process of the browser that holds a profile: Chrome writes "<host>-<pid>" into the
 * profile's lock (a link named SingletonLock; Windows has none, and null is returned).
 */
function holderOf(profile: string): number | null {
  try {
    const pid = Number(readlinkSync(join(profile, "SingletonLock")).split("-").pop());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

export class BrowserManager {
  private sessions = new Map<string, Session>();
  private starting = new Map<string, Promise<Session>>();
  private sweeper: ReturnType<typeof setInterval>;

  /** headless: false opens a visible window for each bot (computer config `browser.headless`). */
  constructor(
    private cap: BrowserCapability | null,
    private home: string,
    private opts: { headless?: boolean; answerMs?: number } = {},
  ) {
    this.sweeper = setInterval(() => this.closeIdle(), 60_000);
    this.sweeper.unref?.();
  }

  async exec(botId: string, member: string, args: Record<string, any>, signal?: AbortSignal): Promise<BrowserOutcome> {
    if (!this.cap) return fail("This computer has no browser. Install Google Chrome, Microsoft Edge or Chromium.");
    if (DISABLED_MEMBERS.has(member)) return fail(`${member} is turned off on this computer.`);
    if (signal?.aborted) return fail("Cancelled.");
    let s: Session;
    try {
      // A browser that is gone (it crashed, or lost its pipe) must not make this call wait
      // for a timeout: it is replaced, and the bot is told its pages are gone.
      const old = this.sessions.get(botId);
      const gone = old !== undefined && !(await this.answers(old));
      if (gone) this.drop(botId, old, true);
      s = await this.session(botId);
      if (gone && member !== "navigate") {
        return fail("The browser had stopped and was started again; the pages it had open are gone. Navigate again.");
      }
    } catch (err) {
      return fail(`Could not start the browser: ${err instanceof Error ? err.message : String(err)}`);
    }
    s.lastUsed = Date.now();
    try {
      return await this.run(s, member, args);
    } catch (err) {
      const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
      return fail(`Error: ${message}`);
    }
  }

  /** The tab a bot looks at now, or null when its browser is not open (live view). */
  activePage(botId: string): Page | null {
    const s = this.sessions.get(botId);
    const page = s?.active ? s.tabs.get(s.active) : undefined;
    if (s) s.lastUsed = Date.now(); // someone watching keeps it open
    return page ?? null;
  }

  /** Closes every browser; one that does not close within 3 seconds is left to exit with the agent. */
  async closeAll() {
    clearInterval(this.sweeper);
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(all.map((s) => Promise.race([s.context.close().catch(() => {}), Bun.sleep(3000)])));
  }

  private closeIdle() {
    const limit = Date.now() - IDLE_MS;
    for (const [botId, s] of this.sessions) if (s.lastUsed < limit) this.drop(botId, s);
  }

  /** Whether the browser itself (not a page, which may be busy) still answers. */
  private async answers(s: Session): Promise<boolean> {
    const page = [...s.tabs.values()][0];
    if (!page) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), this.opts.answerMs ?? ANSWER_MS);
    });
    const asked = (async () => {
      const cdp = await s.context.newCDPSession(page);
      try {
        await cdp.send("Browser.getVersion");
        return true;
      } finally {
        void cdp.detach().catch(() => {});
      }
    })().catch(() => false);
    return Promise.race([asked, late]).finally(() => clearTimeout(timer));
  }

  /**
   * Forgets a bot's browser and closes it (not waited for: it may never answer). One that
   * stopped answering is ended at once: until it is gone it keeps the bot's profile, and
   * the next browser could not start.
   */
  private drop(botId: string, s: Session, unanswering = false) {
    if (this.sessions.get(botId) === s) this.sessions.delete(botId);
    if (unanswering && s.pid !== null && holderOf(s.profile) === s.pid) {
      try {
        process.kill(s.pid, "SIGKILL");
      } catch {
        // gone already
      }
    }
    void s.context.close().catch(() => {});
  }

  private session(botId: string): Promise<Session> {
    const existing = this.sessions.get(botId);
    if (existing) return Promise.resolve(existing);
    const pending = this.starting.get(botId);
    if (pending) return pending;
    const p = (async () => {
      const headless = this.opts.headless ?? true;
      const profile = join(this.home, "browser", botId.replace(/[^\w-]/g, "_"));
      const known = headless ? this.savedIdentity() : null;
      const context = await chromium.launchPersistentContext(profile, {
        executablePath: this.cap!.executable,
        headless,
        viewport: VIEWPORT,
        deviceScaleFactor: 1,
        // Playwright turns Chrome's sandbox off unless asked: pages from anywhere would
        // run in an unsandboxed renderer.
        chromiumSandbox: SANDBOX,
        args: [
          "--no-first-run",
          "--no-default-browser-check",
          // Without this Chrome tells every page that a program drives it (navigator.webdriver).
          "--disable-blink-features=AutomationControlled",
          // The user agent everywhere at once: pages, frames, workers and service workers.
          ...(known ? [`--user-agent=${known.userAgent}`] : []),
        ],
      });
      // Learned (in a tab of this very browser) before the bot's tabs are counted.
      const identity = headless ? await this.identityOf(context, known).catch(() => null) : null;
      const s: Session = {
        context,
        profile,
        pid: holderOf(profile),
        tabs: new Map(),
        ids: new Map(),
        active: null,
        nextTab: 1,
        opened: [],
        toldChecks: new Set(),
        lastUsed: Date.now(),
      };
      for (const page of context.pages()) this.register(s, page, false);
      context.on("page", (page) => this.register(s, page, true));
      context.on("close", () => {
        if (this.sessions.get(botId) === s) this.sessions.delete(botId);
      });
      if (identity) await this.present(context, identity);
      if (s.tabs.size === 0) this.register(s, await context.newPage(), false);
      if (headless) await this.listsInPage(context);
      this.sessions.set(botId, s);
      return s;
    })().finally(() => this.starting.delete(botId));
    this.starting.set(botId, p);
    return p;
  }

  private identityFile(): string {
    return join(this.home, "browser-identity.json");
  }

  /** The identity learned before for this computer's browser, if any. */
  private savedIdentity(): Identity | null {
    try {
      const saved = JSON.parse(readFileSync(this.identityFile(), "utf8")) as Identity;
      return saved.executable === this.cap!.executable && typeof saved.userAgent === "string" ? saved : null;
    } catch {
      return null;
    }
  }

  /**
   * Headless, Chrome says "HeadlessChrome" and sites refuse it. A browser seen for the first
   * time (or after an update) is asked who it is: its user agent, and its detailed client hints,
   * which only a secure page can read, so a tab of this same browser opens a page the agent
   * serves on 127.0.0.1 for a moment. Never a second browser for this (LESSONS.md, Bun).
   * Returns null when there is nothing to change (the browser does not say "Headless").
   */
  private async identityOf(context: BrowserContext, known: Identity | null): Promise<Identity | null> {
    const first = context.pages()[0] ?? (await context.newPage());
    const cdp = await context.newCDPSession(first);
    const version = await cdp.send("Browser.getVersion");
    void cdp.detach().catch(() => {});
    if (known?.product === version.product) return known;
    if (known) {
      // Chrome was updated, and this start already told it the old version (a launch flag):
      // learn again, without the flag, next time; meanwhile the same identity, renumbered.
      rmSync(this.identityFile(), { force: true });
      const full = /\/([\d.]+)/.exec(version.product)?.[1] ?? "";
      const major = full.split(".")[0];
      const renumber = (list: unknown, value: string) =>
        Array.isArray(list) ? list.map((b) => (/Chrom/.test(b.brand) ? { ...b, version: value } : b)) : list;
      return {
        ...known,
        product: version.product,
        userAgent: known.userAgent.replace(/Chrome\/\d+\.0\.0\.0/, `Chrome/${major}.0.0.0`),
        metadata: {
          ...known.metadata,
          brands: renumber(known.metadata.brands, major),
          fullVersionList: renumber(known.metadata.fullVersionList, full),
        },
      };
    }
    if (!version.userAgent.includes("HeadlessChrome/")) return null;
    const probe = await context.newPage();
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("<!doctype html><title>OpenBot</title>", { headers: { "content-type": "text/html" } }),
    });
    try {
      await probe.goto(`http://127.0.0.1:${server.port}/`, { timeout: 15_000 });
      const metadata = await probe.evaluate(async (hints) => {
        const data = (navigator as unknown as { userAgentData: any }).userAgentData;
        const high = await data.getHighEntropyValues(hints);
        return { brands: data.brands, mobile: data.mobile, platform: data.platform, ...high };
      }, HINTS);
      const identity: Identity = {
        executable: this.cap!.executable,
        product: version.product,
        userAgent: version.userAgent.replace("HeadlessChrome/", "Chrome/"),
        metadata,
      };
      writeFileSync(this.identityFile(), JSON.stringify(identity, null, 2));
      return identity;
    } finally {
      server.stop(true);
      await probe.close().catch(() => {});
    }
  }

  /**
   * Every page and cross-site frame of this browser says the learned identity through
   * Chrome's own override: the user agent with "Chrome", and the real client hints (the
   * launch flag alone empties those). The override lasts as long as its session, so the
   * sessions are kept, one per page or frame.
   */
  private async present(context: BrowserContext, identity: Identity) {
    const override = { userAgent: identity.userAgent, userAgentMetadata: identity.metadata };
    const sessions = new WeakMap<Page | Frame, Promise<CDPSession | null>>();
    const tell = (target: Page | Frame) => {
      let told = sessions.get(target);
      if (!told) {
        // A frame of the page's own site shares the page's session, and Playwright refuses one.
        told = context
          .newCDPSession(target)
          .then(async (cdp) => {
            await cdp.send("Emulation.setUserAgentOverride", override as never);
            return cdp;
          })
          .catch(() => null);
        sessions.set(target, told);
      }
      return told;
    };
    const watch = (page: Page) => {
      void tell(page);
      // A cross-site frame gets its own process, and a session of its own, once it navigates.
      page.on("framenavigated", (frame) => {
        if (frame !== page.mainFrame()) void tell(frame);
      });
    };
    for (const page of context.pages()) watch(page);
    context.on("page", watch);
    await Promise.all(context.pages().map((page) => tell(page)));
  }

  /**
   * A dropdown list (`<select>`) normally opens as a window of its own, which a browser
   * without windows never draws: neither the bot's screenshots nor the live view showed it,
   * and it could not be used there. Every page is told to draw its lists inside the page.
   * (A style sheet made by script, so a page's own rules about inline styles do not stop it.)
   */
  private async listsInPage(context: BrowserContext) {
    await context.addInitScript(() => {
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync("select, ::picker(select) { appearance: base-select !important; }");
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      } catch {
        // An older browser: its lists stay as they are.
      }
    });
  }

  private register(s: Session, page: Page, opened: boolean) {
    if (s.ids.has(page)) return;
    const id = `tab-${s.nextTab++}`;
    s.tabs.set(id, page);
    s.ids.set(page, id);
    if (opened) s.opened.push(id);
    if (!s.active) s.active = id;
    page.on("close", () => {
      s.tabs.delete(id);
      s.ids.delete(page);
      if (s.active === id) s.active = [...s.tabs.keys()].at(-1) ?? null;
    });
  }

  private page(s: Session, tabId?: string): Page {
    const id = tabId ?? s.active;
    const page = id ? s.tabs.get(id) : undefined;
    if (!page) throw new Error(tabId ? `There is no tab ${tabId}. Use list_tabs.` : "There is no open tab. Use new_tab.");
    return page;
  }

  private async state(s: Session, withOpened = true): Promise<BrowserStateBlock> {
    const tabs = await Promise.all(
      [...s.tabs.entries()].map(async ([tab_id, page]) => ({
        tab_id,
        title: clean(await page.title().catch(() => "")),
        url: clean(page.url()),
        ...(tab_id === s.active ? { active: true } : {}),
      })),
    );
    const block: BrowserStateBlock = { type: "browser_state", tabs };
    const opened = withOpened ? s.opened.splice(0).filter((id) => s.tabs.has(id)) : [];
    if (opened.length) block.state_changes = opened.map((tab_id) => ({ type: "tab_opened", tab_id }));
    return block;
  }

  private meta(s: Session): BrowserOutcome["meta"] {
    const page = s.active ? s.tabs.get(s.active) : undefined;
    return page ? { url: page.url() } : undefined;
  }

  /** A text acknowledgment plus the tab state. */
  private async done(s: Session, text: string): Promise<BrowserOutcome> {
    const said = text + (await this.checkNote(s));
    return { isError: false, content: [{ type: "text", text: said }, await this.state(s)], meta: this.meta(s) };
  }

  /** Says, once for each page, that it shows a check that a person is there. */
  private async checkNote(s: Session): Promise<string> {
    const page = s.active ? s.tabs.get(s.active) : undefined;
    if (!page) return "";
    const where = page.url().split("#")[0];
    const fresh = (await humanChecks(page)).filter((kind) => !s.toldChecks.has(`${s.active} ${where} ${kind}`));
    for (const kind of fresh) s.toldChecks.add(`${s.active} ${where} ${kind}`);
    if (fresh.length === 0) return "";
    return `\n[This page shows a check that a person is there (${fresh.join(", ")}). Do not try to solve it: hand it to your user with hand_over.]`;
  }

  private async run(s: Session, member: string, a: Record<string, any>): Promise<BrowserOutcome> {
    switch (member) {
      case "navigate": {
        const page = this.page(s, a.tab_id);
        const url = String(a.url ?? "").trim();
        if (url === "back") await page.goBack({ timeout: 30_000 });
        else if (url === "forward") await page.goForward({ timeout: 30_000 });
        else if (url === "reload") await page.reload({ timeout: 30_000 });
        else {
          const target = checkUrl(url);
          await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30_000 });
          // A redirect could lead to a scheme we refuse.
          if (!/^(https?:|about:blank)/.test(page.url())) {
            await page.goto("about:blank");
            return fail("The page redirected to a URL scheme that is not allowed.");
          }
        }
        return this.done(s, `Navigated to ${clean(page.url())}`);
      }
      case "screenshot": {
        const page = this.page(s, a.tab_id);
        const data = (await page.screenshot({ type: "png" })).toString("base64");
        return {
          isError: false,
          content: [
            { type: "text", text: `Screenshot of ${s.ids.get(page)}` },
            { type: "image", mediaType: "image/png", data },
            await this.state(s),
          ],
          meta: this.meta(s),
        };
      }
      case "zoom": {
        const page = this.page(s, a.tab_id);
        const [x0, y0, x1, y1] = (a.region ?? []).map(Number);
        const width = Math.max(1, x1 - x0);
        const height = Math.max(1, y1 - y0);
        const scale = Math.min(4, VIEWPORT.width / width, VIEWPORT.height / height);
        const cdp = await s.context.newCDPSession(page);
        try {
          const shot = (await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: x0, y: y0, width, height, scale } })) as {
            data: string;
          };
          return { isError: false, content: [{ type: "image", mediaType: "image/png", data: shot.data }], meta: this.meta(s) };
        } finally {
          await cdp.detach().catch(() => {});
        }
      }
      case "left_click":
      case "right_click":
      case "middle_click":
      case "double_click":
      case "triple_click": {
        const page = this.page(s, a.tab_id);
        const button = member === "right_click" ? "right" : member === "middle_click" ? "middle" : "left";
        const clickCount = member === "double_click" ? 2 : member === "triple_click" ? 3 : 1;
        const modifiers = parseModifiers(a.modifiers);
        const t = a.target as Target;
        if (t?.type === "ref") await this.locate(page, t.ref).click({ button, clickCount, modifiers, timeout: 10_000 });
        else {
          await withModifiers(page, modifiers, () => page.mouse.click(num(t?.x), num(t?.y), { button, clickCount }));
        }
        await settle(page);
        return this.done(s, t?.type === "ref" ? `Clicked element ${t.ref}.` : `Clicked at (${num(t?.x)}, ${num(t?.y)}).`);
      }
      case "hover": {
        const page = this.page(s, a.tab_id);
        const t = a.target as Target;
        if (t?.type === "ref") await this.locate(page, t.ref).hover({ timeout: 10_000 });
        else await page.mouse.move(num(t?.x), num(t?.y));
        return this.done(s, "Hovered.");
      }
      case "mouse_move": {
        const page = this.page(s, a.tab_id);
        await page.mouse.move(num(a.target?.x), num(a.target?.y));
        return this.done(s, "Moved the pointer.");
      }
      case "left_mouse_down":
      case "left_mouse_up": {
        const page = this.page(s, a.tab_id);
        await page.mouse.move(num(a.target?.x), num(a.target?.y));
        if (member === "left_mouse_down") await page.mouse.down();
        else await page.mouse.up();
        return this.done(s, member === "left_mouse_down" ? "Pressed the left button." : "Released the left button.");
      }
      case "left_click_drag": {
        const page = this.page(s, a.tab_id);
        await page.mouse.move(num(a.from?.x), num(a.from?.y));
        await page.mouse.down();
        await page.mouse.move(num(a.target?.x), num(a.target?.y), { steps: 12 });
        await page.mouse.up();
        return this.done(s, "Dragged.");
      }
      case "scroll": {
        const page = this.page(s, a.tab_id);
        const notches = Math.max(1, Math.min(10, Number(a.scroll_amount ?? 3)));
        const d = notches * 100;
        const [dx, dy] = { up: [0, -d], down: [0, d], left: [-d, 0], right: [d, 0] }[String(a.scroll_direction)] ?? [0, d];
        await page.mouse.move(num(a.target?.x ?? VIEWPORT.width / 2), num(a.target?.y ?? VIEWPORT.height / 2));
        await page.mouse.wheel(dx, dy);
        await page.waitForTimeout(150);
        return this.done(s, `Scrolled ${a.scroll_direction ?? "down"}.`);
      }
      case "scroll_to": {
        const page = this.page(s, a.tab_id);
        await this.locate(page, a.target?.ref).scrollIntoViewIfNeeded({ timeout: 10_000 });
        return this.done(s, `Scrolled ${a.target?.ref} into view.`);
      }
      case "type": {
        const page = this.page(s, a.tab_id);
        await page.keyboard.type(String(a.text ?? ""));
        return this.done(s, "Typed the text.");
      }
      case "key": {
        const page = this.page(s, a.tab_id);
        const repeat = Math.max(1, Math.min(100, Number(a.repeat ?? 1)));
        const sequence = String(a.text ?? "")
          .split(/\s+/)
          .filter(Boolean);
        for (let i = 0; i < repeat; i++) for (const k of sequence) await page.keyboard.press(playwrightKey(k));
        await settle(page);
        return this.done(s, `Pressed ${a.text}.`);
      }
      case "hold_key": {
        const page = this.page(s, a.tab_id);
        const keys = String(a.text ?? "")
          .split("+")
          .map((k) => playwrightKey(k));
        for (const k of keys) await page.keyboard.down(k);
        await page.waitForTimeout(Math.max(0, Math.min(30, Number(a.duration ?? 1))) * 1000);
        for (const k of keys.reverse()) await page.keyboard.up(k);
        return this.done(s, `Held ${a.text}.`);
      }
      case "wait": {
        await new Promise((r) => setTimeout(r, Math.max(0, Math.min(30, Number(a.duration ?? 1))) * 1000));
        return this.done(s, "Waited.");
      }
      case "read_page": {
        const page = this.page(s, a.tab_id);
        const depth = a.depth == null ? 15 : Math.max(1, Number(a.depth));
        const raw = a.ref
          ? await this.locate(page, a.ref).ariaSnapshot({ mode: "ai", depth })
          : await page.ariaSnapshot({ mode: "ai", depth });
        let text = renderSnapshot(raw, a.filter === "interactive");
        if (text.length > MAX_TEXT)
          text = `${text.slice(0, MAX_TEXT)}\n[Cut at ${MAX_TEXT} characters. Read a part with a smaller depth or a ref.]`;
        return this.done(s, text || "(The page has no accessible content.)");
      }
      case "find": {
        const page = this.page(s, a.tab_id);
        const lines = renderSnapshot(await page.ariaSnapshot({ mode: "ai" }), false)
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => /\[ref_[\w]+\]/.test(l));
        const words = String(a.query ?? "")
          .toLowerCase()
          .split(/\W+/)
          .filter((w) => w.length > 1);
        const scored = lines
          .map((l) => ({
            l,
            score:
              words.reduce((n, w) => n + (l.toLowerCase().includes(w) ? 1 : 0), 0) + (INTERACTIVE_ROLES.has(l.split(" ")[0]) ? 0.5 : 0),
          }))
          .filter((x) => x.score >= 1)
          .sort((x, y) => y.score - x.score)
          .slice(0, 20);
        return this.done(s, scored.length ? scored.map((x) => x.l).join("\n") : `No elements match "${a.query}". Try read_page.`);
      }
      case "get_page_text": {
        const page = this.page(s, a.tab_id);
        let text: string = await page.evaluate(() => {
          const main = document.querySelector("main, article, [role=main]") as HTMLElement | null;
          // innerText, not textContent: only text the page renders, so hidden text never reaches the model.
          // biome-ignore lint/performance/useDomNodeTextContent: rendered text is the point
          return (main ?? document.body)?.innerText ?? "";
        });
        if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n[Cut at ${MAX_TEXT} characters.]`;
        return this.done(s, text.trim() || "(The page has no visible text.)");
      }
      case "form_input": {
        const page = this.page(s, a.tab_id);
        const el = this.locate(page, a.target?.ref);
        const value = a.value;
        const info = await el.evaluate((n: Element) => ({
          tag: n.tagName.toLowerCase(),
          type: (n as HTMLInputElement).type,
          role: n.getAttribute("role"),
        }));
        if (info.tag === "select")
          await el
            .selectOption(String(value), { timeout: 10_000 })
            .catch(() => el.selectOption({ label: String(value) }, { timeout: 10_000 }));
        else if (
          typeof value === "boolean" ||
          info.type === "checkbox" ||
          info.type === "radio" ||
          info.role === "checkbox" ||
          info.role === "switch"
        ) {
          await el.setChecked(value === true || value === "true", { timeout: 10_000 });
        } else await el.fill(String(value ?? ""), { timeout: 10_000 });
        return this.done(s, `Set ${a.target?.ref} to ${JSON.stringify(value)}.`);
      }
      case "new_tab": {
        const page = await s.context.newPage();
        this.register(s, page, false);
        const id = s.ids.get(page)!;
        s.active = id;
        s.opened = s.opened.filter((x) => x !== id);
        const block = await this.state(s);
        block.state_changes = [...(block.state_changes ?? []), { type: "tab_opened", tab_id: id }];
        return { isError: false, content: [block], meta: this.meta(s) };
      }
      case "list_tabs":
        return { isError: false, content: [await this.state(s)], meta: this.meta(s) };
      case "switch_tab": {
        const page = this.page(s, String(a.tab_id));
        s.active = String(a.tab_id);
        await page.bringToFront().catch(() => {});
        return { isError: false, content: [await this.state(s)], meta: this.meta(s) };
      }
      case "close_tab": {
        const page = this.page(s, String(a.tab_id));
        await page.close();
        return { isError: false, content: [await this.state(s)], meta: this.meta(s) };
      }
      default:
        return fail(`Unknown browser action "${member}".`);
    }
  }

  private locate(page: Page, ref: unknown) {
    const m = /^ref_([a-z]*\d+|e\d+)$/.exec(String(ref ?? ""));
    if (!m) throw new Error(`${String(ref)} is not an element reference. Use one from read_page or find.`);
    const aria = /^\d+$/.test(m[1]) ? `e${m[1]}` : m[1];
    return page.locator(`aria-ref=${aria}`).describe(String(ref));
  }
}

/** Playwright's AI snapshot with refs written as [ref_5]; noise removed. */
export function renderSnapshot(raw: string, interactiveOnly: boolean): string {
  const lines = raw.split("\n").map((l) =>
    l
      .replace(/\[ref=e(\d+)\]/g, "[ref_$1]")
      .replace(/\[ref=([a-z]+\d+e\d+)\]/g, "[ref_$1]")
      .replace(/ \[cursor=pointer\]/g, ""),
  );
  if (!interactiveOnly) return lines.join("\n");
  return lines
    .map((l) => l.replace(/^\s*-\s*/, ""))
    .filter((l) => INTERACTIVE_ROLES.has(l.split(/[\s:]/)[0]) && /\[ref_/.test(l))
    .join("\n");
}

/** Only http and https; a bare host means https. */
export function checkUrl(input: string): string {
  if (!input) throw new Error("navigate needs a URL.");
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`"${input}" is not a valid URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error(`The ${url.protocol} scheme is not allowed; use http or https.`);
  return url.toString();
}

const KEY_NAMES: Record<string, string> = {
  return: "Enter",
  enter: "Enter",
  ctrl: "Control",
  control: "Control",
  cmd: "Meta",
  command: "Meta",
  super: "Meta",
  meta: "Meta",
  win: "Meta",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  esc: "Escape",
  escape: "Escape",
  del: "Delete",
  delete: "Delete",
  backspace: "Backspace",
  tab: "Tab",
  space: " ",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  pageup: "PageUp",
  page_up: "PageUp",
  pagedown: "PageDown",
  page_down: "PageDown",
  home: "Home",
  end: "End",
  insert: "Insert",
};

/** "ctrl+s" -> "Control+s", "Return" -> "Enter". */
export function playwrightKey(chord: string): string {
  return chord
    .split("+")
    .map((k) => KEY_NAMES[k.toLowerCase()] ?? (/^f\d{1,2}$/i.test(k) ? k.toUpperCase() : k))
    .join("+");
}

function parseModifiers(mods: unknown): ("Shift" | "Control" | "Alt" | "Meta")[] {
  if (!mods) return [];
  return String(mods)
    .split("+")
    .map((m) => KEY_NAMES[m.toLowerCase().trim()])
    .filter((m): m is "Shift" | "Control" | "Alt" | "Meta" => m === "Shift" || m === "Control" || m === "Alt" || m === "Meta");
}

async function withModifiers(page: Page, mods: string[], fn: () => Promise<void>) {
  for (const m of mods) await page.keyboard.down(m);
  try {
    await fn();
  } finally {
    for (const m of [...mods].reverse()) await page.keyboard.up(m);
  }
}

/** Gives a click or key press a moment to start a navigation. */
async function settle(page: Page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(100);
}

/** Tab titles and URLs come from pages: no control characters, bounded length. */
function clean(s: string): string {
  let out = "";
  for (const ch of s.slice(0, 4096)) {
    const c = ch.codePointAt(0) ?? 0;
    out += c < 32 || c === 127 || c === 0x2028 || c === 0x2029 ? " " : ch;
  }
  return out;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function fail(text: string): BrowserOutcome {
  return { isError: true, content: [{ type: "text", text }] };
}
