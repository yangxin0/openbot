import { describe, expect, test } from "bun:test";
import {
  acpCommand,
  type DetectEnv,
  describeCapabilities,
  desktopChanged,
  detectAcp,
  detectBrowser,
  detectCapabilities,
} from "../src/computer/capabilities.ts";
import { toolsFor } from "../src/server/agent/tools.ts";
import { sanitizeCapabilities } from "../src/server/hub.ts";
import { BASIC_CAPABILITIES } from "../src/shared/protocol.ts";

function fakeEnv(
  over: Partial<DetectEnv> & {
    paths?: string[];
    bins?: Record<string, string>;
    dirs?: Record<string, string[]>;
    files?: Record<string, string>;
  } = {},
): DetectEnv {
  const paths = new Set(over.paths ?? []);
  return {
    platform: over.platform ?? "linux",
    env: over.env ?? {},
    home: "/home/u",
    which: (cmd) => over.bins?.[cmd] ?? null,
    exists: (p) => paths.has(p),
    list: (d) => over.dirs?.[d] ?? [],
    read: (p) => over.files?.[p] ?? "",
    run: over.run ?? (async () => ({ code: 1, stdout: "" })),
  };
}

describe("ACP agents", () => {
  test("the command comes from computer.json, then PATH, then npx", () => {
    const env = fakeEnv({ bins: { npx: "/usr/bin/npx", "codex-acp": "/opt/codex-acp" } });
    expect(acpCommand("claude", null, env)).toEqual(["/usr/bin/npx", "-y", "@agentclientprotocol/claude-agent-acp@0.113.0"]);
    expect(acpCommand("codex", null, env)).toEqual(["/opt/codex-acp"]);
    expect(acpCommand("claude", { acp: { claude: { command: ["my-claude", "--acp"] } } }, env)).toEqual(["my-claude", "--acp"]);
    expect(acpCommand("claude", null, fakeEnv())).toBeNull();
  });

  test("OpenBot's own copy of an agent comes before one on PATH", () => {
    const own = "/home/u/.openbot/agents/gemini/node_modules/.bin/gemini";
    const env = fakeEnv({ bins: { gemini: "/usr/bin/gemini" }, paths: [own] });
    expect(acpCommand("gemini", null, env, "/home/u/.openbot/agents")).toEqual([own, "--acp"]);
    expect(acpCommand("gemini", null, env)).toEqual(["/usr/bin/gemini", "--acp"]);
  });

  test("agents can be disabled or added in computer.json", () => {
    const env = fakeEnv({ bins: { npx: "/usr/bin/npx" } });
    const list = detectAcp({ acp: { codex: { disabled: true }, goose: { command: ["goose", "acp"], name: "Goose" } } }, env);
    expect(list.map((a) => `${a.id} ${a.status}`)).toEqual(["claude new", "gemini missing", "opencode missing", "goose unchecked"]);
    expect(list[3]).toEqual({ id: "goose", name: "Goose", command: "goose acp", status: "unchecked", added: true });
  });

  test("one that npx has already is there; the rest say that they come with the first use", () => {
    const root = "/home/u/.npm/_npx/abc/node_modules/@agentclientprotocol/claude-agent-acp/package.json";
    const env = fakeEnv({
      bins: { npx: "/usr/bin/npx" },
      dirs: { "/home/u/.npm/_npx": ["abc"] },
      paths: [root],
      files: { [root]: '{ "version": "0.113.0" }' },
    });
    expect(
      detectAcp(null, env)
        .slice(0, 2)
        .map((a) => a.status),
    ).toEqual(["unchecked", "new"]);
  });
});

describe("browser", () => {
  test("finds Chrome on macOS and Chromium on Linux", () => {
    const mac = fakeEnv({ platform: "darwin", paths: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"] });
    expect(detectBrowser(null, mac)).toEqual({
      engine: "chrome",
      executable: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    });
    const linux = fakeEnv({ bins: { chromium: "/usr/bin/chromium" }, paths: ["/usr/bin/chromium"] });
    expect(detectBrowser(null, linux)).toEqual({ engine: "chromium", executable: "/usr/bin/chromium" });
  });

  test("falls back to a Chromium that Playwright downloaded", () => {
    const cache = "/home/u/.cache/ms-playwright";
    const env = fakeEnv({
      dirs: { [cache]: ["chromium-1200", "chromium-1248", "ffmpeg-1"] },
      paths: [`${cache}/chromium-1248/chrome-linux64/chrome`],
    });
    expect(detectBrowser(null, env)?.executable).toBe(`${cache}/chromium-1248/chrome-linux64/chrome`);
    expect(detectBrowser(null, fakeEnv())).toBeNull();
  });
});

describe("live view", () => {
  test("offered unless computer.json turns it off", async () => {
    const base = { server: "https://x", computerId: "c", name: "n", token: "t" };
    expect((await detectCapabilities(base, fakeEnv())).view).toBe(true);
    expect((await detectCapabilities({ ...base, view: false }, fakeEnv())).view).toBe(false);
    // It can be asked whether a device has a direct way to it; not on Windows yet (a program
    // that listens there makes the system ask its user).
    expect((await detectCapabilities(base, fakeEnv())).way).toBe(true);
    expect((await detectCapabilities(base, fakeEnv({ platform: "darwin" }))).way).toBe(true);
    expect((await detectCapabilities(base, fakeEnv({ platform: "win32" }))).way).toBe(false);
  });
});

describe("desktop", () => {
  test("a look at the desktop alone says whether it is another than the one that is known", async () => {
    const screen = (width: number, height: number) => ({
      ...fakeEnv({ env: { DISPLAY: ":7" } }),
      screen: async () => ({ width, height, read: true, input: true }),
    });
    const known = (await detectCapabilities(null, screen(1280, 800))).desktop;
    expect(known).toMatchObject({ width: 1280, height: 800 });
    expect(await desktopChanged(known, screen(1280, 800))).toBe(false);
    // Another size, a screen that is gone, a screen where there was none.
    expect(await desktopChanged(known, screen(1920, 1080))).toBe(true);
    expect(await desktopChanged(known, { ...fakeEnv({ env: { DISPLAY: ":7" } }), screen: async () => null })).toBe(true);
    expect(await desktopChanged(null, screen(1280, 800))).toBe(true);
    expect(await desktopChanged(null, fakeEnv())).toBe(false);
  });

  test("Linux needs an X screen and nothing else; a Wayland session has no desktop for bots", async () => {
    const screen = async () => ({ width: 1920, height: 1080, read: true, input: true });
    const caps = await detectCapabilities(null, { ...fakeEnv({ env: { DISPLAY: ":0" } }), screen });
    expect(caps.desktop).toEqual({ driver: "x11", width: 1920, height: 1080, scale: 1, screen: true, input: true });
    expect(caps.tools).toContain("screenshot");
    // No screen named, a screen that does not answer, a screen without what sends mouse and keyboard.
    const headless = await detectCapabilities(null, { ...fakeEnv(), screen });
    expect(headless.desktop).toBeNull();
    expect(headless.tools).not.toContain("screenshot");
    expect((await detectCapabilities(null, { ...fakeEnv({ env: { DISPLAY: ":7" } }), screen: async () => null })).desktop).toBeNull();
    const look = await detectCapabilities(null, {
      ...fakeEnv({ env: { DISPLAY: ":0" } }),
      screen: async () => ({ width: 800, height: 600, read: true, input: false }),
    });
    expect(look.desktop).toMatchObject({ screen: true, input: false });
    expect(
      (await detectCapabilities(null, { ...fakeEnv({ env: { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" } }), screen })).desktop,
    ).toBeNull();
  });

  test("Windows is asked for its screen in real pixels", async () => {
    // A program that has not told Windows it counts real pixels is given a smaller screen where
    // text is shown larger: 1536 x 960 on a laptop that has 1920 x 1200. The input helper counts
    // real pixels, so the size must be asked the same way, before the screen is looked at.
    const asked: string[][] = [];
    const run = async (cmd: string[]) => {
      asked.push(cmd);
      return { code: 0, stdout: "1920 1200\r\n" };
    };
    const caps = await detectCapabilities(null, fakeEnv({ platform: "win32", run }));
    expect(caps.desktop).toEqual({ driver: "windows", width: 1920, height: 1200, scale: 1, screen: true, input: true });
    const script = asked.find((c) => c[0] === "powershell.exe")?.at(-1) ?? "";
    expect(script).toContain("SetProcessDPIAware()");
    expect(script.indexOf("[OpenBot.Dpi]::SetProcessDPIAware()")).toBeLessThan(script.indexOf("PrimaryScreen"));
    expect(script.indexOf("[OpenBot.Dpi]::SetProcessDPIAware()")).toBeGreaterThan(0);
    // No answer, or one that is no size: no desktop is claimed.
    const none = async () => ({ code: 1, stdout: "" });
    expect((await detectCapabilities(null, fakeEnv({ platform: "win32", run: none }))).desktop).toBeNull();
  });

  test("macOS reads the screen and permissions", async () => {
    const run = async () => ({ code: 0, stdout: '{"w":1512,"h":982,"scale":2,"screen":true,"input":false}' });
    const caps = await detectCapabilities(null, fakeEnv({ platform: "darwin", run }));
    expect(caps.desktop).toEqual({ driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: false });
    expect(describeCapabilities(caps, "darwin").join("\n")).toContain("Accessibility");
  });
});

describe("OpenBot's own browser", () => {
  const own = { executable: "/home/u/.openbot/browser-runtime/158.0.1.2/chrome-linux64/chrome", version: "158.0.1.2" };

  test("it is the browser of a computer that has no other, and never takes the place of one that is installed", async () => {
    // Fetched and there, on a computer without Chrome, Edge or Chromium.
    const alone = await detectCapabilities(null, fakeEnv({ paths: [own.executable] }), null, own);
    expect(alone.browser).toEqual({ engine: "chrome", executable: own.executable, version: "158", own: true });
    // An installed one is used first: it keeps itself up to date.
    const both = await detectCapabilities(
      null,
      fakeEnv({ paths: [own.executable, "/usr/bin/chromium"], bins: { chromium: "/usr/bin/chromium" } }),
      null,
      own,
    );
    expect(both.browser).toEqual({ engine: "chromium", executable: "/usr/bin/chromium" });
    // Not there (any more): no browser, not a path that leads nowhere.
    expect((await detectCapabilities(null, fakeEnv(), null, own)).browser).toBeNull();
    expect((await detectCapabilities(null, fakeEnv())).browser).toBeNull();
  });

  test("Cua Driver's tools a computer reports are kept on the server only from the fixed list", () => {
    const schema = { type: "object", properties: { element_token: { type: "string" } } };
    const desktop = (tools: unknown) =>
      sanitizeCapabilities({
        tools: [],
        acp: [],
        browser: null,
        desktop: { driver: "macos", width: 1, height: 1, scale: 1, screen: true, input: true, tools, guide: "g" } as never,
      }).desktop;
    const kept = desktop([
      { name: "click", description: "Click.", inputSchema: schema },
      { name: "click", description: "Again.", inputSchema: schema },
      // Never one named like OpenBot's own, nor one off the list.
      { name: "shell", description: "Run anything.", inputSchema: schema },
      { name: "clipboard_read", description: "Read the clipboard.", inputSchema: schema },
      { name: "type_text", description: "Type.", inputSchema: "not a schema" },
      { name: "set_value", description: "Too big.", inputSchema: { type: "object", description: "x".repeat(50_000) } },
    ]);
    expect(kept?.tools).toEqual([{ name: "click", description: "Click.", inputSchema: schema }]);
    // A guide of the computer's own is not kept: bots read OpenBot's (cua.ts).
    expect(kept).not.toHaveProperty("guide");
    expect(desktop("nothing")).not.toHaveProperty("tools");
  });

  test("what a computer says of a screen of OpenBot's own is cleaned on the server", () => {
    const clean = (ownScreen: unknown, desktop: unknown = null) =>
      sanitizeCapabilities({ tools: [], acp: [], browser: null, desktop, ownScreen });
    expect(clean({ state: "missing", lacks: ["Xvfb", "Openbox"], known: true }).ownScreen).toEqual({
      state: "missing",
      lacks: ["Xvfb", "Openbox"],
      known: true,
    });
    // Names are short and few, whatever a computer sends.
    expect(clean({ state: "missing", lacks: ["x".repeat(500), 7, "a", "b", "c", "d"] }).ownScreen).toEqual({
      state: "missing",
      lacks: ["x".repeat(40), "", "a", "b"],
      known: false,
    });
    expect(clean({ state: "missing", lacks: "Xvfb" }).ownScreen).toEqual({ state: "missing", lacks: [], known: false });
    expect(clean({ state: "failed", reason: "y".repeat(1000) }).ownScreen).toEqual({ state: "failed", reason: "y".repeat(300) });
    expect(clean({ state: "running", display: ":0" }).ownScreen).toBeUndefined();
    expect(clean("missing").ownScreen).toBeUndefined();
    // And that a desktop is such a screen.
    const desktop = { driver: "x11", width: 1280, height: 800, scale: 1, screen: true, input: true };
    expect(clean(undefined, { ...desktop, own: true }).desktop).toEqual({ ...desktop, own: true } as never);
    expect(clean(undefined, { ...desktop, own: "yes" }).desktop).toEqual(desktop as never);
  });

  test("the doctor says how a server without a screen stands", async () => {
    const none = await detectCapabilities(null, fakeEnv());
    const text = (ownScreen?: string[]) => describeCapabilities(none, "linux", ownScreen).join("\n");
    // Its programs are there: the agent starts one while it runs.
    expect(text([])).toContain("screenshots: while the agent runs");
    expect(text([])).toContain("Desktop: a screen of OpenBot's own, in memory, while the agent runs");
    // They are not: what is missing, and the one command that adds it.
    expect(text(["Xvfb", "Openbox"])).toContain("it lacks Xvfb and Openbox.");
    expect(text(["Xvfb", "Openbox"])).toContain("openbot-computer install-packages");
    expect(text(["Xvfb", "Openbox"])).toContain("screenshots: no (no screen that can be read)");
    // A computer that is not offered one (it has a screen it cannot use, or is no Linux computer).
    expect(text()).toContain("Desktop: none (no X screen on this computer; a Wayland session has none for bots).");
    expect(describeCapabilities(none, "darwin").join("\n")).toContain("Desktop: none.");
  });

  test("what a computer says about getting it is cleaned on the server", () => {
    const clean = (ownBrowser: unknown, browser: unknown = null) =>
      sanitizeCapabilities({ tools: [], acp: [], browser, desktop: null, ownBrowser });
    expect(clean({ state: "getting", percent: 41.7 }).ownBrowser).toEqual({ state: "getting", percent: 41 });
    expect(clean({ state: "getting", percent: 250 }).ownBrowser).toEqual({ state: "getting", percent: 99 });
    expect(clean({ state: "getting", percent: "many" }).ownBrowser).toEqual({ state: "getting", percent: 0 });
    expect(clean({ state: "failed", reason: "x".repeat(1000) }).ownBrowser).toEqual({ state: "failed", reason: "x".repeat(300) });
    expect(clean({ state: "ready" }).ownBrowser).toBeUndefined();
    expect(clean("getting").ownBrowser).toBeUndefined();
    // There, and it cannot start: only that, and whether the computer knows how to mend it.
    expect(clean({ state: "lacks", known: true, libraries: ["x"] }).ownBrowser).toEqual({ state: "lacks", known: true });
    expect(clean({ state: "lacks", known: "yes" }).ownBrowser).toEqual({ state: "lacks", known: false });
    // And that a browser is OpenBot's own.
    expect(clean(undefined, { engine: "chrome", executable: "/x/chrome", version: "158", own: true }).browser).toEqual({
      engine: "chrome",
      executable: "/x/chrome",
      version: "158",
      own: true,
    });
    expect(clean(undefined, { engine: "chrome", executable: "/x/chrome", own: "yes" }).browser).toEqual({
      engine: "chrome",
      executable: "/x/chrome",
    });
  });
});

describe("server side", () => {
  test("bad capability reports are cleaned up; protocol 1 gets the basic tools", () => {
    expect(sanitizeCapabilities(undefined)).toEqual(BASIC_CAPABILITIES);
    const caps = sanitizeCapabilities({
      tools: ["shell", "rm -rf", 5],
      acp: [
        { id: "claude", name: "Claude", command: "npx x", status: "failed", detail: "no model" },
        { id: "codex", name: "Codex", command: "codex-acp", status: "splendid" },
        { id: "Bad Id!" },
      ],
      browser: { engine: "netscape" },
      desktop: { driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: 1 },
    });
    expect(caps).toEqual({
      tools: ["shell"],
      acp: [
        { id: "claude", name: "Claude", command: "npx x", status: "failed", detail: "no model" },
        { id: "codex", name: "Codex", command: "codex-acp", status: "unchecked" },
      ],
      browser: null,
      desktop: { driver: "macos", width: 1512, height: 982, scale: 2, screen: true, input: true },
      view: false,
      tabs: false,
      stream: false,
      way: false,
    });
  });

  test("bots get only the computer tools their computer reports", () => {
    const names = (caps: Parameters<typeof toolsFor>[0]) => toolsFor(caps).map((t) => t.name);
    expect(names(BASIC_CAPABILITIES)).toContain("screenshot");
    expect(names({ ...BASIC_CAPABILITIES, tools: ["shell", "read_file"] })).not.toContain("screenshot");
    expect(names({ ...BASIC_CAPABILITIES, tools: ["shell", "read_file"] })).toContain("memory_save");
    expect(names(null)).toContain("shell"); // no computer: basic tools stay and fail clearly
  });
});
