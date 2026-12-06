// The live view of a desktop as video (src/computer/screen-stream.ts; the canvas's "Live view
// as video" board): OpenBot starts the two programs that make it, pairs them and answers a
// view's offer. Here the programs are stand-ins that speak as the real ones do and capture
// nothing (test/fixtures/stream-runtime); the real ones are tried by scripts/try-screen-stream.ts.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Connection } from "../src/computer/connection.ts";
import {
  findStreamPrograms,
  ScreenStream,
  type ScreenStreamOptions,
  type StreamPrograms,
  streamMode,
  withStreamOptions,
} from "../src/computer/screen-stream.ts";
import type { ComputerCapabilities, ComputerToServer, ServerToComputer } from "../src/shared/protocol.ts";

const fixtures = join(import.meta.dir, "fixtures", "stream-runtime");
const hasOpenssl = Bun.which("openssl") !== null;
let dir: string;
let programs: StreamPrograms;
const streams: ScreenStream[] = [];
const offer = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n";
const ice = [{ urls: ["stun:192.0.2.9:8080", "turn:192.0.2.9:8080?transport=udp"], username: "view-1:abc", credential: "secret" }];
const mode = { width: 1840, height: 1196, fps: 60, kbps: 10_000 };

/** The programs of `home` that still run. */
const alive = (home: string) => Bun.spawnSync(["pgrep", "-f", home]).stdout.toString().trim().split("\n").filter(Boolean).length;
/** What the stand-in for Moonlight Web was asked, in order. */
const asked = (home: string) =>
  readFileSync(join(home, "screen-stream", "moonlight", "fake-asked.json"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

async function waitFor(fn: () => unknown, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await Bun.sleep(20);
  }
  throw new Error("timed out");
}

function make(name: string, opts: ScreenStreamOptions = {}) {
  const home = join(dir, name);
  const log: string[] = [];
  const stream = new ScreenStream(programs, home, (line) => log.push(line), opts);
  streams.push(stream);
  return { home, log, stream };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "openbot-stream-"));
  // The stand-ins as programs: what OpenBot starts is a file it can run.
  const wrap = (folder: string, name: string, script: string) => {
    mkdirSync(join(dir, folder), { recursive: true });
    const path = join(dir, folder, name);
    writeFileSync(path, `#!/bin/sh\nexec '${process.execPath}' '${join(fixtures, script)}' "$@"\n`);
    chmodSync(path, 0o755);
    return path;
  };
  programs = {
    sunshine: wrap("sunshine", "sunshine", "fake-sunshine.ts"),
    moonlightWeb: wrap("moonlight-web", "web-server", "fake-moonlight-web.ts"),
  };
});
afterEach(async () => {
  delete process.env.FAKE_SUNSHINE;
  delete process.env.FAKE_MOONLIGHT;
  for (const s of streams.splice(0)) await s.stopAll();
}, 15_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!hasOpenssl)("the desktop's video", () => {
  test("the two programs are started on this computer alone, paired, and answer a view's offer", async () => {
    const { home, stream } = make("first");
    expect(stream.active).toBe(false);
    expect(await stream.offer("view-1", offer, ice, mode)).toBe("answer to stream 1");
    expect(stream.active).toBe(true);

    const [started, first] = asked(home);
    // What to stream is written into the offer, before what it wants to receive.
    expect(first).toEqual({
      stream: 1,
      options: { "host-id": "4242", "app-id": "77", mode: "1840x1196x60", bitrate: "10000", hdr: "0", "local-audio-play-mode": "1" },
      optionsBeforeMedia: true,
      // The relay's names of this view, and nobody else's address helper.
      ice,
    });
    expect(started.config.webrtc.ice_servers).toEqual([]);
    // Both listen on this computer only.
    expect(started.config.web_server.bind_address).toMatch(/^127\.0\.0\.1:\d+$/);
    const conf = readFileSync(join(home, "screen-stream", "sunshine", "sunshine.conf"), "utf8");
    expect(conf).toContain("bind_address = 127.0.0.1");
    expect(conf).toContain("upnp = off");
    expect(started.config.moonlight.default_http_port).toBe(Number(/^port = (\d+)$/m.exec(conf)?.[1]));
    // Their settings are for this user alone.
    expect(statSync(join(home, "screen-stream", "sunshine", "sunshine.conf")).mode & 0o077).toBe(0);
    expect(statSync(join(home, "screen-stream", "moonlight", "config.json")).mode & 0o077).toBe(0);
  }, 30_000);

  test("a second view uses the programs that run; a view that leaves ends its stream, and the last one the programs", async () => {
    const { home, stream } = make("two", { idleMs: 300 });
    await stream.offer("view-1", offer, ice, mode);
    const other = [{ urls: ["turn:192.0.2.9:8080?transport=udp"], username: "view-2:def", credential: "other" }];
    expect(await stream.offer("view-2", offer, other, mode)).toBe("answer to stream 2");
    expect(asked(home).filter((a) => a.started)).toHaveLength(1);
    expect(asked(home).at(-1).ice).toEqual(other);

    await stream.end("view-1");
    expect(asked(home).at(-1)).toEqual({ ended: 1 });
    await Bun.sleep(500);
    expect(stream.active).toBe(true); // view-2 still watches

    // A view that asks again gets a new stream, and its old one ends.
    await stream.offer("view-2", offer, other, mode);
    expect(asked(home).slice(-2)).toEqual([{ ended: 2 }, expect.objectContaining({ stream: 3 })]);

    await stream.end("view-2");
    expect(stream.active).toBe(true); // they stay a little
    await waitFor(() => !stream.active);
    await waitFor(() => alive(home) === 0);
  }, 30_000);

  test("a view that comes back in time finds the programs running; nothing of an earlier run is kept", async () => {
    const { home, stream } = make("again", { idleMs: 400 });
    await stream.offer("view-1", offer, ice, mode);
    await stream.end("view-1");
    await Bun.sleep(150);
    await stream.offer("view-1", offer, ice, mode);
    await Bun.sleep(500);
    expect(stream.active).toBe(true);
    expect(asked(home).filter((a) => a.started)).toHaveLength(1);

    await stream.stopAll();
    expect(stream.active).toBe(false);
    await waitFor(() => alive(home) === 0);
    writeFileSync(join(home, "screen-stream", "left-over"), "from the run before");
    await stream.offer("view-1", offer, ice, mode);
    expect(existsSync(join(home, "screen-stream", "left-over"))).toBe(false);
    expect(asked(home).filter((a) => a.started)).toHaveLength(1); // a new list: the old one went with the folder
  }, 30_000);

  test("a program that stops by itself ends its views, says so, and is started again for the next", async () => {
    const ended: unknown[] = [];
    const { home, stream, log } = make("dies", { onEnded: (ids, reason) => ended.push({ ids, reason }) });
    await stream.offer("view-1", offer, ice, mode);
    Bun.spawnSync(["pkill", "-f", `fake-sunshine.ts ${home}`]);
    await waitFor(() => ended.length > 0);
    expect(ended).toEqual([{ ids: ["view-1"], reason: "The program that shows this desktop stopped." }]);
    expect(stream.active).toBe(false);
    expect(log).toEqual(["The programs that show this desktop stopped by themselves."]);
    await waitFor(() => alive(home) === 0); // the other one is not left alone

    expect(await stream.offer("view-2", offer, ice, mode)).toBe("answer to stream 1");
  }, 30_000);

  test("programs that cannot start, or refuse, say why and leave nothing running", async () => {
    process.env.FAKE_SUNSHINE = "exit";
    const a = make("no-sunshine");
    await expect(a.stream.offer("view-1", offer, ice, mode)).rejects.toThrow(
      "The programs that show this desktop could not start: Sunshine ended at once (exit 3)",
    );
    expect(a.stream.active).toBe(false);
    expect(alive(a.home)).toBe(0);

    process.env.FAKE_SUNSHINE = "silent";
    const b = make("silent-sunshine", { startMs: 600 });
    await expect(b.stream.offer("view-1", offer, ice, mode)).rejects.toThrow("could not start: Sunshine did not answer within 1 s");
    await waitFor(() => alive(b.home) === 0);

    delete process.env.FAKE_SUNSHINE;
    process.env.FAKE_MOONLIGHT = "exit";
    const c = make("no-moonlight");
    await expect(c.stream.offer("view-1", offer, ice, mode)).rejects.toThrow("could not start: Moonlight Web ended at once (exit 5)");
    await waitFor(() => alive(c.home) === 0); // Sunshine, which had started, is ended too

    process.env.FAKE_MOONLIGHT = "refuse";
    const d = make("refuses");
    await expect(d.stream.offer("view-1", offer, ice, mode)).rejects.toThrow("the stream was refused (500): no stream today");
    expect(d.stream.active).toBe(true); // the programs run; only this stream was refused
  }, 60_000);

  test("stopping is over only when the programs are gone, also for who asks a second time", async () => {
    // As the agent does when it leaves: its connection asks to stop, then it waits for the same.
    process.env.FAKE_SUNSHINE_ENDS_AFTER = "700";
    const { home, stream } = make("leaves");
    await stream.offer("view-1", offer, ice, mode);
    delete process.env.FAKE_SUNSHINE_ENDS_AFTER;
    void stream.stopAll();
    await stream.stopAll();
    expect(alive(home)).toBe(0);
  }, 30_000);

  test("an agent that is killed without a word leaves no program behind it", async () => {
    const home = join(dir, "killed");
    const agent = Bun.spawn([process.execPath, join(fixtures, "agent-that-dies.ts"), programs.sunshine, programs.moonlightWeb, home], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const reader = agent.stdout.getReader();
    for (let said = ""; !said.includes("ready"); ) said += new TextDecoder().decode((await reader.read()).value);
    expect(alive(home)).toBeGreaterThanOrEqual(2);
    agent.kill("SIGKILL");
    await agent.exited;
    await waitFor(() => alive(home) === 0, 8000);
  }, 30_000);

  test("stopping while the programs still start leaves none of them", async () => {
    const { home, stream } = make("stopped-early");
    const asking = stream.offer("view-1", offer, ice, mode);
    await Bun.sleep(150);
    await stream.stopAll();
    await expect(asking).rejects.toThrow("could not start");
    await waitFor(() => alive(home) === 0);
    expect(stream.active).toBe(false);
  }, 30_000);
});

describe.skipIf(!hasOpenssl)("the agent and a view's offer", () => {
  const info = {
    hostname: "box",
    platform: "darwin",
    arch: "arm64",
    release: "27",
    username: "u",
    homedir: "/Users/u",
    shell: "/bin/zsh",
    agentVersion: "test",
  };
  const caps = (desktop: object | null): ComputerCapabilities => ({
    tools: [],
    acp: [],
    browser: null,
    desktop: desktop as ComputerCapabilities["desktop"],
    stream: true,
  });
  const screen = { driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: true };
  /** An agent whose words to the server are written down. */
  function agent(capabilities: ComputerCapabilities) {
    const conn = new Connection(
      { server: "http://192.0.2.9:8080", computerId: "c", name: "box", token: "t" },
      info,
      capabilities,
      () => {},
      () => {},
    );
    const sent: ComputerToServer[] = [];
    (conn as unknown as { send: (m: ComputerToServer) => void }).send = (m) => sent.push(m);
    const hear = (msg: ServerToComputer) => (conn as unknown as { handle: (m: ServerToComputer) => void }).handle(msg);
    return { conn, sent, hear };
  }

  test("it answers with the desktop's video, in the screen's shape, through the relay beside its server", async () => {
    const { home, stream } = make("agent");
    const { conn, sent, hear } = agent(caps(screen));
    conn.screen = stream;
    hear({ t: "stream.offer", id: "view-9", sdp: offer, relay: { port: 8080, username: "view-9:x", credential: "pw" } });
    await waitFor(() => sent.length > 0);
    expect(sent).toEqual([{ t: "stream.answer", id: "view-9", sdp: "answer to stream 1" }]);
    const asked1 = asked(home).at(-1);
    expect(asked1.options.mode).toBe("1840x1196x60");
    expect(asked1.ice).toEqual([
      { urls: ["stun:192.0.2.9:8080", "turn:192.0.2.9:8080?transport=udp"], username: "view-9:x", credential: "pw" },
    ]);

    hear({ t: "stream.end", id: "view-9" });
    await waitFor(() => asked(home).at(-1).ended === 1);
    // Programs that stop by themselves: the server hears which view lost its video.
    conn.streamsEnded(["view-7"], "The program that shows this desktop stopped.");
    // The programs start again when asked, so the view may try again.
    expect(sent.at(-1)).toEqual({ t: "stream.ended", id: "view-7", reason: "The program that shows this desktop stopped.", again: true });
  }, 30_000);

  test("it says why when it cannot: no programs, a screen it may not see, an offer that is none, programs that fail", async () => {
    const none = agent(caps(screen));
    none.hear({ t: "stream.offer", id: "a", sdp: offer, relay: null });
    await waitFor(() => none.sent.length > 0);
    expect(none.sent).toEqual([{ t: "stream.ended", id: "a", reason: "This computer cannot show its desktop as video." }]);

    const blind = agent(caps({ ...screen, screen: false }));
    blind.conn.screen = make("blind").stream;
    blind.hear({ t: "stream.offer", id: "b", sdp: offer, relay: null });
    await waitFor(() => blind.sent.length > 0);
    expect(blind.sent[0]).toEqual({ t: "stream.ended", id: "b", reason: "This computer cannot show its desktop as video." });
    expect(blind.conn.screen.active).toBe(false);

    const odd = agent(caps(screen));
    odd.conn.screen = make("odd").stream;
    odd.hear({ t: "stream.offer", id: "c", sdp: 7 as unknown as string, relay: null });
    await waitFor(() => odd.sent.length > 0);
    expect(odd.sent[0]).toEqual({ t: "stream.ended", id: "c", reason: "The view asked in a way this computer does not understand." });

    process.env.FAKE_SUNSHINE = "exit";
    const broken = agent(caps(screen));
    broken.conn.screen = make("broken").stream;
    broken.hear({ t: "stream.offer", id: "d", sdp: offer, relay: null });
    await waitFor(() => broken.sent.length > 0);
    expect(broken.sent[0]).toEqual({
      t: "stream.ended",
      id: "d",
      reason: "The programs that show this desktop could not start: Sunshine ended at once (exit 3)",
    });
  }, 30_000);
});

describe("what a view's stream is asked to be", () => {
  test("the options go before the first thing the offer wants, and an offer that wants nothing is refused", () => {
    const out = withStreamOptions(offer, 7, 9, mode);
    expect(out.startsWith("v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=x-moonlight-host-id:7\r\na=x-moonlight-app-id:9\r\n")).toBe(
      true,
    );
    expect(out.endsWith("a=x-moonlight-local-audio-play-mode:1\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n")).toBe(true);
    expect(() => withStreamOptions("v=0\r\n", 7, 9, mode)).toThrow("names nothing to receive");
  });

  test("the picture keeps the screen's shape, is never bigger than the screen, and is one the encoder takes", () => {
    // A Mac's built-in screen: 1512 × 982 points, two pixels a point.
    expect(streamMode({ width: 3024, height: 1964 })).toEqual({ width: 1840, height: 1196, fps: 60, kbps: 10_000 });
    expect(streamMode({ width: 1920, height: 1080 })).toMatchObject({ width: 1920, height: 1080 });
    expect(streamMode({ width: 1280, height: 800 })).toMatchObject({ width: 1280, height: 800 });
    expect(streamMode({ width: 1365, height: 767 })).toMatchObject({ width: 1364, height: 764 });
    for (const screen of [
      { width: 5120, height: 2880 },
      { width: 3840, height: 2160 },
      { width: 3440, height: 1440 },
      { width: 1080, height: 1920 },
      { width: 2560, height: 1600 },
    ]) {
      const m = streamMode(screen);
      expect(Math.ceil(m.width / 16) * Math.ceil(m.height / 16)).toBeLessThanOrEqual(8704);
      expect((m.width % 4) + (m.height % 4)).toBe(0);
      expect(Math.abs(m.width / m.height - screen.width / screen.height)).toBeLessThan(0.005);
    }
    expect(streamMode({ width: 3840, height: 2160 })).toMatchObject({ width: 1984, height: 1116 });
  });
});

describe("where the two programs are", () => {
  test("named by the setting, or beside the agent's own program; nowhere means not there", () => {
    const root = mkdtempSync(join(tmpdir(), "openbot-programs-"));
    const lay = (base: string, platform: string) => {
      const sunshine = platform === "darwin" ? join(base, "sunshine", "Sunshine.app", "Contents", "MacOS") : join(base, "sunshine");
      mkdirSync(sunshine, { recursive: true });
      mkdirSync(join(base, "moonlight-web"), { recursive: true });
      writeFileSync(join(sunshine, platform === "win32" ? "sunshine.exe" : "sunshine"), "");
      writeFileSync(join(base, "moonlight-web", platform === "win32" ? "web-server.exe" : "web-server"), "");
    };
    expect(findStreamPrograms({}, "darwin", join(root, "bin", "openbot-computer"))).toBeNull();
    lay(join(root, "bin", "stream-runtime"), "darwin");
    expect(findStreamPrograms({}, "darwin", join(root, "bin", "openbot-computer"))).toEqual({
      sunshine: join(root, "bin", "stream-runtime", "sunshine", "Sunshine.app", "Contents", "MacOS", "sunshine"),
      moonlightWeb: join(root, "bin", "stream-runtime", "moonlight-web", "web-server"),
    });
    lay(join(root, "named"), "linux");
    expect(
      findStreamPrograms({ OPENBOT_STREAM_RUNTIME: join(root, "named") }, "linux", join(root, "bin", "openbot-computer"))?.sunshine,
    ).toBe(join(root, "named", "sunshine", "sunshine"));
    // Only one of the two is not the two.
    rmSync(join(root, "named", "moonlight-web"), { recursive: true });
    expect(findStreamPrograms({ OPENBOT_STREAM_RUNTIME: join(root, "named") }, "linux", "/nowhere/agent")).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });
});
