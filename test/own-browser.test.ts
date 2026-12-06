// The browser OpenBot brings to a computer that has none (src/computer/own-browser.ts), and
// the unpacking it needs (src/computer/unzip.ts): fetched once, never unpacked unless it is
// exactly the build that was pinned, gone on with after a fetch that broke off, and found
// there at the next start. The makers' site is a stand-in here: tests never reach the internet.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserBuild, buildTarget, OwnBrowser, type OwnBrowserState } from "../src/computer/own-browser.ts";
import { unzip } from "../src/computer/unzip.ts";
import { zip } from "./fixtures/zip.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "openbot-own-browser-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("unpacking an archive", () => {
  const put = (bytes: Buffer) => {
    const path = join(dir, "a.zip");
    writeFileSync(path, bytes);
    return path;
  };

  test("folders, files packed and stored, a program that stays runnable, and a link", async () => {
    const long = "The quick brown fox. ".repeat(5000);
    const archive = put(
      zip([
        { name: "app/" },
        { name: "app/program", data: "#!/bin/sh\necho hi\n", mode: 0o100755 },
        { name: "app/data/long.txt", data: long },
        { name: "app/data/as-it-is.bin", data: Buffer.from([0, 1, 2, 255]), stored: true },
        { name: "app/empty" },
        { name: "app/current", data: "data", mode: 0o120777 },
      ]),
    );
    const out = join(dir, "out");
    expect(await unzip(archive, out)).toBe(6);
    expect(readFileSync(join(out, "app/data/long.txt"), "utf8")).toBe(long);
    expect([...readFileSync(join(out, "app/data/as-it-is.bin"))]).toEqual([0, 1, 2, 255]);
    expect(readFileSync(join(out, "app/empty")).length).toBe(0);
    expect(statSync(join(out, "app/program")).mode & 0o111).toBe(0o111);
    expect(statSync(join(out, "app/data/long.txt")).mode & 0o111).toBe(0);
    expect(lstatSync(join(out, "app/current")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(out, "app/current"))).toBe("data");
    expect(readFileSync(join(out, "app/current/long.txt"), "utf8")).toBe(long);
  });

  test("an archive that reaches outside its folder, or is of a form that is not read, is refused", async () => {
    const out = join(dir, "out");
    const refused = async (bytes: Buffer, why: string) => {
      await expect(unzip(put(bytes), out)).rejects.toThrow(why);
    };
    await refused(zip([{ name: "../outside.txt", data: "x" }]), "outside its folder");
    await refused(zip([{ name: "a/../../outside.txt", data: "x" }]), "outside its folder");
    await refused(zip([{ name: "a/link", data: "../../outside", mode: 0o120777 }]), "links outside");
    await refused(zip([{ name: "a/link", data: "/etc/passwd", mode: 0o120777 }]), "links outside");
    await refused(zip([{ name: "secret", data: "x", flags: 1 }]), "encrypted");
    await refused(zip([{ name: "odd", data: "x", method: 12 }]), "not read");
    await refused(
      zip([{ name: "big", data: "x" }], (end) => end.writeUInt32LE(0xffffffff, 16)),
      "64-bit",
    );
    await refused(Buffer.from("this is no archive at all, only words that are long enough"), "not a zip");
    expect(existsSync(join(dir, "outside.txt"))).toBe(false);
    expect(existsSync(join(dir, "..", "outside.txt"))).toBe(false);
    // A name that starts at the top of the disk is a name inside the folder like any other.
    await unzip(put(zip([{ name: "/etc/owned-by-openbot-test", data: "x" }])), out);
    expect(readFileSync(join(out, "etc/owned-by-openbot-test"), "utf8")).toBe("x");
    expect(existsSync("/etc/owned-by-openbot-test")).toBe(false);
  });
});

describe("OpenBot's own browser", () => {
  // What does not pack to nothing, so the archive weighs something (a quarter of a megabyte).
  const pak = Buffer.alloc(240_000);
  for (let i = 0, x = 7; i < pak.length; i++) {
    x = (x * 1664525 + 1013904223) >>> 0;
    pak[i] = x >>> 24;
  }
  const archive = zip([
    { name: "chrome/" },
    { name: "chrome/browser", data: "#!/bin/sh\necho a browser\n", mode: 0o100755 },
    { name: "chrome/resources.pak", data: pak },
  ]);
  const build = (over: Partial<BrowserBuild> = {}): BrowserBuild => ({
    url: "https://builds.example/chrome.zip",
    bytes: archive.length,
    sha256: createHash("sha256").update(archive).digest("hex"),
    executable: "chrome/browser",
    ...over,
  });
  /** The makers' site: what was asked of it, and how it answers (whole, from the middle, cut off). */
  function site(opts: { cutAt?: number; ranges?: boolean; bytes?: Buffer } = {}) {
    const asked: { url: string; range: string | null }[] = [];
    const state = { cutAt: opts.cutAt as number | undefined };
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      const range = new Headers(init?.headers).get("range");
      asked.push({ url: String(url), range });
      const all = opts.bytes ?? archive;
      const from = range && opts.ranges !== false ? Number(/bytes=(\d+)-/.exec(range)?.[1]) : 0;
      const until = state.cutAt ?? all.length;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          // In pieces, as it comes over a network.
          for (let i = from; i < until; i += 20_000) c.enqueue(all.subarray(i, Math.min(until, i + 20_000)));
          c.close();
        },
      });
      return new Response(body, { status: from > 0 ? 206 : 200 });
    }) as typeof fetch;
    return { asked, state, fetcher };
  }
  const make = (s: ReturnType<typeof site>, b: BrowserBuild | null = build(), version = "158.0.1.2", sayEveryMs = 0) => {
    const said: OwnBrowserState[] = [];
    return { said, own: new OwnBrowser(dir, { build: b, version, fetch: s.fetcher, sayEveryMs, onChange: (st) => said.push(st) }) };
  };
  const place = (version = "158.0.1.2") => join(dir, "browser-runtime", version);

  test("it is fetched once, says how far it is, and is there at the next start", async () => {
    const s = site();
    const { own, said } = make(s);
    expect(own.now).toEqual({ state: "none" });
    expect(own.offered).toBe(true);
    // Asked twice at once: one fetch.
    await Promise.all([own.get(), own.get()]);
    expect(s.asked).toEqual([{ url: "https://builds.example/chrome.zip", range: null }]);
    const program = join(place(), "chrome/browser");
    expect(own.now).toEqual({ state: "ready", executable: program, version: "158.0.1.2" });
    expect(own.executable).toBe(program);
    expect(statSync(program).mode & 0o111).toBe(0o111);
    // On its way it said so, further each time, and never "all of it" before it was checked and unpacked.
    const percents = said.flatMap((x) => (x.state === "getting" ? [x.percent] : []));
    expect(percents[0]).toBe(0);
    expect(percents.length).toBeGreaterThan(5);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(Math.max(...percents)).toBeLessThanOrEqual(99);
    expect(said.at(-1)?.state).toBe("ready");
    // Nothing is left but the browser.
    expect(readdirSync(join(dir, "browser-runtime"))).toEqual(["158.0.1.2"]);

    // The agent starts again: it is there, and nothing is fetched.
    const again = make(s);
    expect(again.own.now.state).toBe("ready");
    await again.own.get();
    expect(s.asked).toHaveLength(1);
  });

  test("how far it is, is said now and then, not with every percent; a browser that is only half there is not there", async () => {
    // Each word goes to the server and on to every app of the owner's.
    const quiet = make(site(), build(), "158.0.1.2", 60_000);
    await quiet.own.get();
    expect(quiet.said).toEqual([{ state: "getting", percent: 0 }, quiet.own.now]);
    expect(quiet.own.now.state).toBe("ready");
    // The agent was ended between unpacking and saying so: what is there is not trusted, and is fetched again.
    rmSync(join(place(), ".whole"));
    const s = site();
    const after = make(s);
    expect(after.own.now).toEqual({ state: "none" });
    await after.own.get();
    expect(s.asked).toHaveLength(1);
    expect(after.own.now.state).toBe("ready");
  });

  test("what does not hash to the pinned build is thrown away and never unpacked", async () => {
    const s = site({ bytes: Buffer.concat([archive.subarray(0, archive.length - 1), Buffer.from([archive.at(-1) === 0 ? 1 : 0])]) });
    const { own } = make(s);
    await own.get();
    expect(own.now).toEqual({ state: "failed", reason: "What was fetched is not the browser it should be. It was thrown away." });
    expect(own.executable).toBeNull();
    expect(existsSync(place())).toBe(false);
    expect(readdirSync(join(dir, "browser-runtime"))).toEqual([]);
    // More than it should weigh: stopped on the way.
    const big = make(site({ bytes: Buffer.concat([archive, Buffer.alloc(50_000)]) }));
    await big.own.get();
    expect(big.own.now).toMatchObject({ state: "failed", reason: "The browser that came is bigger than it should be." });
    // A site that says no.
    const refused = new OwnBrowser(dir, {
      build: build(),
      version: "158.0.1.2",
      fetch: (async () => new Response("no", { status: 404 })) as unknown as typeof fetch,
    });
    await refused.get();
    expect(refused.now).toMatchObject({ state: "failed", reason: "The browser could not be fetched (the answer was 404)." });
  });

  test("a fetch that broke off goes on where it stopped, also after the agent started again", async () => {
    const half = Math.floor(archive.length / 2);
    const s = site({ cutAt: half });
    const first = make(s);
    await first.own.get();
    expect(first.own.now).toMatchObject({ state: "failed", reason: "The fetch broke off. It goes on from there when it is tried again." });
    // The agent starts again and tries once more: only the rest is asked for.
    s.state.cutAt = undefined;
    const second = make(s);
    expect(second.own.now.state).toBe("none");
    await second.own.get();
    expect(s.asked.at(-1)?.range).toBe(`bytes=${half}-`);
    expect(second.own.now.state).toBe("ready");
    expect(second.said.find((x) => x.state === "getting" && x.percent >= 50)).toBeDefined();
    expect(readFileSync(join(place(), "chrome/resources.pak")).equals(pak)).toBe(true);
  });

  test("a site that cannot go on from the middle sends it all again, and that is taken whole", async () => {
    const s = site({ cutAt: 30_000 });
    await make(s).own.get();
    s.state.cutAt = undefined;
    const again = make(site({ ranges: false }));
    await again.own.get();
    expect(again.own.now.state).toBe("ready");
    expect(readFileSync(join(place(), "chrome/resources.pak")).equals(pak)).toBe(true);
  });

  test("a newer OpenBot fetches its build and lets the old one go; a system without a build is offered none", async () => {
    await make(site(), build(), "157.0.0.1").own.get();
    mkdirSync(join(dir, "browser-runtime", ".unpacking-999"), { recursive: true });
    expect(existsSync(place("157.0.0.1"))).toBe(true);
    const newer = make(site());
    expect(newer.own.now.state).toBe("none");
    await newer.own.get();
    expect(readdirSync(join(dir, "browser-runtime"))).toEqual(["158.0.1.2"]);

    const s = site();
    const none = make(s, null);
    expect(none.own.offered).toBe(false);
    await none.own.get();
    expect(none.own.now).toEqual({ state: "none" });
    expect(s.asked).toEqual([]);
    // An archive without the program it should hold is no browser.
    const empty = make(site(), build({ executable: "chrome/not-there" }), "159.0.0.0");
    await empty.own.get();
    expect(empty.own.now).toMatchObject({ state: "failed", reason: "The browser that was fetched has no program in it." });
    expect(existsSync(place("159.0.0.0"))).toBe(false);
  });

  test("the systems OpenBot runs on each have a build pinned, by size and hash", async () => {
    const lock = (await Bun.file("browser-runtime.lock.json").json()) as { version: string; targets: Record<string, BrowserBuild> };
    expect(lock.version).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    for (const [platform, arch] of [
      ["darwin", "arm64"],
      ["darwin", "x64"],
      ["linux", "x64"],
      ["linux", "arm64"],
      ["win32", "x64"],
    ] as const) {
      const b = lock.targets[buildTarget(platform, arch)] as BrowserBuild;
      expect(b.url).toStartWith(`https://storage.googleapis.com/chrome-for-testing-public/${lock.version}/`);
      expect(b.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(b.bytes).toBeGreaterThan(100_000_000);
      expect(b.executable).toMatch(
        platform === "win32" ? /chrome\.exe$/ : platform === "darwin" ? /Google Chrome for Testing$/ : /\/chrome$/,
      );
    }
  });
});
