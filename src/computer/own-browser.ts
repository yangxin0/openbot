// The browser OpenBot brings to a computer that has none (the canvas's "A bot's computer"
// board, "No browser on it: OpenBot brings one"). Nothing but OpenBot may have to be
// installed for bots to browse, so a computer without Chrome, Edge or Chromium gets a browser
// of OpenBot's own: Chrome for Testing, the build its makers publish for programs that drive
// it. It is fetched as soon as the computer is seen to have none, not when a bot first needs
// it, so no bot waits for a download.
//
// Which build is written in browser-runtime.lock.json, with what it must weigh and hash to
// (scripts/browser-runtime.ts writes it). Nothing is unpacked that does not match, and a
// fetch that broke off goes on where it stopped. The browser is kept in the agent's own
// folder; a newer OpenBot with a newer build fetches that and lets the old one go.
//
// Learned from OpenMausBot (which fetches the same build once, checked, into its own
// folder) and from how Playwright and Puppeteer bring their browsers.

import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import lock from "../../browser-runtime.lock.json";
import { unzip } from "./unzip.ts";

export interface BrowserBuild {
  url: string;
  bytes: number;
  sha256: string;
  /** Where the program is inside the archive. */
  executable: string;
}

/** What is known of this computer's own browser: being fetched, there, or why not. */
export type OwnBrowserState =
  | { state: "none" }
  | { state: "getting"; percent: number }
  | { state: "ready"; executable: string; version: string }
  | { state: "failed"; reason: string };

/** OpenBot's name for the system an agent runs on, as the lock file writes it. */
export function buildTarget(platform: NodeJS.Platform, arch: string): string {
  return `${platform === "win32" ? "windows" : platform}-${arch}`;
}

export interface OwnBrowserOptions {
  /** The build for this system (tests give their own); null: there is none. */
  build?: BrowserBuild | null;
  version?: string;
  fetch?: typeof fetch;
  /** Told when the state changes; while it is fetched, how far it is, at most this often (every 3 s unless set). */
  onChange?: (state: OwnBrowserState) => void;
  sayEveryMs?: number;
  log?: (line: string) => void;
}

export class OwnBrowser {
  private state: OwnBrowserState = { state: "none" };
  private working: Promise<void> | null = null;
  private build: BrowserBuild | null;
  private version: string;

  constructor(
    /** The agent's own folder. */
    private home: string,
    private opts: OwnBrowserOptions = {},
  ) {
    this.build =
      opts.build !== undefined
        ? opts.build
        : ((lock.targets as Record<string, BrowserBuild>)[buildTarget(process.platform, process.arch)] ?? null);
    this.version = opts.version ?? lock.version;
    const program = this.program();
    if (program && existsSync(this.marker())) this.state = { state: "ready", executable: program, version: this.version };
  }

  /** Whether OpenBot has a browser for this system at all. */
  get offered(): boolean {
    return this.build !== null;
  }

  get now(): OwnBrowserState {
    return this.state;
  }

  /** The program, when it is there and whole. */
  get executable(): string | null {
    return this.state.state === "ready" ? this.state.executable : null;
  }

  /**
   * Fetches the browser unless it is there or on its way. Over when it is ready or has failed;
   * asked again after a failure, it goes on where the fetch stopped.
   */
  get(): Promise<void> {
    if (!this.build || this.state.state === "ready") return Promise.resolve();
    this.working ??= this.fetchIt(this.build)
      .catch((err) => {
        const reason = (err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "";
        this.opts.log?.(`own browser: ${reason}`);
        this.set({ state: "failed", reason: reason.slice(0, 300) });
      })
      .finally(() => {
        this.working = null;
      });
    return this.working;
  }

  private folder(): string {
    return join(this.home, "browser-runtime");
  }

  private place(): string {
    return join(this.folder(), this.version);
  }

  private marker(): string {
    return join(this.place(), ".whole");
  }

  private program(): string | null {
    return this.build ? join(this.place(), this.build.executable) : null;
  }

  private saidAt = 0;

  private set(state: OwnBrowserState) {
    const first = state.state !== this.state.state;
    this.state = state;
    // How far it is, is said now and then, not with every percent: each word goes to the server and on to every app.
    if (!first && state.state === "getting" && Date.now() - this.saidAt < (this.opts.sayEveryMs ?? 3000)) return;
    this.saidAt = Date.now();
    this.opts.onChange?.(state);
  }

  private async fetchIt(build: BrowserBuild) {
    this.set({ state: "getting", percent: 0 });
    mkdirSync(this.folder(), { recursive: true, mode: 0o700 });
    // Named by what it must hash to: a part of another build is never gone on with.
    const part = join(this.folder(), `${build.sha256}.zip.part`);
    let have = existsSync(part) ? statSync(part).size : 0;
    if (have > build.bytes) {
      rmSync(part, { force: true });
      have = 0;
    }
    if (have < build.bytes) {
      const res = await (this.opts.fetch ?? fetch)(build.url, have > 0 ? { headers: { range: `bytes=${have}-` } } : {});
      // A server that does not go on from the middle sends the whole of it again.
      if (res.status === 200) have = 0;
      else if (res.status !== 206) throw new Error(`The browser could not be fetched (the answer was ${res.status}).`);
      if (!res.body) throw new Error("The browser could not be fetched (nothing came).");
      const out = createWriteStream(part, { flags: have > 0 ? "a" : "w", mode: 0o600 });
      let said = -1;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          have += chunk.length;
          if (have > build.bytes) throw new Error("The browser that came is bigger than it should be.");
          if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
          const percent = Math.floor((have / build.bytes) * 100);
          if (percent !== said) {
            said = percent;
            this.set({ state: "getting", percent: Math.min(99, percent) });
          }
        }
      } finally {
        await new Promise((r) => out.end(r));
      }
      if (have < build.bytes) throw new Error("The fetch broke off. It goes on from there when it is tried again.");
    }
    const hash = createHash("sha256");
    for await (const chunk of Bun.file(part).stream()) hash.update(chunk);
    if (hash.digest("hex") !== build.sha256) {
      rmSync(part, { force: true });
      throw new Error("What was fetched is not the browser it should be. It was thrown away.");
    }
    // Unpacked beside its place and moved there whole: a browser that is half there is never started.
    const fresh = join(this.folder(), `.unpacking-${process.pid}`);
    rmSync(fresh, { recursive: true, force: true });
    await unzip(part, fresh);
    if (!existsSync(join(fresh, build.executable))) throw new Error("The browser that was fetched has no program in it.");
    rmSync(this.place(), { recursive: true, force: true });
    renameSync(fresh, this.place());
    writeFileSync(this.marker(), `${build.sha256}\n`);
    rmSync(part, { force: true });
    // Builds of an OpenBot before this one, and what an earlier fetch left behind, go.
    for (const name of readdirSync(this.folder()))
      if (name !== this.version) rmSync(join(this.folder(), name), { recursive: true, force: true });
    this.set({ state: "ready", executable: this.program() as string, version: this.version });
  }
}
