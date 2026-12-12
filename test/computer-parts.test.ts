// What the three parts of a computer say in each state, and what is made of tabs and steps.

import { describe, expect, test } from "bun:test";
import * as p from "../src/client/computer-parts.ts";
import type { AgentRunDTO, ApprovalDTO, BotDTO, ComputerDTO } from "../src/shared/api.ts";
import type { AcpAgentInfo, BrowserTab, ComputerCapabilities } from "../src/shared/protocol.ts";

const agent = (id: string, status: AcpAgentInfo["status"]): AcpAgentInfo => ({
  id,
  name: id === "claude" ? "Claude" : "Codex",
  command: id,
  status,
});
const caps: ComputerCapabilities = {
  tools: ["shell"],
  acp: [agent("claude", "ready"), agent("codex", "ready"), { ...agent("gemini", "missing"), name: "Gemini" }],
  browser: { engine: "chrome", executable: "/x" },
  desktop: { driver: "macos", width: 1, height: 1, scale: 1, screen: true, input: true },
  view: true,
  tabs: true,
};
const computer = (over: Partial<ComputerCapabilities> = {}, more: Partial<ComputerDTO> = {}) =>
  ({
    id: "c1",
    name: "mac-mini",
    platform: "darwin",
    online: true,
    off: [],
    capabilities: { ...caps, ...over },
    ...more,
  }) as unknown as ComputerDTO;
const bot = { id: "b1", name: "Writer" } as BotDTO;
const run = (over: Partial<AgentRunDTO> = {}): AgentRunDTO => ({
  id: "r1",
  botId: "b1",
  computerId: "c1",
  agent: "codex",
  agentName: "Codex",
  threadId: "main",
  toolUseId: "t1",
  title: "Fix the login test",
  task: "Fix it",
  folder: "~/x",
  status: "working",
  steps: [],
  reply: "",
  startedAt: 1000,
  endedAt: null,
  ...over,
});
const ask = { botId: "b1", toolUseId: "t1", tool: "computer_request" } as ApprovalDTO;

describe("the card", () => {
  test("the desktop: ready, blocked, missing, off", () => {
    expect(p.desktopState(computer())).toEqual({ text: "Screen and mouse", action: "watch" });
    const blocked = (d: object) => p.desktopState(computer({ desktop: { ...caps.desktop!, ...d } }));
    expect(blocked({ screen: false })).toEqual({ text: "macOS blocks screen recording", need: true, action: "fix" });
    expect(blocked({ input: false })).toEqual({ text: "macOS blocks mouse and keyboard", need: true, action: "fix" });
    expect(p.desktopState(computer({ desktop: null }))).toEqual({ text: "This computer has no screen" });
    // A Linux server gets a screen of OpenBot's own. Without one it is no fault: not amber, and "Add" offers it.
    const lacks = { state: "missing" as const, lacks: ["Xvfb", "Openbox"] };
    expect(p.desktopState(computer({ desktop: null, ownScreen: { ...lacks, known: true } }))).toEqual({
      text: "This computer has no screen",
      action: "add",
    });
    // Where OpenBot does not know the system's packages there is nothing a button could show.
    expect(p.desktopState(computer({ desktop: null, ownScreen: { ...lacks, known: false } }))).toEqual({
      text: "This computer has no screen",
    });
    // One that did not start is a fault.
    expect(p.desktopState(computer({ desktop: null, ownScreen: { state: "failed", reason: "Xvfb did not start." } }))).toEqual({
      text: "Its screen did not start",
      need: true,
      action: "fix",
    });
    // Once it runs it is a desktop like any other: nothing on the card says whose it is.
    expect(p.desktopState(computer({ desktop: { ...caps.desktop!, driver: "x11", own: true } }, { platform: "linux" }))).toEqual({
      text: "Screen and mouse",
      action: "watch",
    });
    // What needs its owner: a screen that did not start does, one that is merely not there does not.
    expect(p.needsCount(computer({ desktop: null, ownScreen: { ...lacks, known: true } }))).toBe(0);
    expect(p.needsCount(computer({ desktop: null, ownScreen: { state: "failed", reason: "x" } }))).toBe(1);
    expect(p.desktopState(computer({}, { off: ["desktop"] }))).toEqual({ text: "Turned off in Settings" });
    expect(p.desktopState(computer({ view: false })).action).toBeUndefined();
  });

  test("the browser: tabs, closed, not found, off, an older agent", () => {
    const tab = { id: "tab-1", title: "x", url: "" };
    expect(p.browserState(computer(), [tab]).text).toBe("1 tab open");
    expect(p.browserState(computer(), [tab, tab]).text).toBe("2 tabs open");
    expect(p.browserState(computer(), null)).toEqual({ text: "Not open now", action: "open" });
    // Nothing is claimed before it is known.
    expect(p.browserState(computer(), undefined)).toEqual({ text: "" });
    expect(p.browserState(computer({ browser: null }), null)).toEqual({
      text: "No Chrome, Edge or Chromium found",
      need: true,
      action: "fix",
    });
    // A computer without one gets a browser of OpenBot's own: on its way (nothing to do), or why not.
    expect(p.browserState(computer({ browser: null, ownBrowser: { state: "getting", percent: 42 } }), null)).toEqual({
      text: "Getting a browser for bots… 42%",
    });
    expect(p.browserState(computer({ browser: null, ownBrowser: { state: "failed", reason: "The fetch broke off." } }), null)).toEqual({
      text: "Could not get a browser",
      need: true,
      action: "fix",
    });
    // There, and it cannot start: the system lacks libraries it needs.
    expect(p.browserState(computer({ browser: null, ownBrowser: { state: "lacks", known: true } }), null)).toEqual({
      text: "Chrome cannot start here",
      need: true,
      action: "fix",
    });
    // Once it is there it is a browser like any other.
    expect(p.browserState(computer({ browser: { engine: "chrome", executable: "/x", own: true }, ownBrowser: undefined }), null)).toEqual({
      text: "Not open now",
      action: "open",
    });
    expect(p.browserState(computer({}, { off: ["browser"] }), null)).toEqual({ text: "Turned off in Settings" });
    expect(p.browserState(computer({ tabs: false }), null)).toMatchObject({ action: "watch" });
  });

  test("the agents: what they do for this bot, else how they stand", () => {
    const states = (c: ComputerDTO, runs: AgentRunDTO[] = [], approvals: ApprovalDTO[] = []) => p.agentStates(c, bot, runs, approvals);
    const c = computer();
    expect(states(c).map((s) => s.label)).toEqual(["Ready", "Ready"]);
    expect(p.agentsState(c, states(c)).text).toBe("2 ready");
    expect(states(c, [run()], [ask]).map((s) => s.kind)).toEqual(["ready", "asks"]);
    expect(p.agentsState(c, states(c, [run()], [ask])).text).toBe("1 ready, 1 asks you");
    expect(p.agentsState(c, states(c, [run()])).text).toBe("1 ready, 1 working");
    // Another bot's task is not this bot's, and a task that ended is none.
    expect(states(c, [run({ botId: "b2" })])[1].kind).toBe("ready");
    expect(states(c, [run({ status: "done" })])[1].kind).toBe("ready");
    const bad = computer({ acp: [agent("claude", "sign-in"), agent("codex", "failed")] });
    expect(states(bad).map((s) => s.label)).toEqual(["Sign in", "Does not start"]);
    expect(p.agentsState(bad, states(bad)).text).toBe("2 need you");
    const fresh = computer({ acp: [agent("claude", "checking"), agent("codex", "new")] });
    expect(p.agentsState(fresh, states(fresh)).text).toBe("1 checking, 1 not used yet");
    const none = computer({ acp: [agent("gemini", "missing")] });
    expect(p.agentsState(none, states(none))).toEqual({ text: "None installed", action: "add" });
    expect(p.agentsState(computer({}, { off: ["agents"] }), [])).toEqual({ text: "Turned off in Settings" });
  });

  test("an offline computer says what comes back", () => {
    expect(p.backOnline(computer())).toBe("Desktop, browser and 2 agents come back when it is online.");
    expect(p.backOnline(computer({ desktop: null, acp: [] }))).toBe("Browser comes back when it is online.");
    expect(p.backOnline(computer({ desktop: null, browser: null, acp: [] }))).toBe("Its bots work again when it is online.");
  });

  test("what needs its owner is counted; what is off needs nobody", () => {
    expect(p.needsCount(computer())).toBe(0);
    const c = computer({ browser: null, acp: [agent("claude", "sign-in")], desktop: { ...caps.desktop!, screen: false } });
    expect(p.needsCount(c)).toBe(3);
    expect(p.needsCount({ ...c, off: ["desktop", "browser", "agents"] })).toBe(0);
  });

  test("the view opens where the bot works", () => {
    expect(p.firstPart(computer(), bot, [run()])).toBe("agents");
    expect(p.firstPart(computer(), bot, [run({ status: "done" })])).toBe("browser");
    expect(p.firstPart(computer({ browser: null }), bot, [])).toBe("desktop");
    expect(p.canWatch(computer({}, { online: false }))).toBe(false);
    expect(p.canWatch(computer({ view: false, acp: [] }))).toBe(false);
  });
});

describe("tabs", () => {
  test("a site's mark, its address, and what a tab is called", () => {
    expect(p.siteMark("https://www.mail.example/x").letter).toBe("M");
    expect(p.siteMark("https://a.example/1")).toEqual(p.siteMark("https://a.example/2"));
    expect(p.siteMark("about:blank").letter).toBe("");
    expect(p.readableUrl("https://www.docs.example/")).toBe("docs.example");
    expect(p.readableUrl("http://x.example/a?b=1#c")).toBe("x.example/a?b=1");
    expect(p.readableUrl("about:blank")).toBe("");
    const tab = (t: Partial<BrowserTab>) => ({ id: "tab-1", title: "", url: "", ...t }) as BrowserTab;
    expect(p.tabTitle(tab({ title: "Inbox" }))).toBe("Inbox");
    expect(p.tabTitle(tab({ url: "https://x.example/" }))).toBe("x.example");
    expect(p.tabTitle(tab({ url: "about:blank" }))).toBe("New tab");
    expect(p.tabNeed(tab({ needs: "stopped" }))).toBe("Not responding");
    expect(p.tabNeed(tab({ needs: "check" }))).toBe("Asks you");
  });

  test("a typed address is one only when it can be opened", () => {
    expect(p.typedUrl(" example.com ")).toBe("https://example.com/");
    expect(p.typedUrl("localhost:3000/x")).toBe("https://localhost:3000/x");
    expect(p.typedUrl("http://10.0.0.1:8080")).toBe("http://10.0.0.1:8080/");
    for (const no of ["", "hello", "two words.com", "javascript:alert(1)", "file:///etc/passwd", "chrome://settings"])
      expect(p.typedUrl(no)).toBeNull();
  });
});

describe("an agent's task", () => {
  test("steps in words", () => {
    const step = (s: object) => p.stepText({ id: "1", title: "t", kind: "other", status: "done", ...s } as never);
    expect(step({ kind: "execute", title: "`bun test`" })).toEqual({ verb: "Ran", code: "bun test", tail: "" });
    expect(step({ kind: "execute", title: "bun test", status: "failed" })).toEqual({ verb: "Run", code: "bun test", tail: ", failed" });
    expect(step({ kind: "edit", files: [{ path: "a.ts", added: 1, removed: 0 }] })).toEqual({ verb: "Edited", code: "a.ts", tail: "" });
    expect(step({ kind: "edit", files: [{}, {}] }).verb).toBe("Edited 2 files");
    expect(step({ kind: "read", path: "a.ts" })).toEqual({ verb: "Read", code: "a.ts", tail: "" });
    expect(step({ title: "Search the web" })).toEqual({ verb: "Search the web", code: "", tail: "" });
  });

  test("how it ended", () => {
    const files = [{ path: "a.ts", added: 1, removed: 0 }];
    const steps = [{ id: "1", title: "", kind: "edit", status: "done" as const, files }];
    expect(p.runEnd(run({ status: "done", endedAt: 241_000, steps }))).toBe("Done in 4 min, 1 file changed");
    expect(p.runEnd(run({ status: "done", endedAt: 4000 }))).toBe("Done in 3 s");
    expect(p.runEnd(run({ status: "stopped", endedAt: 4000 }))).toBe("");
  });
});

describe("adding a computer", () => {
  test("the commands carry the server and the code; the installer only where the server has it", () => {
    const withInstaller = p.pairCommands("https://bots.example.com", "K7Q-4PX-29M", true);
    expect(withInstaller.map((c) => c.label)).toEqual([
      "Install and connect (macOS, Linux)",
      "With the agent already installed",
      "From a clone of the OpenBot repository",
    ]);
    expect(withInstaller[0]?.text).toBe("curl -fsSL https://bots.example.com/install.sh | sh -s -- K7Q-4PX-29M");
    expect(withInstaller[1]?.text).toBe("openbot-computer join https://bots.example.com K7Q-4PX-29M");
    expect(p.pairCommands("http://box:8080", "AAA", false).map((c) => c.label)).toEqual([
      "With the agent already installed",
      "From a clone of the OpenBot repository",
    ]);
  });
});

describe("a computer in Settings", () => {
  test("its line: online or when last seen, its system, and who uses it", () => {
    const mac = computer({}, { name: "studio", platform: "darwin", online: true });
    expect(p.computerSummary(mac, [bot, { id: "b2", name: "Ops" } as BotDTO])).toBe("Online, macOS, used by Writer and Ops");
    const gone = computer({}, { platform: "linux", online: false, lastSeen: null });
    expect(p.computerSummary(gone, [])).toBe("Not connected yet, Linux, no bots");
    expect(p.osLabel({ platform: "win32", arch: "x64" })).toBe("Windows x64");
    expect(p.needsWords(1)).toBe("1 thing needs you");
    expect(p.needsWords(2)).toBe("2 things need you");
  });

  test("its browser by name, and each agent's words", () => {
    expect(p.browserName({ engine: "chrome", version: "158", own: false } as never)).toBe("Google Chrome 158");
    expect(p.browserName({ engine: "chromium", version: "", own: true } as never)).toBe("Chrome for Testing");
    expect(p.agentHint(agent("claude", "ready"))).toBe("Claude Agent SDK. Signed in on this computer");
    expect(p.agentHint({ ...agent("codex", "failed"), detail: "node is missing" })).toBe("node is missing");
    expect(p.agentHint(agent("codex", "sign-in"))).toBe("Not signed in");
  });

  test("what is run there says the computer and the agent", () => {
    const box = computer({}, { name: "box" });
    expect(p.COMMANDS.signIn(box, agent("codex", "sign-in"))).toEqual({
      title: "Sign in to Codex",
      text: "Run this on box. It opens the sign-in page there.",
      command: "openbot-computer agents sign-in codex",
    });
    expect(p.COMMANDS.screen(box, ["xvfb", "xdotool"]).text).toContain("(xvfb and xdotool)");
    expect(p.COMMANDS.libraries(box).command).toBe("openbot-computer install-packages");
  });
});
