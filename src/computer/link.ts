// Links on the computer: direct connections to its owner's devices, for the live view as
// video (the canvas's "Live view as video" board). The server only passes on what the two
// ends tell each other while they look for a way; what follows goes straight between them, or
// through the server's relay when no direct way exists.
//
// This computer's end is a hidden Chrome, the engine: Chrome has what a link needs (the
// connection, and the video encoder) and the agent has not. It is no bot's browser. It opens
// no site: its one page is ours and is never fetched from anywhere, and whatever else it asks
// for is refused. It runs only while a device is connected, and a little longer.
//
// Chrome offers a page only the address its traffic usually leaves by, which on a computer
// with a VPN or proxy tool is that tool's, and hides the local network (learned from OpenUU,
// measured here). A page that may use the microphone gets every address. So the engine's page
// is given that permission; it never opens a microphone.

import { type Browser, chromium, type Page } from "playwright-core";
import { LINK_CHANNEL, linkIce } from "../shared/link.ts";
import {
  type BrowserCapability,
  type ComputerToServer,
  cleanSignal,
  type LinkOpenMessage,
  type LinkSignalMessage,
} from "../shared/protocol.ts";
import { SANDBOX } from "./browser.ts";
import { type EngineApi, type EngineTold, engine } from "./link-engine.ts";

/** An address that exists nowhere: the page is answered by the agent itself. HTTPS, so the page may do what secure pages may. */
const ORIGIN = "https://engine.openbot.invalid";
/** How long the engine stays after its last link (a view that is opened again finds it running). */
const IDLE_MS = 30_000;
/** How long a link may look for a way before it gives up. */
const WAIT_MS = 30_000;

export interface LinkOptions {
  /** Also offer this computer's loopback address (tests on a machine without a network). */
  loopback?: boolean;
  idleMs?: number;
  waitMs?: number;
}

const text = (err: unknown) => (err instanceof Error ? err.message.split("\n")[0] : String(err));

export class LinkManager {
  private links = new Set<string>();
  private starting: Promise<Page> | null = null;
  private browser: Browser | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** Counts the engines asked to end: one that was still starting then ends itself. */
  private ended = 0;

  constructor(
    private send: (msg: ComputerToServer) => void,
    private chrome: () => BrowserCapability | null | undefined,
    /** The server's host as this computer reaches it; the relay is there too. */
    private serverHost: string,
    private log: (line: string) => void = () => {},
    private opts: LinkOptions = {},
  ) {}

  /** Whether the engine runs (tests). */
  get running(): boolean {
    return this.browser !== null;
  }

  /** A device of the owner wants a link: this end is made, and offers. */
  async open(msg: LinkOpenMessage) {
    const id = String(msg.id);
    if (this.links.has(id)) return;
    this.links.add(id);
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    try {
      const page = await this.page();
      // Closed while the engine started.
      if (!this.links.has(id)) return;
      const config = linkIce(this.serverHost, msg.relay ?? null, msg.relayOnly === true);
      await page.evaluate(
        ([linkId, ice, channel, waitMs]) =>
          (window as unknown as { openbotLinks: EngineApi }).openbotLinks.open(linkId, ice as RTCConfiguration, channel, waitMs),
        [id, config, LINK_CHANNEL, this.opts.waitMs ?? WAIT_MS] as const,
      );
    } catch (err) {
      this.over(id, `This computer could not start a direct connection: ${text(err)}`);
    }
  }

  /** What the device's end says, passed on by the server. */
  signal(msg: LinkSignalMessage) {
    const id = String(msg.id);
    const signal = cleanSignal(msg.signal);
    if (!signal || !this.links.has(id)) return;
    void this.starting
      ?.then((page) =>
        page.evaluate(([linkId, s]) => (window as unknown as { openbotLinks: EngineApi }).openbotLinks.signal(linkId, s), [
          id,
          signal,
        ] as const),
      )
      .catch((err) => this.log(`link: ${text(err)}`));
  }

  /** The device left. */
  close(id: string) {
    if (!this.links.delete(id)) return;
    void this.starting
      ?.then((page) => page.evaluate((linkId) => (window as unknown as { openbotLinks: EngineApi }).openbotLinks.close(linkId), id))
      .catch(() => {});
    this.rest();
  }

  /** Without the server nobody is connected: every link ends, and the engine with them. */
  async stopAll() {
    this.links.clear();
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    await this.endEngine();
  }

  /** A link ended on this side: the server hears it. */
  private over(id: string, reason?: string) {
    this.links.delete(id);
    this.send({ t: "link.state", id, state: "closed", ...(reason ? { reason } : {}) });
    this.rest();
  }

  /** With no link left the engine stays a little, then ends. */
  private rest() {
    if (this.links.size > 0 || this.idle || !this.starting) return;
    this.idle = setTimeout(() => {
      this.idle = null;
      if (this.links.size === 0) void this.endEngine();
    }, this.opts.idleMs ?? IDLE_MS);
    this.idle.unref?.();
  }

  private page(): Promise<Page> {
    this.starting ??= this.start().catch((err) => {
      this.starting = null;
      throw err;
    });
    return this.starting;
  }

  private async start(): Promise<Page> {
    const chrome = this.chrome();
    if (!chrome) throw new Error("it has no browser");
    const ended = this.ended;
    const browser = await chromium.launch({
      executablePath: chrome.executable,
      headless: true,
      chromiumSandbox: SANDBOX,
      args: ["--disable-features=WebRtcHideLocalIpsWithMdns", ...(this.opts.loopback ? ["--allow-loopback-in-peer-connection"] : [])],
    });
    try {
      const context = await browser.newContext();
      // The page asks for nothing from anywhere; whatever it did ask for is refused.
      await context.route("**/*", (route) => route.abort("blockedbyclient"));
      await context.route(`${ORIGIN}/`, (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html><title>OpenBot</title>" }),
      );
      await context.grantPermissions(["microphone"], { origin: ORIGIN });
      const page = await context.newPage();
      await page.exposeBinding("openbotTell", (_source, msg: EngineTold) => this.told(msg));
      await page.goto(`${ORIGIN}/`);
      await page.evaluate(engine);
      if (ended !== this.ended) throw new Error("it was stopped");
      this.browser = browser;
      // Gone without being asked to (it crashed, or was ended from outside): its links are over.
      browser.on("disconnected", () => this.engineGone(browser));
      return page;
    } catch (err) {
      await browser.close().catch(() => {});
      throw err;
    }
  }

  private async endEngine() {
    this.ended++;
    const browser = this.browser;
    this.browser = null;
    this.starting = null;
    await browser?.close().catch(() => {});
  }

  private engineGone(browser: Browser) {
    if (this.browser !== browser) return;
    this.browser = null;
    this.starting = null;
    for (const id of [...this.links]) this.over(id, "The connection's program on this computer stopped.");
  }

  /** What the engine's page reports about a link. */
  private told(msg: EngineTold) {
    const id = String(msg?.id ?? "");
    if (!this.links.has(id)) return;
    if (msg.kind === "signal") {
      const signal = cleanSignal(msg.signal);
      if (signal) this.send({ t: "link.signal", id, signal });
    } else if (msg.kind === "state" && msg.state === "connected") {
      this.send({ t: "link.state", id, state: "connected", way: msg.way === "relay" ? "relay" : "direct" });
    } else if (msg.kind === "state" && msg.state === "closed") {
      this.over(id, typeof msg.reason === "string" ? msg.reason.slice(0, 300) : undefined);
    }
  }
}
