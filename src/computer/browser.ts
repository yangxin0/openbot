// Browser use: runs a bot's browser actions (each one action of its script, src/server/agent/browser-script.ts)
// against a real browser through Playwright.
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

import { randomUUID } from "node:crypto";
import { readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { chmod, mkdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  type BrowserContext,
  type CDPSession,
  chromium,
  type Dialog,
  type Download,
  type Frame,
  type Locator,
  type Page,
} from "playwright-core";
import { type BrowserWhy, cleanLabel, ownRefOf, snapshotLine } from "../shared/browser-steps.ts";
import type {
  BrowserCapability,
  BrowserMeta,
  BrowserStateBlock,
  BrowserStateChange,
  BrowserTab,
  PageDialog,
  ToolResultContent,
} from "../shared/protocol.ts";
import { BROWSER_AIMED } from "../shared/toolsets.ts";
import { freePath, MAX_DOWNLOAD_BYTES, MAX_DOWNLOADS, MAX_DOWNLOADS_AT_ONCE, reportedUrl, safeName, uploadPaths } from "./browser-files.ts";
import { checkOf, humanChecks, waitsForPerson } from "./human-check.ts";
import { placeLines, placeWords, rankedSnapshot, refsOf, unquoted } from "./page-snapshot.ts";
import { endPasskeyPrompts } from "./passkeys.ts";

/**
 * A bot's page: a size sites are made for, the same for every bot and for whoever watches (the
 * canvas's "Watching a bot work" board). At 1280 × 800 a site made for a wider screen was cut off.
 */
export const VIEWPORT = { width: 1440, height: 900 };

/**
 * The picture of its page a bot is shown, and what the positions it points at count in: the
 * page's shape, small enough for every model to take whole. A model given a bigger picture
 * makes it smaller itself, and then points beside what it means.
 */
export const PICTURE = { width: 1280, height: 800 };
/** The JPEG quality of a bot's pictures: small text stays readable. */
const PICTURE_QUALITY = 80;

/**
 * The screen a bot's pages see: a common size, less the bar its system keeps (the menu bar on a Mac, the
 * taskbar on Windows, the top bar on Linux), as a real computer's. Chrome's own headless screen, never a faked
 * one: Chrome's page-size emulation makes the screen the page's size with nothing taken from it, which pages
 * read as headless (CreepJS, measured on a Mac, Windows and Linux).
 */
const SCREEN_INFO = `{0,0 1920x1080 ${
  process.platform === "darwin" ? "workAreaTop=25" : process.platform === "win32" ? "workAreaBottom=48" : "workAreaTop=32"
}}`;

/** A length in the picture a bot is shown, as a length on its page. */
const onPage = (v: unknown) => (num(v) * VIEWPORT.width) / PICTURE.width;
const MAX_TEXT = 50_000;
/** How long a click or a hover may wait for its element before it counts as out of reach (a fading cover is waited out). */
const REACH_MS = 2500;
/** Words longer than this are a whole part of a page, not a control's label: a click aims at the element's middle. */
const MAX_AIM_WORDS = 80;
const IDLE_MS = 30 * 60 * 1000;
/** How long a browser may take to answer "are you there" before it counts as gone. */
const ANSWER_MS = 3000;
/** How long an action may go on after a dialog opened (it may not be the action's own). */
const DIALOG_GRACE_MS = 300;
/** How long a page may take to say its title. */
const TITLE_MS = 1000;
const MAX_DIALOG_TEXT = 2000;
/** Changes of tabs that come together are told together. */
const TABS_MS = 150;
/** How often a check that a person is there is looked at again (it may have been done). */
const CHECK_AGAIN_MS = 3000;
/** How often Chrome is asked for its tabs' titles. */
const TITLES_MS = 1000;
/** Chrome's own setting for video it sends: no waiting at the receiver before a picture is shown. */
const SHOW_AT_ONCE = "WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/";
const MAX_TAB_TITLE = 200;
const MAX_TAB_URL = 2000;
/** A download that ends this soon after the action that began it is reported with it. */
const DOWNLOAD_GRACE_MS = 1500;
// Chrome refuses to start sandboxed only as root.
const SANDBOX = process.getuid?.() !== 0;

const DISABLED_MEMBERS = new Set(["javascript_exec", "read_console", "read_network"]);

/** What works while a page stands still or is stuck: everything else asks the page. */
const DESPITE_DIALOG = new Set(["navigate", "new_tab", "list_tabs", "switch_tab", "close_tab", "wait", "dialog", "restart", "describe"]);

/** Looks: they change nothing, so one that got no answer is tried once more. */
const READS = new Set(["screenshot", "zoom", "read_page", "find", "get_page_text", "list_tabs", "wait_for", "describe"]);

/** How long an action may take before the bot is told, in milliseconds. */
function budget(member: string, a: Record<string, any>): number {
  switch (member) {
    case "screenshot": // the first picture of a headless Chrome can take 10 to 20 seconds on macOS
    case "zoom":
      return 30_000;
    case "navigate":
    case "file_upload":
      return 45_000;
    case "wait":
    case "wait_for":
      return 10_000 + Math.max(0, Math.min(30, Number(a.duration ?? 1))) * 1000;
    case "type":
      return 20_000 + Math.min(40_000, String(a.text ?? "").length * 5);
    default:
      return 20_000;
  }
}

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
  meta?: { url?: string; title?: string; browser?: BrowserMeta };
}

interface Session {
  botId: string;
  context: BrowserContext;
  /** The bot's profile folder, and the browser process that holds it (null if unknown). */
  profile: string;
  pid: number | null;
  tabs: Map<string, Page>;
  ids: Map<Page, string>;
  /**
   * A page of OpenBot's own in this browser is opened at an address only OpenBot knows, so it
   * is known the moment it appears and is never one of the bot's tabs (`ownPage`).
   */
  ownMark: string;
  ownCame: ((page: Page) => void) | null;
  active: string | null;
  nextTab: number;
  /** Tabs opened since the last result (reported as tab_opened). */
  opened: string[];
  /** The checks that a person is there the bot was told about, by tab, page and kind. */
  toldChecks: Set<string>;
  /** What pages ask now (alert, confirm, prompt, leaving): it stays until someone answers. */
  dialogs: Map<Page, OpenDialog>;
  /** Told when a page opens a dialog. */
  onDialog: Set<() => void>;
  /** Pages the bot is leaving itself: their "leave this page?" is answered by that. */
  leaving: Set<Page>;
  /** Pages where an action was given up: whether it happened is not known. */
  uncertain: Map<Page, { member: string; acted: boolean; late: boolean }>;
  /** Pages that crashed, and those that wait for a person to show they are one. */
  crashed: Set<Page>;
  checks: Set<Page>;
  /** While the owner has this browser: the tabs as they were, to tell the bot what changed. */
  held: Map<string, { title: string; url: string; active: boolean }> | null;
  tabsTimer: ReturnType<typeof setTimeout> | null;
  tabsTold: string;
  /** Each tab's own DevTools session, and its name in Chrome. */
  cdp: Map<Page, CDPSession>;
  targets: Map<Page, string>;
  /** What the bot hears with its next result. */
  notes: string[];
  titles: WeakMap<Page, string>;
  /**
   * Each page's elements by ref, as its last whole snapshot named them. Playwright finds `aria-ref=` only in a
   * frame's last snapshot (any snapshot, also of one element, replaces it), so this is what a ref will hit.
   */
  labels: WeakMap<Page, Map<string, { role: string; name?: string }>>;
  /** When each tab's own DevTools session is set up. */
  ready: WeakMap<Page, Promise<void>>;
  headless: boolean;
  /** The bot's working folder: downloads/ and uploads/ are in it. */
  workspace: string;
  downloads: { active: Map<Download, { page: Page; done: Promise<void>; tooLarge?: boolean }>; count: number };
  /** Downloads to report (started, completed, failed), each once. */
  changes: Exclude<BrowserStateChange, { type: "tab_opened" }>[];
  /** The bot is giving a page files right now: its file dialog is not news. */
  uploading: boolean;
  lastUsed: number;
}

interface OpenDialog {
  dialog: Dialog;
  info: PageDialog;
  /** The bot was told about it. */
  told: boolean;
}

/** What an action came to, before the notes and the list of tabs are added. */
interface Piece {
  text?: string;
  image?: Extract<ToolResultContent, { type: "image" }>;
  isError?: boolean;
  /** Why it could not reach its element. */
  why?: BrowserWhy;
  /** wait_for: whether the text showed. */
  seen?: boolean;
  /** describe: what a page asks. */
  asks?: string;
  /** describe: a look for an approval card, which takes nothing the bot was not told yet. */
  quiet?: true;
  /** The element it was done on, as the page names it. */
  target?: { role: string; name?: string };
  /** A dialog: what it had asked. */
  asked?: string;
  /** "only": a result about tabs, which holds nothing but their list; "none": no list. */
  tabs?: "only" | "none";
  /** The tab this call opened. */
  opened?: string;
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
  /** The calls of each bot, one after another. */
  private turns = new Map<string, Promise<void>>();
  private sweeper: ReturnType<typeof setInterval>;
  /** Told when the tabs of a bot's browser change (null: the browser is not open). */
  onTabs: ((botId: string, tabs: BrowserTab[] | null) => void) | null = null;
  /** The size of a window whose page is 1440 × 900, as the last one fitted had it: browsers start with it (fitWindow). */
  private frame = { ...VIEWPORT };

  /** headless: false opens a visible window for each bot (computer config `browser.headless`). */
  constructor(
    private cap: BrowserCapability | null,
    private home: string,
    private opts: {
      headless?: boolean;
      answerMs?: number;
      maxDownloadBytes?: number;
      budgetMs?: number;
      /** A view's video may also go by this computer's loopback address (tests on a machine without a network). */
      loopback?: boolean;
    } = {},
  ) {
    this.sweeper = setInterval(() => this.closeIdle(), 60_000);
    this.sweeper.unref?.();
  }

  async exec(
    botId: string,
    member: string,
    args: Record<string, any>,
    signal?: AbortSignal,
    workspace = join(this.home, "files", botId.replace(/[^\w-]/g, "_")),
    /** Allowed for this site only: on a page of any other, nothing is done. */
    site?: string,
  ): Promise<BrowserOutcome> {
    if (!this.cap) return fail("This computer has no browser. Install Google Chrome, Microsoft Edge or Chromium.");
    if (DISABLED_MEMBERS.has(member)) return fail(`${member} is turned off on this computer.`);
    // One call at a time: two at once on one page would each act on what the other changed.
    const before = this.turns.get(botId) ?? Promise.resolve();
    let done = () => {};
    const mine = new Promise<void>((resolve) => {
      done = resolve;
    });
    this.turns.set(
      botId,
      before.then(() => mine),
    );
    const stopped = aborted(signal);
    try {
      if ((await Promise.race([before, stopped.happened])) === "stopped" || signal?.aborted) {
        // Its turn never came; whoever waits after it still waits for the one before.
        void before.then(done);
        return fail("Cancelled before it began.");
      }
      return await this.turn(botId, member, args, workspace, stopped.happened, site);
    } finally {
      stopped.forget();
      void before.then(done);
    }
  }

  private async turn(
    botId: string,
    member: string,
    args: Record<string, any>,
    workspace: string,
    stopped: Promise<"stopped">,
    site?: string,
  ): Promise<BrowserOutcome> {
    let s: Session;
    try {
      if (member === "restart") await this.end(botId);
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
    s.workspace = workspace;
    return this.attempt(botId, s, member, args, stopped, site);
  }

  /**
   * Runs one action, but never waits for a page that cannot go on: a dialog (alert, confirm,
   * prompt) stops its page, and whatever opened it only ends once the dialog is answered; and
   * each kind of action has its time. One that ran over may still have happened, so the bot is
   * told so and has to look before it acts on that page again. Only reads are tried twice.
   */
  private async attempt(
    botId: string,
    s: Session,
    member: string,
    args: Record<string, any>,
    stopped: Promise<"stopped">,
    site?: string,
  ): Promise<BrowserOutcome> {
    const on = typeof args.tab_id === "string" ? s.tabs.get(args.tab_id) : s.active ? s.tabs.get(s.active) : undefined;
    const waiting = on && s.dialogs.get(on);
    if (waiting && !DESPITE_DIALOG.has(member)) {
      waiting.told = true;
      return fail(`Not done: ${dialogText(waiting.info)} The page waits for it. Answer it first with dialog().`);
    }
    const doubt = on && s.uncertain.get(on);
    if (doubt && !DESPITE_DIALOG.has(member)) {
      if (!(await this.pageAnswers(on))) {
        return fail(
          `Not done: the page has not answered since ${doubt.member}. Navigate elsewhere, close the tab, or call restart_browser if nothing else helps.`,
        );
      }
      if (doubt.acted && !READS.has(member)) {
        return fail(
          `Not done: ${doubt.member} ran out of time before and may have happened. Look at the page first (snapshot() or screenshot()).`,
        );
      }
    }

    // Last, right before acting: the page may have gone elsewhere since this was allowed.
    const about = member === "dialog" ? this.asking(s, args.tab_id) : on;
    if (site !== undefined && about && siteOf(about.url()) !== site) {
      const refused = fail(
        `Not done: this was allowed on ${site}, but ${s.ids.get(about)} is on ${siteOf(about.url()) || "another page"} now. ` +
          "Look at the page first; if you still want to act there, try again and your user is asked about that site.",
      );
      // The server learns where the bot is, so that the next decision is about that.
      return { ...refused, meta: this.meta(s) };
    }

    const fetched = s.downloads.count;
    let heard = () => {};
    const opened = new Promise<"dialog">((resolve) => {
      heard = () => resolve("dialog");
      s.onDialog.add(heard);
    });
    const ms = this.opts.budgetMs ?? budget(member, args);
    /** One try: what it came to, or why it was not waited for any longer. */
    const attempt = async (): Promise<Piece | "dialog" | "late" | "stopped"> => {
      const work = this.run(s, member, args).catch(
        (err): Piece => ({
          isError: true,
          text: `Error: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
          ...(err instanceof Unreachable ? { why: err.why } : {}),
        }),
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), ms);
      });
      try {
        const first = await Promise.race([work, opened, late, stopped]);
        if (first !== "dialog") return first;
        return await Promise.race([work, stopped, Bun.sleep(DIALOG_GRACE_MS).then(() => "dialog" as const)]);
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      let piece = await attempt();
      if (piece === "late" && READS.has(member)) {
        // A look changes nothing, so it may be tried again; not in a browser that is gone.
        if (!(await this.answers(s))) {
          this.drop(botId, s, true);
          return fail("The browser stopped answering and was ended; the pages it had open are gone. Navigate again.");
        }
        piece = await attempt();
      }
      // The action did what it could; the rest of it waits behind the dialog.
      if (piece === "dialog") piece = { text: `${member} made the page ask something.` };
      if (piece === "late" || piece === "stopped") {
        const acted = !READS.has(member) && member !== "wait";
        if (on && !on.isClosed()) s.uncertain.set(on, { member, acted, late: piece === "late" });
        const why =
          piece === "stopped" ? "was cancelled" : `did not finish within ${Math.round(ms / 100) / 10} seconds${acted ? "" : ", twice"}`;
        return fail(
          acted
            ? `${member} ${why}. It may have happened: look at the page before you do anything else.`
            : `${member} ${why}. The page may be stuck: navigate elsewhere, close the tab, or call restart_browser if nothing else helps.`,
        );
      }
      // A look that worked settles what may have happened; so does leaving the page.
      if (on && !piece.isError && (READS.has(member) || member === "navigate") && member !== "list_tabs") s.uncertain.delete(on);
      // A small file is there at once: told with the action that fetched it.
      if (s.downloads.count > fetched && s.downloads.active.size > 0) {
        const all = Promise.all([...s.downloads.active.values()].map((d) => d.done));
        await Promise.race([all, Bun.sleep(DOWNLOAD_GRACE_MS)]);
      }
      return await this.finish(s, piece);
    } finally {
      s.onDialog.delete(heard);
      this.tabsChanged(botId, s);
    }
  }

  /** Whether a page still runs its scripts. */
  private pageAnswers(page: Page): Promise<boolean> {
    const late = Bun.sleep(this.opts.answerMs ?? ANSWER_MS).then(() => false);
    return Promise.race([page.evaluate(() => true).catch(() => false), late]);
  }

  /** Ends a bot's browser, properly if it still can, so that its sign-ins are kept. */
  private async end(botId: string) {
    const s = this.sessions.get(botId);
    if (!s) return;
    this.sessions.delete(botId);
    const closed = s.context.close().then(
      () => true,
      () => false,
    );
    if (await Promise.race([closed, Bun.sleep(3000).then(() => false)])) return;
    this.drop(botId, s, true);
  }

  /** What an action came to, with what else the bot should know and the tabs. */
  private async finish(s: Session, piece: Piece): Promise<BrowserOutcome> {
    if (piece.tabs === "only") {
      const block = await this.state(s);
      if (piece.opened) {
        block.state_changes = (block.state_changes ?? []).filter((c) => c.type !== "tab_opened" || c.tab_id !== piece.opened);
        block.state_changes.push({ type: "tab_opened", tab_id: piece.opened });
      }
      return { isError: false, content: [block], meta: this.meta(s) };
    }
    // A look for an approval card tells the bot nothing: what it was not told yet waits for its next action.
    const check = piece.isError || piece.quiet ? "" : await this.checkNote(s);
    const browser: BrowserMeta = {
      ...(piece.why ? { why: piece.why } : {}),
      ...(piece.seen !== undefined ? { seen: piece.seen } : {}),
      ...(piece.target ? { target: piece.target } : {}),
      ...(piece.asked ? { asked: piece.asked } : {}),
      ...(piece.quiet ? {} : this.takeNotes(s, check)),
      ...(piece.asks ? { asks: piece.asks } : {}),
    };
    const meta = { ...this.meta(s), ...(Object.keys(browser).length ? { browser } : {}) };
    if (piece.isError) return { isError: true, content: [{ type: "text", text: piece.text ?? "" }], meta };
    return {
      isError: false,
      content: [
        ...(piece.text ? [{ type: "text" as const, text: piece.text }] : []),
        ...(piece.image ? [piece.image] : []),
        ...(piece.tabs === "none" ? [] : [await this.state(s)]),
      ],
      meta,
    };
  }

  /** What the bot was not told yet: what happened meanwhile, and a page that asks (the first one not told). */
  private takeNotes(s: Session, check: string): Pick<BrowserMeta, "notes" | "asks"> {
    const notes = [...s.notes.splice(0), ...(check ? [check] : [])];
    let asks: string | undefined;
    for (const [page, d] of s.dialogs) {
      if (d.told) continue;
      d.told = true;
      const where = s.ids.get(page);
      const said = `${where && where !== s.active ? `In ${where}: ` : ""}${dialogText(d.info)}`;
      if (asks === undefined) asks = said;
      else notes.push(`${said} The page waits for it.`);
    }
    return { ...(notes.length ? { notes } : {}), ...(asks !== undefined ? { asks } : {}) };
  }

  /** A page opened a dialog: it stays open until the bot or its owner answers it. */
  private dialogOpened(s: Session, dialog: Dialog) {
    const page = dialog.page();
    const type = dialog.type() as PageDialog["type"];
    if (!page || (type === "beforeunload" && s.leaving.has(page))) {
      // The bot is leaving the page itself: that is the answer.
      void dialog.accept().catch(() => {});
      if (page) s.notes.push("The page asked whether to leave it; you did, so changes not saved there are gone.");
      return;
    }
    const info: PageDialog = { type, message: clean(dialog.message()).slice(0, MAX_DIALOG_TEXT) };
    if (type === "prompt") info.value = clean(dialog.defaultValue()).slice(0, MAX_DIALOG_TEXT);
    const site = siteOf(page.url());
    if (site) info.site = site;
    s.dialogs.set(page, { dialog, info, told: false });
    for (const tell of s.onDialog) tell();
    this.tabsChanged(s.botId, s);
  }

  /** What a tab (the one the bot is on, unless named) asks now, or null (live view). */
  dialogOf(botId: string, tab?: string): PageDialog | null {
    const page = this.pageOf(botId, tab);
    return (page && this.sessions.get(botId)?.dialogs.get(page)?.info) ?? null;
  }

  /** The owner, in control, answers what the page asks; the bot hears of it. */
  async answerDialog(botId: string, accept: boolean, text?: string, tab?: string) {
    const s = this.sessions.get(botId);
    const page = this.pageOf(botId, tab);
    const open = page ? s?.dialogs.get(page) : undefined;
    if (!s || !page || !open) return;
    s.dialogs.delete(page);
    this.tabsChanged(botId, s);
    await (accept ? open.dialog.accept(open.info.type === "prompt" ? (text ?? "") : undefined) : open.dialog.dismiss());
    s.notes.push(`Your user answered what the page asked (${JSON.stringify(open.info.message)}): ${accept ? "OK" : "Cancel"}.`);
  }

  /** The tab a bot looks at now, or null when its browser is not open (live view). */
  activePage(botId: string): Page | null {
    return this.pageOf(botId);
  }

  /** A tab by its id (the one the bot is on, unless named), or null when it is not open. */
  pageOf(botId: string, tab?: string): Page | null {
    const s = this.sessions.get(botId);
    const id = tab ?? s?.active;
    const page = id ? s?.tabs.get(id) : undefined;
    if (s) s.lastUsed = Date.now(); // someone watching keeps it open
    return page ?? null;
  }

  /** Whether a bot's browser is open right now. */
  isOpen(botId: string): boolean {
    return this.sessions.has(botId);
  }

  /**
   * A page of OpenBot's own in a bot's browser, or null when that browser is not open. It is
   * no tab: the bot cannot reach it, it is in no list, and nothing ever counts it. It starts
   * empty; whoever asked for it decides what it may load. It goes when the browser goes.
   */
  async ownPage(botId: string): Promise<Page | null> {
    const s = this.sessions.get(botId);
    const [cdp] = s ? s.cdp.values() : [];
    if (!s || !cdp || s.ownCame) return null;
    try {
      const came = new Promise<Page>((resolve) => {
        s.ownCame = resolve;
      });
      // In the background: in a browser with a window it would otherwise come to the front,
      // over the bot's page. (A hidden browser shows no difference, so no test can tell.)
      await cdp.send("Target.createTarget", { url: s.ownMark, background: true });
      return await Promise.race([came, Bun.sleep(this.opts.answerMs ?? ANSWER_MS).then(() => null)]);
    } catch {
      return null;
    } finally {
      s.ownCame = null;
    }
  }

  /** Every open browser's tabs, for an owner (a server that has just connected knows none). */
  allTabs(): { botId: string; tabs: BrowserTab[] }[] {
    return [...this.sessions].map(([botId, s]) => ({ botId, tabs: this.tabList(s) }));
  }

  private tabList(s: Session): BrowserTab[] {
    return [...s.tabs].map(([id, page]) => {
      const late = s.uncertain.get(page)?.late;
      const needs = s.dialogs.has(page) ? "dialog" : s.crashed.has(page) || late ? "stopped" : s.checks.has(page) ? "check" : null;
      return {
        id,
        title: clean(s.titles.get(page) ?? "").slice(0, MAX_TAB_TITLE),
        url: clean(page.url()).slice(0, MAX_TAB_URL),
        ...(id === s.active ? { active: true } : {}),
        ...(needs ? { needs } : {}),
      };
    });
  }

  private tabsChanged(botId: string, s: Session) {
    if (!this.onTabs) return;
    s.tabsTimer ??= setTimeout(() => {
      s.tabsTimer = null;
      if (this.sessions.get(botId) !== s) return;
      const tabs = this.tabList(s);
      const told = JSON.stringify(tabs);
      if (told === s.tabsTold) return;
      s.tabsTold = told;
      this.onTabs?.(botId, tabs);
    }, TABS_MS);
  }

  /** A check that a person is there showed on a page, or may have been done. */
  private async lookForCheck(s: Session, page: Page) {
    if (page.isClosed() || s.dialogs.has(page)) return;
    const waits = await waitsForPerson(page);
    const before = s.checks.has(page);
    if (waits) s.checks.add(page);
    else s.checks.delete(page);
    if (waits !== before) this.tabsChanged(s.botId, s);
    // It may be done any time: looked at again until it is.
    if (waits) setTimeout(() => void this.lookForCheck(s, page).catch(() => {}), CHECK_AGAIN_MS).unref?.();
  }

  // ---------- the owner's hands on it (live view, in control) ----------

  /** The owner took a bot's browser or gave it back; giving it back tells the bot what changed. */
  control(botId: string, on: boolean) {
    const s = this.sessions.get(botId);
    if (!s) return;
    if (on) {
      s.held ??= new Map(this.tabList(s).map((t) => [t.id, { title: t.title, url: t.url, active: t.active === true }]));
      return;
    }
    const before = s.held;
    s.held = null;
    if (!before) return;
    const now = this.tabList(s);
    const changes: string[] = [];
    for (const t of now) {
      const old = before.get(t.id);
      if (!old) changes.push(`they opened ${t.id} (${t.url})`);
      else if (old.url !== t.url) changes.push(`${t.id} now shows ${t.url}`);
    }
    let lost = false;
    for (const [id, old] of before) {
      if (now.some((t) => t.id === id)) continue;
      changes.push(`they closed ${id} (${old.title || old.url})`);
      lost ||= old.active;
    }
    if (lost) changes.push(`the tab you were on is gone, you are on ${s.active ?? "none"} now`);
    if (changes.length) s.notes.push(`Your user used your browser: ${changes.join("; ")}.`);
  }

  /** The owner's tab actions; only while in control (the server checks). */
  async ownerTab(botId: string, action: "new" | "close" | "go", o: { tab?: string; url?: string }) {
    const s = this.sessions.get(botId);
    if (!s) return;
    if (action === "new") {
      this.register(s, await s.context.newPage(), false);
    } else if (action === "close") {
      const page = o.tab ? s.tabs.get(o.tab) : undefined;
      if (!page) return;
      // A browser without a tab ends; the bot keeps an empty one.
      if (s.tabs.size === 1) this.register(s, await s.context.newPage(), false);
      await page.close();
    } else {
      const page = this.pageOf(botId, o.tab);
      if (!page) return;
      // Checked before the page is marked as being left: a refused address leaves nothing behind.
      const url = checkUrl(o.url ?? "");
      s.leaving.add(page);
      await page
        .goto(url, { waitUntil: "commit", timeout: 30_000 })
        .catch(() => {}) // what went wrong is on the page
        .finally(() => s.leaving.delete(page));
    }
    this.tabsChanged(botId, s);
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
      const launch = (identity: Identity | null) =>
        chromium.launchPersistentContext(profile, {
          executablePath: this.cap!.executable,
          headless,
          // No page size faked: a window the page's size plus the browser's own frame (fitWindow).
          viewport: null,
          // Playwright hides scrollbars in headless; a page measures that. Chrome draws them, as with a window.
          ignoreDefaultArgs: ["--hide-scrollbars"],
          // Playwright turns Chrome's sandbox off unless asked: pages from anywhere would
          // run in an unsandboxed renderer.
          chromiumSandbox: SANDBOX,
          args: [
            "--no-first-run",
            "--no-default-browser-check",
            // Without this Chrome tells every page that a program drives it (navigator.webdriver).
            "--disable-blink-features=AutomationControlled",
            // The user agent everywhere at once: pages, frames, workers and service workers.
            ...(identity ? [`--user-agent=${identity.userAgent}`] : []),
            `--screen-info=${SCREEN_INFO}`,
            `--window-size=${this.frame.width},${this.frame.height}`,
            // Video this browser sends (its own pages, for whoever watches the bot: browser-video.ts)
            // says that it is to be shown as it arrives. Without it the viewer's browser holds every
            // picture back to smooth them: measured, 130 ms from a click to the changed picture
            // instead of 33.
            `--force-fieldtrials=${SHOW_AT_ONCE}`,
            ...(this.opts.loopback ? ["--allow-loopback-in-peer-connection"] : []),
          ],
        });
      const known = headless ? this.savedIdentity() : null;
      let context = await launch(known);
      // Learned (in a tab of this very browser) before the bot's tabs are counted.
      const identity = headless ? await this.identityOf(context, known).catch(() => null) : null;
      if (identity && identity !== known) {
        // Learned just now: workers this browser began meanwhile said "Headless". Started again, all of it
        // says the identity from the start. Once for a browser, and once after each update.
        await context.close();
        context = await launch(identity);
      }
      const s: Session = {
        botId,
        context,
        profile,
        pid: holderOf(profile),
        tabs: new Map(),
        ids: new Map(),
        ownMark: `about:blank#${randomUUID()}`,
        ownCame: null,
        active: null,
        nextTab: 1,
        opened: [],
        toldChecks: new Set(),
        dialogs: new Map(),
        onDialog: new Set(),
        leaving: new Set(),
        uncertain: new Map(),
        crashed: new Set(),
        checks: new Set(),
        held: null,
        tabsTimer: null,
        tabsTold: "",
        cdp: new Map(),
        targets: new Map(),
        notes: [],
        titles: new WeakMap(),
        labels: new WeakMap(),
        ready: new WeakMap(),
        headless,
        workspace: "",
        downloads: { active: new Map(), count: 0 },
        changes: [],
        uploading: false,
        lastUsed: Date.now(),
      };
      // Without this, Playwright cancels every dialog at once: a page's confirm() said "no"
      // and nobody knew that it had asked.
      context.on("dialog", (dialog) => this.dialogOpened(s, dialog));
      for (const page of context.pages()) this.register(s, page, false);
      context.on("page", (page) => {
        // Ours, not a tab: no site can open a page at that address, because none knows it.
        if (page.url() === s.ownMark && s.ownCame) return s.ownCame(page);
        this.register(s, page, true);
      });
      context.on("close", () => {
        if (this.sessions.get(botId) === s) this.sessions.delete(botId);
        // Not when another browser of this bot took its place.
        if (!this.sessions.has(botId)) this.onTabs?.(botId, null);
      });
      if (identity) await this.present(context, identity);
      if (s.tabs.size === 0) this.register(s, await context.newPage(), false);
      if (headless) await this.listsInPage(context);
      await Promise.all([...s.tabs.values()].map((page) => s.ready.get(page)));
      this.sessions.set(botId, s);
      this.tabsChanged(botId, s);
      const titles = setInterval(() => {
        if (this.onTabs) void this.readTitles(s).catch(() => {});
      }, TITLES_MS);
      titles.unref?.();
      context.on("close", () => clearInterval(titles));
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
    const changed = () => this.tabsChanged(s.botId, s);
    changed();
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) {
        s.crashed.delete(page);
        s.checks.delete(page);
        changed();
      } else if (checkOf(frame.url())) setTimeout(() => void this.lookForCheck(s, page).catch(() => {}), 1000).unref?.();
    });
    // A dialog ends with the page that asked; nothing says so, but a page that answers has none.
    page.on("framenavigated", (frame) => {
      const open = frame === page.mainFrame() ? s.dialogs.get(page) : undefined;
      if (!open) return;
      const answers = Promise.race([page.evaluate(() => true).catch(() => true), Bun.sleep(TITLE_MS).then(() => false)]);
      void answers.then((gone) => {
        if (!gone || s.dialogs.get(page) !== open) return;
        s.dialogs.delete(page);
        s.notes.push(`What the page asked (${JSON.stringify(open.info.message)}) ended unanswered: the page changed.`);
      });
    });
    page.on("crash", () => {
      s.dialogs.delete(page);
      s.crashed.add(page);
      changed();
    });
    page.on("download", (download) => void this.downloaded(s, page, download));
    s.ready.set(
      page,
      this.prepare(s, page, opened).catch(() => {}),
    );
    page.on("filechooser", (chooser) => {
      if (s.uploading) return;
      s.notes.push(`The page asks for ${chooser.isMultiple() ? "files" : "a file"}. Give it with upload() on the element you used.`);
    });
    page.on("close", () => {
      s.dialogs.delete(page);
      s.uncertain.delete(page);
      s.crashed.delete(page);
      s.checks.delete(page);
      s.cdp.delete(page);
      s.targets.delete(page);
      s.tabs.delete(id);
      s.ids.delete(page);
      if (s.active === id) s.active = [...s.tabs.keys()].at(-1) ?? null;
      changed();
    });
  }

  /** A site sends a file: it is saved in the bot's downloads folder, within limits, and reported. */
  private async downloaded(s: Session, page: Page, download: Download) {
    const id = `dl-${++s.downloads.count}`;
    const url = clean(reportedUrl(download.url()));
    const failed = (error: string) => void s.changes.push({ type: "download_failed", download_id: id, url, error });
    if (s.downloads.active.size >= MAX_DOWNLOADS_AT_ONCE || s.downloads.count > MAX_DOWNLOADS) {
      await download.cancel().catch(() => {});
      return failed("too many downloads");
    }
    s.changes.push({ type: "download_started", download_id: id, url });
    const entry: { page: Page; done: Promise<void>; tooLarge?: boolean } = { page, done: Promise.resolve() };
    entry.done = (async () => {
      try {
        const size = (await stat(await download.path())).size;
        if (entry.tooLarge || size > this.maxDownload) return failed("too large");
        const folder = join(s.workspace, "downloads");
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const path = freePath(folder, safeName(download.suggestedFilename()));
        await download.saveAs(path);
        await chmod(path, 0o600).catch(() => {}); // never ready to run
        s.changes.push({ type: "download_completed", download_id: id, url, path: clean(path), size_bytes: size });
      } catch {
        failed(entry.tooLarge ? "too large" : "interrupted or canceled");
      } finally {
        s.downloads.active.delete(download);
        void download.delete().catch(() => {});
      }
    })();
    s.downloads.active.set(download, entry);
  }

  private get maxDownload() {
    return this.opts.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES;
  }

  /** A tab's own DevTools session, kept for as long as the tab: passkey prompts end, downloads are measured. */
  private async prepare(s: Session, page: Page, opened: boolean) {
    const cdp = await s.context.newCDPSession(page);
    // With a window, Chrome can show its sheet.
    if (s.headless) await endPasskeyPrompts(cdp).catch(() => {});
    s.cdp.set(page, cdp);
    const targetId = (await cdp.send("Target.getTargetInfo")).targetInfo.targetId;
    s.targets.set(page, targetId);
    // Fitted when it opens, and again whenever its page changes size (a site resizes the popup it opened).
    let fitting = Promise.resolve();
    const fit = (learn = false) => (fitting = fitting.then(() => this.fitWindow(cdp, targetId, learn)).catch(() => {}));
    cdp.on("Page.frameResized", () => void fit());
    await fit(!opened);
    await this.watchSizes(s, page, cdp);
  }

  /**
   * Sizes a tab's window so that its page is 1440 × 900 with the frame Chrome draws around it (headless
   * draws one too, as large as on its system, smaller for a popup). Nothing fakes the page's size: Chrome's
   * emulation would fake the screen as well. The page's size is read in a world of OpenBot's own, where no
   * page script reaches.
   */
  private async fitWindow(cdp: CDPSession, targetId: string, learn: boolean) {
    const { windowId, bounds } = await cdp.send("Browser.getWindowForTarget", { targetId });
    // A tab's main frame has the tab's id.
    const world = await cdp.send("Page.createIsolatedWorld", { frameId: targetId, worldName: "openbot-size" });
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: "[innerWidth, innerHeight]",
      contextId: world.executionContextId,
      returnByValue: true,
    });
    const [width, height] = result.value as [number, number];
    if (width === VIEWPORT.width && height === VIEWPORT.height) return;
    if (bounds.windowState && bounds.windowState !== "normal") return;
    const frame = { width: (bounds.width ?? 0) + VIEWPORT.width - width, height: (bounds.height ?? 0) + VIEWPORT.height - height };
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: frame });
    // A first tab's window is what browsers start with; a popup's frame is smaller.
    if (learn) this.frame = frame;
  }

  /**
   * The tabs' titles as Chrome itself has them: also of a page that is stuck or asks something.
   * Asked for, because its event for changes leaves some out.
   */
  private async readTitles(s: Session) {
    const [cdp] = s.cdp.values();
    if (!cdp) return;
    const { targetInfos } = await cdp.send("Target.getTargets");
    let news = false;
    for (const [page, id] of s.targets) {
      const raw = targetInfos.find((t) => t.targetId === id)?.title;
      // Chrome calls a page without a title by its address.
      const title = raw && !namedByAddress(raw, page.url()) ? raw : "";
      if (raw === undefined || (s.titles.get(page) ?? "") === title) continue;
      s.titles.set(page, title);
      news = true;
    }
    if (news) this.tabsChanged(s.botId, s);
  }

  /** Ends a download that grows (or says it will grow) over the limit. */
  private async watchSizes(s: Session, page: Page, cdp: CDPSession) {
    const urls = new Map<string, string>();
    cdp.on("Page.downloadWillBegin", (e) => urls.set(e.guid, e.url));
    cdp.on("Page.downloadProgress", (e) => {
      if (e.receivedBytes <= this.maxDownload && e.totalBytes <= this.maxDownload) return;
      for (const [download, d] of s.downloads.active) {
        if (d.page !== page || download.url() !== urls.get(e.guid) || d.tooLarge) continue;
        d.tooLarge = true;
        void download.cancel().catch(() => {});
      }
    });
    await cdp.send("Page.enable");
  }

  /** The page whose question an answer is for: the named tab, the one the bot is on, or the first that asks. */
  private asking(s: Session, tabId?: unknown): Page | undefined {
    if (tabId) return s.tabs.get(String(tabId));
    const active = s.active ? s.tabs.get(s.active) : undefined;
    return active && s.dialogs.has(active) ? active : [...s.dialogs.keys()][0];
  }

  private page(s: Session, tabId?: string): Page {
    const id = tabId ?? s.active;
    const page = id ? s.tabs.get(id) : undefined;
    if (!page) throw new Error(tabId ? `There is no tab ${tabId}. See tabs().` : "There is no open tab. Use newTab().");
    return page;
  }

  private async state(s: Session, withOpened = true): Promise<BrowserStateBlock> {
    const tabs = await Promise.all(
      [...s.tabs.entries()].map(async ([tab_id, page]) => ({
        tab_id,
        title: clean(await this.titleOf(s, page)),
        url: clean(page.url()),
        ...(tab_id === s.active ? { active: true } : {}),
      })),
    );
    const block: BrowserStateBlock = { type: "browser_state", tabs };
    const opened = withOpened ? s.opened.splice(0).filter((id) => s.tabs.has(id)) : [];
    // A download that began and ended since the last result is only reported as ended.
    const changes = s.changes.splice(0);
    const files = changes.filter((c, i) => !changes.slice(i + 1).some((later) => later.download_id === c.download_id));
    const all: BrowserStateChange[] = [...opened.map((tab_id) => ({ type: "tab_opened" as const, tab_id })), ...files];
    if (all.length) block.state_changes = all;
    return block;
  }

  /** A page's title; the last one known when the page does not answer (a dialog, a busy script). */
  private async titleOf(s: Session, page: Page): Promise<string> {
    const known = s.titles.get(page) ?? "";
    if (s.dialogs.has(page)) return known;
    const title = await Promise.race([page.title().catch(() => known), Bun.sleep(TITLE_MS).then(() => known)]);
    s.titles.set(page, title);
    return title;
  }

  private meta(s: Session): BrowserOutcome["meta"] {
    const page = s.active ? s.tabs.get(s.active) : undefined;
    return page ? { url: page.url() } : undefined;
  }

  /** Says, once for each page, that it shows a check that a person is there. */
  private async checkNote(s: Session): Promise<string> {
    const page = s.active ? s.tabs.get(s.active) : undefined;
    if (!page || s.dialogs.has(page)) return "";
    const where = page.url().split("#")[0];
    const fresh = (await humanChecks(page)).filter((kind) => !s.toldChecks.has(`${s.active} ${where} ${kind}`));
    for (const kind of fresh) s.toldChecks.add(`${s.active} ${where} ${kind}`);
    if (fresh.length === 0) return "";
    return `This page shows a check that a person is there (${fresh.join(", ")}). Do not try to solve it: hand it to your user with hand_over.`;
  }

  /**
   * One action. One on an element (a ref) says what that element is (what the bot is told it did, what a card
   * asked about): when the server says which was allowed (`expect`), it must be that one on the live page.
   */
  private async run(s: Session, member: string, a: Record<string, any>): Promise<Piece> {
    const ref = a.target?.type === "ref" ? a.target.ref : undefined;
    if (!BROWSER_AIMED.has(member) || ref === undefined) return this.act(s, member, a);
    const page = this.page(s, a.tab_id);
    const expect = a.expect as { role?: unknown; name?: unknown } | undefined;
    const target = expect ? await this.liveElement(s, page, ref) : await this.elementOf(s, page, ref);
    const what = (t: { role?: unknown; name?: unknown }) => `${String(t.role)}${t.name ? ` "${String(t.name)}"` : ""}`;
    if (expect && !target) {
      throw new Unreachable(
        "changed",
        `Not done: ${ref} is not the ${what(expect)} your user allowed: it changed or went. Read the page again.`,
      );
    }
    if (expect && target && (target.role !== expect.role || (target.name ?? "") !== (expect.name ?? ""))) {
      throw new Unreachable(
        "changed",
        `Not done: ${ref} is ${what(target)} now, not the ${what(expect)} your user allowed. Read the page again.`,
      );
    }
    const piece = await this.act(s, member, a);
    return target ? { ...piece, target } : piece;
  }

  /**
   * What a ref's element is on the live page: a whole snapshot is taken first. Playwright gives an element whose
   * name changed since a new ref, so an old ref then finds nothing: null, as for one that went. What did not change
   * keeps its ref.
   */
  private async liveElement(s: Session, page: Page, ref: unknown): Promise<{ role: string; name?: string } | null> {
    this.snapshotTaken(s, page, await page.ariaSnapshot({ mode: "ai" }));
    return this.elementOf(s, page, ref);
  }

  /** What a ref's element is, as the page's last whole snapshot named it; null when it is not on the page. */
  private async elementOf(s: Session, page: Page, ref: unknown): Promise<{ role: string; name?: string } | null> {
    const label = s.labels.get(page)?.get(String(ref));
    if (
      !label ||
      (await this.locate(page, ref)
        .count()
        .catch(() => 0)) !== 1
    )
      return null;
    return label;
  }

  /**
   * Takes a whole snapshot's names of its refs: what `aria-ref=` finds from now on. Only a line's own ref names it
   * (`snapshotLine`); a ref read twice names nothing.
   */
  private snapshotTaken(s: Session, page: Page, raw: string) {
    const labels = new Map<string, { role: string; name?: string }>();
    const twice = new Set<string>();
    for (const line of raw.split("\n").map(unquoted)) {
      const head = /^\s*-/.test(line) ? snapshotLine(line) : null;
      const ref = head && /\[ref=(f\d+e\d+|e\d+)\]/.exec(head.attrs)?.[1];
      if (!head || !ref) continue;
      let name = head.name;
      try {
        name = name === undefined ? undefined : JSON.parse(`"${name}"`);
      } catch {}
      const label = name ? cleanLabel(name) : "";
      const key = `ref_${ref.replace(/^e/, "")}`;
      if (labels.has(key)) twice.add(key);
      labels.set(key, { role: head.role, ...(label ? { name: label } : {}) });
    }
    for (const key of twice) labels.delete(key);
    s.labels.set(page, labels);
  }

  private async act(s: Session, member: string, a: Record<string, any>): Promise<Piece> {
    switch (member) {
      case "navigate": {
        const page = this.page(s, a.tab_id);
        const url = String(a.url ?? "").trim();
        const target = ["back", "forward", "reload"].includes(url) ? null : checkUrl(url);
        s.leaving.add(page);
        const before = s.downloads.count;
        try {
          if (url === "back") await page.goBack({ timeout: 30_000 });
          else if (url === "forward") await page.goForward({ timeout: 30_000 });
          else if (url === "reload") await page.reload({ timeout: 30_000 });
          else if (target) await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30_000 });
        } catch (err) {
          // Not a page but a file: nothing to show, and no failure either.
          if (/Download is starting|ERR_ABORTED/.test(String(err))) {
            for (let i = 0; i < 20 && s.downloads.count === before; i++) await Bun.sleep(50);
          }
          if (s.downloads.count === before) throw err;
          return { text: "That address is a file: it is being downloaded, and the page did not change." };
        } finally {
          s.leaving.delete(page);
        }
        // A redirect could lead to a scheme we refuse.
        if (!/^(https?:|about:blank)/.test(page.url())) {
          await page.goto("about:blank");
          return { isError: true, text: "The page redirected to a URL scheme that is not allowed." };
        }
        return { text: `Navigated to ${clean(page.url())}` };
      }
      case "screenshot": {
        const page = this.page(s, a.tab_id);
        const data = await this.picture(s, page);
        return { text: `Screenshot of ${s.ids.get(page)}`, image: { type: "image", mediaType: "image/jpeg", data } };
      }
      case "zoom": {
        const page = this.page(s, a.tab_id);
        // A part of what the bot was shown, in the picture's positions.
        const [x0, y0, x1, y1] = (a.region ?? []).map(onPage);
        const data = await this.picture(s, page, { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) });
        return { image: { type: "image", mediaType: "image/jpeg", data }, tabs: "none" };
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
        if (t?.type === "ref") await this.reach(page, t.ref, "click", { button, clickCount, modifiers });
        else {
          await withModifiers(page, modifiers, () => page.mouse.click(onPage(t?.x), onPage(t?.y), { button, clickCount }));
        }
        await settle(page);
        return { text: t?.type === "ref" ? `Clicked element ${t.ref}.` : `Clicked at (${num(t?.x)}, ${num(t?.y)}).` };
      }
      case "hover": {
        const page = this.page(s, a.tab_id);
        const t = a.target as Target;
        if (t?.type === "ref") await this.reach(page, t.ref, "hover");
        else await page.mouse.move(onPage(t?.x), onPage(t?.y));
        return { text: "Hovered." };
      }
      case "left_click_drag": {
        const page = this.page(s, a.tab_id);
        await page.mouse.move(onPage(a.from?.x), onPage(a.from?.y));
        await page.mouse.down();
        await page.mouse.move(onPage(a.target?.x), onPage(a.target?.y), { steps: 12 });
        await page.mouse.up();
        return { text: "Dragged." };
      }
      case "scroll": {
        const page = this.page(s, a.tab_id);
        const notches = Math.max(1, Math.min(10, Number(a.scroll_amount ?? 3)));
        const d = notches * 100;
        const [dx, dy] = { up: [0, -d], down: [0, d], left: [-d, 0], right: [d, 0] }[String(a.scroll_direction)] ?? [0, d];
        await page.mouse.move(onPage(a.target?.x ?? PICTURE.width / 2), onPage(a.target?.y ?? PICTURE.height / 2));
        await page.mouse.wheel(dx, dy);
        await page.waitForTimeout(150);
        return { text: `Scrolled ${a.scroll_direction ?? "down"}.` };
      }
      case "scroll_to": {
        const page = this.page(s, a.tab_id);
        await this.locate(page, a.target?.ref).scrollIntoViewIfNeeded({ timeout: 10_000 });
        return { text: `Scrolled ${a.target?.ref} into view.` };
      }
      case "type": {
        const page = this.page(s, a.tab_id);
        const t = a.target as Target | undefined;
        if (t?.type === "ref") {
          // Into a field as a person types: clicked first (what covers it is said), what it holds replaced unless kept.
          await this.reach(page, t.ref, "click", {}, false);
          if (!a.append) await page.keyboard.press("ControlOrMeta+A");
        }
        await page.keyboard.type(String(a.text ?? ""));
        return { text: t?.type === "ref" ? `Typed the text into ${t.ref}.` : "Typed the text." };
      }
      case "key": {
        const page = this.page(s, a.tab_id);
        const repeat = Math.max(1, Math.min(100, Number(a.repeat ?? 1)));
        const sequence = String(a.text ?? "")
          .split(/\s+/)
          .filter(Boolean);
        for (let i = 0; i < repeat; i++) for (const k of sequence) await page.keyboard.press(playwrightKey(k));
        await settle(page);
        return { text: `Pressed ${a.text}.` };
      }
      case "wait": {
        await new Promise((r) => setTimeout(r, Math.max(0, Math.min(30, Number(a.duration ?? 1))) * 1000));
        return { text: "Waited." };
      }
      case "wait_for": {
        // Until a text shows on the page; that it did not is an answer, not a failure.
        const page = this.page(s, a.tab_id);
        const text = String(a.text ?? "");
        if (!text) return { isError: true, text: "waitFor needs a text." };
        const seconds = Math.max(0, Math.min(30, Number(a.duration ?? 10)));
        const seen = await page
          .getByText(text)
          .first()
          .waitFor({ state: "visible", timeout: seconds * 1000 })
          .then(
            () => true,
            (err) => {
              if (/Timeout \d+ms exceeded/.test(String(err))) return false;
              throw err;
            },
          );
        return {
          text: seen ? `${JSON.stringify(text)} shows on the page.` : `${JSON.stringify(text)} did not show within ${seconds} s.`,
          seen,
        };
      }
      case "read_page": {
        const page = this.page(s, a.tab_id);
        const depth = a.depth == null ? 15 : Math.max(1, Number(a.depth));
        if (a.ref) {
          // A part of the page, all of it: cut from a whole snapshot, which keeps every ref of the page found.
          const whole = await page.ariaSnapshot({ mode: "ai" });
          this.snapshotTaken(s, page, whole);
          const aria = /^ref_(f\d+e\d+|e?\d+)$/.exec(String(a.ref))?.[1];
          const part = aria ? partOf(whole, /^\d+$/.test(aria) ? `e${aria}` : aria, depth) : "";
          if (!part) throw new Error(`${String(a.ref)} is not on the page any more. Read the page again for fresh refs.`);
          let text = renderSnapshot(part, a.filter === "interactive");
          if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n[Cut at ${MAX_TEXT} characters. Read a smaller part.]`;
          return { text: text || "(This part of the page has no accessible content.)" };
        }
        // The page as a person sees it: what is in view first, then how much lies around it.
        const raw = await page.ariaSnapshot({ mode: "ai", depth, boxes: true });
        this.snapshotTaken(s, page, raw);
        return {
          text: rankedSnapshot(raw, page.viewportSize() ?? VIEWPORT, { interactiveOnly: a.filter === "interactive", max: MAX_TEXT }),
        };
      }
      case "find": {
        const page = this.page(s, a.tab_id);
        // Every element of the page, each saying where it lies when it is out of view.
        const whole = await page.ariaSnapshot({ mode: "ai", boxes: true });
        this.snapshotTaken(s, page, whole);
        const lines = placeLines(whole, page.viewportSize() ?? VIEWPORT)
          .map((l) => ({ l: refsOf(l.text).trim(), where: placeWords(l.place) }))
          .filter((x) => ownRefOf(x.l) !== null);
        const words = String(a.query ?? "")
          .toLowerCase()
          .split(/\W+/)
          .filter((w) => w.length > 1);
        // A control counts a little more; "- button ..." is a button.
        const scored = lines
          .map((x) => ({
            ...x,
            score:
              words.reduce((n, w) => n + (x.l.toLowerCase().includes(w) ? 1 : 0), 0) +
              (INTERACTIVE_ROLES.has(x.l.replace(/^-\s*/, "").split(/[\s:]/)[0] ?? "") ? 0.5 : 0),
          }))
          .filter((x) => x.score >= 1)
          .sort((x, y) => y.score - x.score)
          .slice(0, 20);
        return {
          text: scored.length ? scored.map((x) => `${x.l}${x.where}`).join("\n") : `No elements match "${a.query}". Try snapshot().`,
        };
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
        return { text: text.trim() || "(The page has no visible text.)" };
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
        return { text: `Set ${a.target?.ref} to ${JSON.stringify(value)}.` };
      }
      case "file_upload": {
        const page = this.page(s, a.tab_id);
        if (a.document_ids?.length) return { isError: true, text: "document_ids are not used here; give paths in your uploads folder." };
        const files = await uploadPaths(s.workspace, (Array.isArray(a.paths) ? a.paths : []).map(String));
        const el = this.locate(page, a.target?.ref);
        const field = await el.evaluate((n: Element) => {
          const input = n instanceof HTMLLabelElement ? n.control : n;
          return input instanceof HTMLInputElement && input.type === "file";
        });
        s.uploading = true;
        try {
          if (field) await el.setInputFiles(files, { timeout: 10_000 });
          else {
            // A button that asks for a file: what it opens takes the files instead.
            const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 8000 }), el.click({ timeout: 8000 })]);
            await chooser.setFiles(files, { timeout: 10_000 });
          }
        } finally {
          s.uploading = false;
        }
        await settle(page);
        return { text: `Gave ${a.target?.ref} ${files.map((f) => basename(f)).join(", ")}.` };
      }
      case "new_tab": {
        const page = await s.context.newPage();
        this.register(s, page, false);
        await s.ready.get(page);
        const id = s.ids.get(page)!;
        s.active = id;
        s.opened = s.opened.filter((x) => x !== id);
        return { tabs: "only", opened: id };
      }
      case "list_tabs":
        return { tabs: "only" };
      case "switch_tab": {
        const page = this.page(s, String(a.tab_id));
        s.active = String(a.tab_id);
        await page.bringToFront().catch(() => {});
        return { tabs: "only" };
      }
      case "close_tab": {
        const page = this.page(s, String(a.tab_id));
        await page.close();
        return { tabs: "only" };
      }
      case "dialog": {
        const page = a.tab_id ? this.page(s, String(a.tab_id)) : this.asking(s);
        const open = page && s.dialogs.get(page);
        if (!page || !open) return { isError: true, text: "No page is asking anything." };
        const accept = a.accept === true;
        s.dialogs.delete(page);
        await (accept ? open.dialog.accept(open.info.type === "prompt" ? String(a.text ?? "") : undefined) : open.dialog.dismiss());
        await settle(page);
        return { text: `Answered ${accept ? "OK" : "Cancel"} to: ${dialogText(open.info)}`, asked: dialogText(open.info) };
      }
      case "describe": {
        // What an action would be about, for its approval card: a ref's element on the action's tab, or what
        // the page an answer is for asks (another tab's question says nothing about an element here).
        if (a.target?.type === "ref") {
          const ref = String(a.target.ref);
          const target = await this.liveElement(s, this.page(s, a.tab_id), ref);
          // Changed or gone since the bot read the page: nothing to ask about.
          if (!target)
            throw new Unreachable(
              "gone",
              `${ref} is not on the page now: it changed or went since the page was read. Read the page again.`,
            );
          return { text: "", target, tabs: "none", quiet: true };
        }
        const asking = this.asking(s, a.tab_id);
        const open = asking && s.dialogs.get(asking);
        return { text: "", ...(open ? { asks: dialogText(open.info) } : {}), tabs: "none", quiet: true };
      }
      case "restart":
        return { text: "The browser was started again. Its tabs are gone, its sign-ins are kept. Navigate again." };
      default:
        return { isError: true, text: `Unknown browser action "${member}".` };
    }
  }

  /**
   * What a page shows right now, or a part of that (in the page's own pixels), as a JPEG no
   * larger than a bot's picture. Chrome makes it the right size itself. Its clip counts from
   * the top of the document, so where the page is scrolled to is asked first: without that, a
   * part of a scrolled page came out blank. JPEG: a page with a photo behind it was a 1.1 MB PNG
   * (0.2 MB so), 31 s on a computer's link (PLAN 158).
   */
  private async picture(s: Session, page: Page, part?: { x: number; y: number; width: number; height: number }): Promise<string> {
    const cdp = await s.context.newCDPSession(page);
    try {
      const { cssVisualViewport: view } = (await cdp.send("Page.getLayoutMetrics")) as {
        cssVisualViewport: { pageX: number; pageY: number };
      };
      const region = part ?? { x: 0, y: 0, ...VIEWPORT };
      // The whole page comes out as the picture; a part of it up to four times as large.
      const scale = Math.min(part ? 4 : 1, PICTURE.width / region.width, PICTURE.height / region.height);
      const shot = (await cdp.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: PICTURE_QUALITY,
        clip: { x: view.pageX + region.x, y: view.pageY + region.y, width: region.width, height: region.height, scale },
      })) as { data: string };
      return shot.data;
    } finally {
      await cdp.detach().catch(() => {});
    }
  }

  /**
   * Clicks or hovers the element a ref names, through Playwright's own checks in its isolated world (it scrolls
   * the element out from under sticky bars, looks through shadow roots and slots, aims at a wrapped link's first
   * line and tests the point in each frame) and with a short time: one that is gone, hidden, disabled or covered
   * is refused within REACH_MS, saying why, where the action waited out 10 s. No event is sent before the checks
   * pass (a trial would send a click of its own: LESSONS.md).
   */
  private async reach(
    page: Page,
    ref: unknown,
    how: "click" | "hover",
    opts: { button?: "left" | "right" | "middle"; clickCount?: number; modifiers?: ReturnType<typeof parseModifiers> } = {},
    /** At its own words (a click or a hover the bot asked for); not to give a field its caret. */
    atWords = true,
  ) {
    const target = this.locate(page, ref);
    if ((await target.count()) === 0)
      throw new Unreachable("gone", `${String(ref)} is not on the page any more. Read the page again for fresh refs.`);
    try {
      const position = atWords ? await this.wordsIn(target) : undefined;
      // The time is for reaching the element, never for the page a click starts: a click that happened is
      // never told as one that did not (the caller settles the page after it).
      if (how === "click") await target.click({ ...opts, position, timeout: REACH_MS, noWaitAfter: true });
      else await target.hover({ position, timeout: REACH_MS });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Only a time that ran out is a reach that failed; anything else (the page closed) is itself.
      if (!/Timeout \d+ms exceeded/.test(message)) throw err;
      const { why, text } = unreachable(String(ref), message);
      throw new Unreachable(why, text);
    }
  }

  /**
   * Where in a ref's element a click or hover lands: its middle, unless a part much smaller than it holds its
   * words, where a person clicks. On a sign-in page the ref "Log in" was a 413 x 109 holder whose middle is above
   * the bar inside it, the only part that listens for clicks (PLAN 158b). The element is what is clicked, so
   * Playwright's checks stay the element's: a part of it over its words (an icon, a layer, words that let
   * clicks through) is still the element; and Playwright tests what the point hits. The words are found by
   * Playwright in its own world, as the page has them (`innerText` says "LOG IN" for "Log in", which nothing
   * matches), and only where they are inside the element (not words put far off for screen readers, nor the
   * part cut off). Only the border is read from the page: a page that lies about it gets its own click
   * refused. A field is not aimed into: its caret goes where the click is (typing went mid-text). Undefined:
   * the middle.
   */
  private async wordsIn(target: Locator): Promise<{ x: number; y: number } | undefined> {
    if (await target.isEditable({ timeout: REACH_MS }).catch(() => false)) return undefined;
    const box = await target.boundingBox({ timeout: REACH_MS });
    const words = box ? ((await target.textContent({ timeout: REACH_MS })) ?? "").replace(/\s+/g, " ").trim() : "";
    if (!box || !words || words.length > MAX_AIM_WORDS) return undefined;
    const area = (b: { width: number; height: number }) => b.width * b.height;
    const holders = target.getByText(words, { exact: true });
    let best: { x: number; y: number; width: number; height: number } | null = null;
    for (let i = 0; i < Math.min(await holders.count(), 5); i++) {
      // One that went away since it was counted is passed over.
      const b = await holders
        .nth(i)
        .boundingBox({ timeout: REACH_MS })
        .catch(() => null);
      if (!b) continue;
      const x = Math.max(b.x, box.x);
      const y = Math.max(b.y, box.y);
      const inside = {
        x,
        y,
        width: Math.min(b.x + b.width, box.x + box.width) - x,
        height: Math.min(b.y + b.height, box.y + box.height) - y,
      };
      // Not a 1 x 1 copy for screen readers.
      if (inside.width > 1 && inside.height > 1 && (!best || area(inside) < area(best))) best = inside;
    }
    if (!best || area(best) >= area(box) / 2) return undefined;
    // Playwright counts the point from inside the element's border.
    const [left, top] = await target.evaluate((e) => [e.clientLeft, e.clientTop]);
    return { x: best.x + best.width / 2 - box.x - left, y: best.y + best.height / 2 - box.y - top };
  }

  private locate(page: Page, ref: unknown) {
    // "ref_5" is e5 of the page; "ref_f2e5" is e5 of its second frame (and, after some
    // navigations, of the page itself).
    const m = /^ref_(f\d+e\d+|e?\d+)$/.exec(String(ref ?? ""));
    if (!m) throw new Error(`${String(ref)} is not an element reference. Use one from snapshot() or find().`);
    const aria = /^\d+$/.test(m[1]) ? `e${m[1]}` : m[1];
    return page.locator(`aria-ref=${aria}`).describe(String(ref));
  }
}

/**
 * Why Playwright could not reach an element in time, in words for the bot, from the lines of its call log that
 * are its own (the log also quotes the page). What covers it is Playwright's short preview of that element:
 * page content, cut here.
 */
export function unreachable(ref: string, log: string): { why: BrowserWhy; text: string } {
  const lines = log
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the call log is coloured
    .replace(/\u001b\[\d+m/g, "")
    .split("\n")
    .map((l) => l.trim().replace(/^\d+ × /, ""));
  const said = (line: string) => lines.includes(`- ${line}`);
  const cover = lines
    .map((l) => /^- (.+) intercepts pointer events$/.exec(l)?.[1])
    .filter(Boolean)
    .at(-1);
  if (cover) {
    const what = cover.length > 100 ? `${cover.slice(0, 100)}…` : cover;
    return {
      why: "covered",
      text: `${ref} is covered by an element of the page: ${what}. Close or answer what covers it, or act on that element if it is the one you mean.`,
    };
  }
  if (said("element is not enabled")) return { why: "disabled", text: `${ref} is disabled on the page.` };
  if (said("element is not visible"))
    return { why: "hidden", text: `${ref} cannot be reached: it is hidden or has no size. Read the page again.` };
  if (said("element is not stable")) return { why: "moving", text: `${ref} keeps moving on the page. Wait a moment, then try again.` };
  if (said("element was detached from the DOM, retrying"))
    return { why: "gone", text: `${ref} is not on the page any more. Read the page again for fresh refs.` };
  if (said("element is outside of the viewport"))
    return {
      why: "outside",
      text: `${ref} lies outside the view and cannot be scrolled to (in a carousel or a clipped box): bring it into view another way.`,
    };
  return { why: "slow", text: `${ref} could not be reached in ${REACH_MS / 1000} s. Read the page again.` };
}

/** An element an action could not reach, and why. */
class Unreachable extends Error {
  constructor(
    readonly why: BrowserWhy,
    message: string,
  ) {
    super(message);
  }
}

/** When a call is cancelled, for a race; `forget` when it is over. */
function aborted(signal?: AbortSignal): { happened: Promise<"stopped">; forget: () => void } {
  let stop = () => {};
  const happened = new Promise<"stopped">((resolve) => {
    stop = () => resolve("stopped");
  });
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  return { happened, forget: () => signal?.removeEventListener("abort", stop) };
}

/** What a page asks, in words: A confirm dialog is open: "Delete it?" */
function dialogText(d: PageDialog): string {
  if (d.type === "beforeunload") return "The page asks whether to leave it (changes may not be saved).";
  const value = d.value ? ` (filled in: ${JSON.stringify(d.value)})` : "";
  return `${d.type === "alert" ? "An" : "A"} ${d.type} dialog is open: ${JSON.stringify(d.message)}${value}.`;
}

/** Whether a title is only the page's address, as Chrome writes it. */
function namedByAddress(title: string, url: string): boolean {
  const bare = (s: string) => s.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return bare(title) === bare(url);
}

/** "shop.example" for "https://shop.example/x". */
function siteOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Playwright's AI snapshot with refs written as [ref_5]; noise (pointer marks, boxes) removed. */
/** The lines of one element of a snapshot and those under it (to a depth), moved to the left edge. */
export function partOf(raw: string, aria: string, depth: number): string {
  const lines = raw.split("\n");
  // The element whose own ref it is: a name or a text can hold "[ref=e9]" too.
  const at = lines.findIndex((l) => (snapshotLine(unquoted(l))?.attrs ?? "").includes(`[ref=${aria}]`));
  if (at < 0) return "";
  const indent = (l: string) => l.length - l.trimStart().length;
  const base = indent(lines[at] as string);
  const out = [lines[at] as string];
  for (const l of lines.slice(at + 1)) {
    if (indent(l) <= base) break;
    if ((indent(l) - base) / 2 < depth) out.push(l);
  }
  return out.map((l) => l.slice(base)).join("\n");
}

export function renderSnapshot(raw: string, interactiveOnly: boolean): string {
  const lines = raw.split("\n").map(refsOf);
  if (!interactiveOnly) return lines.join("\n");
  return lines
    .map((l) => l.replace(/^\s*-\s*/, ""))
    .filter((l) => INTERACTIVE_ROLES.has(l.split(/[\s:]/)[0]) && ownRefOf(l) !== null)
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
