// Messages exchanged between the OpenBot server and a computer agent.
//
// Each computer keeps ONE persistent WebSocket to the server
// (`/api/computer/ws`, `Authorization: Bearer <computer token>`). The server
// never connects to a computer; every tool call travels down that socket and
// its output comes back up the same socket.

/** Version 2 adds capabilities to the hello. The server also accepts version 1. */
export const PROTOCOL_VERSION = 2;
export const SUPPORTED_PROTOCOLS = [1, 2];

/** Seconds between heartbeats the computer sends while idle. */
export const HEARTBEAT_INTERVAL_SECONDS = 15;
/** A side that hears nothing for this long treats the connection as dead. */
export const HEARTBEAT_TIMEOUT_SECONDS = 45;

export type ComputerToolName =
  | "shell"
  | "read_file"
  | "write_file"
  | "edit_file"
  | "list_files"
  | "screenshot"
  | "code_agent"
  | "browser"
  | "browser_dialog"
  | "restart_browser"
  | "computer";

export interface ComputerInfo {
  hostname: string;
  platform: string; // process.platform: darwin | linux | win32 ...
  arch: string;
  release: string;
  username: string;
  homedir: string;
  shell: string;
  agentVersion: string;
}

/**
 * How a coding agent stands, as the computer really found it: "missing" (not on this computer),
 * "new" (npx downloads it on first use), "unchecked", "checking", "ready" (it started and is
 * signed in), "sign-in" (it started and is not) or "failed" (it does not start).
 */
export type AgentStatus = "missing" | "new" | "unchecked" | "checking" | "ready" | "sign-in" | "failed";

/** A coding agent the computer can start over ACP (Agent Client Protocol), or could once installed. */
export interface AcpAgentInfo {
  id: string; // "claude", "codex"
  name: string;
  /** How the computer starts it, for display ("npx -y @agentclientprotocol/claude-agent-acp@0.113.0"). */
  command: string;
  status: AgentStatus;
  /** With "failed": the agent's own words. */
  detail?: string;
  /** Not one OpenBot knows: its owner added it on that computer. */
  added?: boolean;
}

/** Whether bots may be given this agent: it is there (a sign-in it needs is said when it is used). */
export const agentUsable = (a: AcpAgentInfo) => a.status !== "missing";

export interface BrowserCapability {
  engine: "chrome" | "msedge" | "chromium";
  executable: string;
  /** Its major version, when it can be read without starting it. */
  version?: string;
}

export interface DesktopCapability {
  driver: "macos" | "xdotool" | "windows";
  /** Logical screen size and the device-pixel scale (2 on Retina). */
  width: number;
  height: number;
  scale: number;
  /** OS permissions to capture the screen and to send mouse and keyboard input. */
  screen: boolean;
  input: boolean;
}

/** One action of a coding agent in a task. `kind` is ACP's: read, edit, execute, search, fetch, ... */
export interface AgentStep {
  id: string;
  title: string;
  kind: string;
  status: "running" | "done" | "failed";
  /** The file it is about, in the working folder. */
  path?: string;
  /** The files it changed, with the lines added and removed. */
  files?: { path: string; added: number; removed: number }[];
}

/** What a computer can do, sent in the hello and whenever it changes. */
export interface ComputerCapabilities {
  tools: ComputerToolName[];
  acp: AcpAgentInfo[];
  browser: BrowserCapability | null;
  desktop: DesktopCapability | null;
  /** The agent can stream its browser or desktop to the bot's owner (live view). */
  view?: boolean;
  /** The agent tells which tabs its bots' browsers have open. */
  tabs?: boolean;
  /** The agent can connect to its owner's devices directly (the live view as video). */
  link?: boolean;
}

/**
 * A tab of a bot's browser, for its owner. `active`: the bot is on it. `needs`: it needs a person
 * ("dialog": the page asks something; "check": it wants to know that you are human; "stopped":
 * the page crashed or does not answer).
 */
export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  active?: boolean;
  needs?: "dialog" | "check" | "stopped";
}

/** The three things a computer gives its bots; its owner can turn each off. */
export const PARTS = ["desktop", "browser", "agents"] as const;
export type Part = (typeof PARTS)[number];

/** What bots get of a computer once its owner turned parts of it off. */
export function withoutParts(caps: ComputerCapabilities, off: readonly Part[]): ComputerCapabilities {
  if (off.length === 0) return caps;
  return {
    ...caps,
    // Without the desktop no bot sees the screen, however it asks.
    ...(off.includes("desktop") ? { desktop: null, tools: caps.tools.filter((t) => t !== "screenshot") } : {}),
    ...(off.includes("browser") ? { browser: null } : {}),
    ...(off.includes("agents") ? { acp: [] } : {}),
  };
}

/** What a computer that speaks protocol 1 can do. */
export const BASIC_CAPABILITIES: ComputerCapabilities = {
  tools: ["shell", "read_file", "write_file", "edit_file", "list_files", "screenshot"],
  acp: [],
  browser: null,
  desktop: null,
};

/** Context the server sends with every tool call. */
export interface ToolCallContext {
  botId: string;
  botName: string;
  /** Working folder of the bot on this computer. May start with `~`. */
  workspace: string;
}

/** What happened during a browser action (Anthropic's browser toolset format; each is reported once). */
export type BrowserStateChange =
  | { type: "tab_opened"; tab_id: string }
  | { type: "download_started"; download_id: string; url: string }
  | { type: "download_completed"; download_id: string; url: string; path?: string; size_bytes?: number }
  | { type: "download_failed"; download_id: string; url: string; error?: string };

/** The browser's tab inventory after a browser action (Anthropic's browser toolset format). */
export interface BrowserStateBlock {
  type: "browser_state";
  tabs: { tab_id: string; title: string; url: string; active?: boolean }[];
  state_changes?: BrowserStateChange[];
}

/** A tab list with its texts changed (vault values hidden), in every place that holds any. */
export function mapBrowserState(b: BrowserStateBlock, text: (s: string) => string): BrowserStateBlock {
  return {
    ...b,
    tabs: b.tabs.map((t) => ({ ...t, title: text(t.title), url: text(t.url) })),
    ...(b.state_changes
      ? {
          state_changes: b.state_changes.map((c) => {
            if (c.type === "tab_opened") return c;
            const url = text(c.url);
            if (c.type === "download_completed") return { ...c, url, ...(c.path ? { path: text(c.path) } : {}) };
            return c.type === "download_failed" && c.error ? { ...c, url, error: text(c.error) } : { ...c, url };
          }),
        }
      : {}),
  };
}

/** What a page asks with a dialog of its own; the page stands still until it is answered. */
export interface PageDialog {
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  /** For a prompt: what its field holds. */
  value?: string;
  site?: string;
}

export type ToolResultContent =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string }
  | BrowserStateBlock;

// ---------- computer -> server ----------

export interface HelloMessage {
  t: "hello";
  protocol: number;
  info: ComputerInfo;
  /** Protocol 2 and later. */
  capabilities?: ComputerCapabilities;
}

/** The computer's capabilities changed (for example a browser was installed). */
export interface CapabilitiesMessage {
  t: "capabilities";
  capabilities: ComputerCapabilities;
}

export interface PingMessage {
  t: "ping";
}

export interface ToolOutputMessage {
  t: "tool.output";
  id: string;
  /** A chunk of live output (stdout/stderr) for the UI. */
  chunk: string;
}

export interface ToolResultMessage {
  t: "tool.result";
  id: string;
  isError: boolean;
  content: ToolResultContent[];
  /** Browser tools report the active tab, so the server knows the site for approvals. */
  meta?: { url?: string; title?: string };
}

/** What a computer-side approval is about. "read" needs no approval. */
export type ApprovalGroup = "shell" | "write" | "browser" | "desktop" | "read";

/**
 * A running tool asks the user for permission, for example a coding agent
 * that wants to run a command. The server answers with approval.response.
 */
export interface ApprovalRequestMessage {
  t: "approval.request";
  id: string;
  callId: string;
  group: ApprovalGroup;
  title: string;
  detail?: string;
  site?: string;
}

export interface ApprovalResponseMessage {
  t: "approval.response";
  id: string;
  allow: boolean;
  /** "always" lets the computer tell the tool not to ask again for this kind of action. */
  scope: "once" | "run" | "always";
}

/** What the coding agent of a running tool call did so far, and what it said. */
export interface AgentStepsMessage {
  t: "agent.steps";
  /** The tool call. */
  id: string;
  steps: AgentStep[];
  reply: string;
}

/** The tabs of a bot's browser, sent when they change; null when the browser is not open. */
export interface BrowserTabsMessage {
  t: "browser.tabs";
  botId: string;
  tabs: BrowserTab[] | null;
}

/** One frame of a live view. */
export interface ViewFrameMessage {
  t: "view.frame";
  id: string;
  seq: number;
  mime: "image/jpeg" | "image/png";
  /** base64 */
  data: string;
  width: number;
  height: number;
}

/** The computer ended a live view for good (capture keeps failing, nothing it may show). */
export interface ViewEndMessage {
  t: "view.end";
  id: string;
  reason: string;
}

/**
 * Why a live view has a picture or not: "live", "no-browser" (the bot's browser is not open;
 * the view waits for it), "not-responding" (the page does not answer; the view keeps asking) or
 * "dialog" (the page asks something and stands still until it is answered).
 */
export type ViewState = "live" | "no-browser" | "not-responding" | "dialog";

/** The computer says what a live view shows now; sent when it changes. */
export interface ViewStateMessage {
  t: "view.state";
  id: string;
  state: ViewState;
  /** What the page asks, with the state "dialog". */
  dialog?: PageDialog;
}

/** What the keyboard goes to on the page someone controls. */
export type FocusField = "none" | "text" | "password";

/** For whoever is in control: what their typing goes into now; sent when it changes. */
export interface ViewFocusMessage {
  t: "view.focus";
  id: string;
  field: FocusField;
}

/** For whoever is in control: the text they copied on the page. */
export interface ViewCopiedMessage {
  t: "view.copied";
  id: string;
  text: string;
}

/**
 * How one end of a link reaches the server's relay: its UDP port (on the address this end
 * already reaches the server at), and a name and password for this end alone.
 */
export interface LinkRelay {
  port: number;
  username: string;
  credential: string;
}

/**
 * What the two ends of a link tell each other, through the server, while they look for a way
 * to each other: what they can send and receive (`sdp`), and each address they can be
 * reached at (`candidate`; null: that was the last one).
 */
export type LinkSignal =
  | { sdp: { type: "offer" | "answer"; sdp: string } }
  | { candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null } | null };

/** Passed on between the two ends of a link, in both directions. */
export interface LinkSignalMessage {
  t: "link.signal";
  id: string;
  signal: LinkSignal;
}

/** The computer says how a link stands: connected (and which way), or over. */
export interface LinkStateMessage {
  t: "link.state";
  id: string;
  state: "connected" | "closed";
  /** With "connected": straight to the device, or through the server's relay. */
  way?: "direct" | "relay";
  reason?: string;
}

/** Checks a signal from the network: known shapes and bounded sizes only. */
export function cleanSignal(raw: unknown): LinkSignal | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
  if (r.sdp !== undefined) {
    const d = (r.sdp ?? {}) as Record<string, unknown>;
    if ((d.type !== "offer" && d.type !== "answer") || !str(d.sdp, 40_000)) return null;
    return { sdp: { type: d.type, sdp: d.sdp as string } };
  }
  if (r.candidate === null) return { candidate: null };
  const c = (r.candidate ?? null) as Record<string, unknown> | null;
  if (!c || typeof c !== "object" || !str(c.candidate, 2000)) return null;
  const index = c.sdpMLineIndex;
  return {
    candidate: {
      candidate: c.candidate as string,
      sdpMid: str(c.sdpMid, 64) ? (c.sdpMid as string) : null,
      sdpMLineIndex: typeof index === "number" && Number.isInteger(index) && index >= 0 && index < 64 ? index : null,
      usernameFragment: str(c.usernameFragment, 256) ? (c.usernameFragment as string) : null,
    },
  };
}

export type ComputerToServer =
  | HelloMessage
  | CapabilitiesMessage
  | PingMessage
  | ToolOutputMessage
  | ToolResultMessage
  | ApprovalRequestMessage
  | AgentStepsMessage
  | BrowserTabsMessage
  | ViewFrameMessage
  | ViewEndMessage
  | ViewStateMessage
  | ViewFocusMessage
  | ViewCopiedMessage
  | LinkSignalMessage
  | LinkStateMessage;

// ---------- server -> computer ----------

export interface WelcomeMessage {
  t: "welcome";
  computerId: string;
  name: string;
}

export interface PongMessage {
  t: "pong";
}

export interface ToolCallMessage {
  t: "tool.call";
  id: string;
  tool: ComputerToolName;
  input: Record<string, unknown>;
  context: ToolCallContext;
  /** Hard limit for the whole call, in seconds. */
  timeoutSeconds: number;
  /** A browser action allowed for this site only: on a page of any other, nothing is done. */
  site?: string;
  /**
   * Vault values the input contains. The agent hides them (shows the label)
   * in its log, the live output and the result.
   */
  redact?: { value: string; label: string }[];
}

export interface ToolCancelMessage {
  t: "tool.cancel";
  id: string;
}

/** Start sending frames of a bot's browser or the desktop; at most `fps` a second, no wider than maxWidth. */
export interface ViewStartMessage {
  t: "view.start";
  id: string;
  botId: string;
  source: "browser" | "desktop";
  /** Show this tab of the browser, wherever the bot is; without it the view follows the bot. */
  tab?: string;
  maxWidth: number;
  fps: number;
}

/** Look again at what this computer can do; its agents too (one not downloaded yet only when named). */
export interface CheckMessage {
  t: "check";
  agent?: string;
}

export interface ViewStopMessage {
  t: "view.stop";
  id: string;
}

/** The owner took a bot's browser, or gave it back: the bot is told what changed meanwhile. */
export interface BrowserControlMessage {
  t: "browser.control";
  botId: string;
  on: boolean;
}

/** The owner, in control, opens a tab, closes one, or sends the one they look at to an address. */
export interface ViewTabMessage {
  t: "view.tab";
  id: string;
  action: "new" | "close" | "go";
  /** The tab to close. */
  tab?: string;
  /** Where to go. */
  url?: string;
}

/** The server passed frame `seq` on; the computer keeps at most two frames unacknowledged. */
export interface ViewAckMessage {
  t: "view.ack";
  id: string;
  seq: number;
}

/** Send the newest picture again: a viewer joined, or one missed it. */
export interface ViewRefreshMessage {
  t: "view.refresh";
  id: string;
}

/**
 * The owner's mouse or keyboard in the view (take over), sent as it happens so the other
 * screen can be used like one's own: where the pointer is (`move`), each press (`down`) and
 * release (`up`) of a button, with `count` 2 for the second press of a double click and
 * `mods` for Shift, Control, Alt or Meta held with it. `click` is a whole press and release
 * in one (a tap).
 */
export interface ViewInputMessage {
  t: "view.input";
  id: string;
  input:
    | { kind: "click"; x: number; y: number; button?: "left" | "right"; count?: number }
    | { kind: "down"; x: number; y: number; button?: "left" | "right"; count?: number; mods?: string[] }
    | { kind: "up"; x: number; y: number; button?: "left" | "right"; count?: number }
    | { kind: "move"; x: number; y: number }
    | { kind: "scroll"; x: number; y: number; dx: number; dy: number }
    | { kind: "type"; text: string }
    | { kind: "key"; key: string }
    /** The answer to what the page asks; only with the state "dialog". */
    | { kind: "dialog"; accept: boolean; text?: string };
}

export type ServerToComputer =
  | WelcomeMessage
  | PongMessage
  | ToolCallMessage
  | ToolCancelMessage
  | ApprovalResponseMessage
  | CheckMessage
  | ViewStartMessage
  | ViewStopMessage
  | ViewAckMessage
  | ViewRefreshMessage
  | ViewTabMessage
  | BrowserControlMessage
  | ViewInputMessage
  | LinkOpenMessage
  | LinkSignalMessage
  | LinkCloseMessage;

/**
 * A device of the computer's owner wants a direct connection (a link): the computer makes
 * its end and offers. `relayOnly` forbids every direct way (tests).
 */
export interface LinkOpenMessage {
  t: "link.open";
  id: string;
  relay: LinkRelay | null;
  relayOnly?: boolean;
}

/** The device left, or the link is not allowed any more. */
export interface LinkCloseMessage {
  t: "link.close";
  id: string;
}

export function parseJson<T>(raw: string | Buffer | ArrayBuffer | Uint8Array): T | null {
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw as ArrayBuffer);
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
