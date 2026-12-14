// Messages exchanged between the OpenBot server and a computer agent.
//
// Each computer keeps ONE persistent WebSocket to the server
// (`/api/computer/ws`, `Authorization: Bearer <computer token>`). The server
// never connects to a computer; every tool call travels down that socket and
// its output comes back up the same socket.

import type { BrowserWhy } from "./browser-steps.ts";
import type { DesktopNote, DesktopToolSpec } from "./desktop.ts";

/**
 * Version 3: a picture in a tool result goes by its own upload (`POST /api/computer/pictures`) and the
 * result names it; inside the socket it held the heartbeats behind it. Older agents are told to update.
 */
export const PROTOCOL_VERSION = 3;
export const SUPPORTED_PROTOCOLS = [3];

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
  | "restart_browser"
  | "desktop"
  | "send_files";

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
  /** It is the browser OpenBot brought (Chrome for Testing): this computer had none. */
  own?: boolean;
}

/**
 * A computer that has no browser gets one from OpenBot: how far that is, why it failed, or
 * that it is there and cannot start, because the system lacks libraries it needs (`lacks`;
 * `known`: OpenBot knows how to add them there, so the app shows the command that does).
 */
export type OwnBrowserNote =
  | { state: "getting"; percent: number }
  | { state: "failed"; reason: string }
  | { state: "lacks"; known: boolean };

/**
 * A Linux computer without a screen gets one of OpenBot's own, in memory. Said only while it
 * has none: the programs it is made of are not there (`lacks`, by name; `known` as above),
 * or it did not start.
 */
export type OwnScreenNote = { state: "missing"; lacks: string[]; known: boolean } | { state: "failed"; reason: string };

export interface DesktopCapability {
  driver: "macos" | "x11" | "windows";
  /** Logical screen size and the device-pixel scale (2 on Retina). */
  width: number;
  height: number;
  scale: number;
  /** OS permissions to capture the screen and to send mouse and keyboard input. */
  screen: boolean;
  input: boolean;
  /** A screen of OpenBot's own, in memory: this computer has no other. */
  own?: boolean;
  /**
   * Cua Driver's tools for apps on this desktop (src/shared/desktop.ts); none while it is not running here.
   */
  tools?: DesktopToolSpec[];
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
  /** The agent can show its desktop as video (it has a screen that can be seen, and a browser to make the video). */
  stream?: boolean;
  /** The agent can be asked whether there is a direct way between it and a device of its owner's. */
  way?: boolean;
  /** Without a browser of its own: OpenBot's is on its way, could not be fetched, or cannot start. */
  ownBrowser?: OwnBrowserNote;
  /** Without a screen: why OpenBot's own is not there. */
  ownScreen?: OwnScreenNote;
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
  /** `page`: the page after a browser script, which a chat's step shows apart (marked on the server). */
  { type: "text"; text: string; page?: true } | { type: "image"; mediaType: PictureType; data: string } | BrowserStateBlock;

/** The pictures a tool result can hold. */
export const RESULT_PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
/** The most one picture's upload may carry: the server takes no larger request (`maxRequestBodySize`). */
export const PICTURE_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
export type PictureType = (typeof RESULT_PICTURE_TYPES)[number];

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

/** A tool result's parts as the computer sends them: each picture by the id its upload got. */
export type SentResultContent = Exclude<ToolResultContent, { type: "image" }> | { type: "image"; mediaType: PictureType; picture: string };

export interface ToolResultMessage {
  t: "tool.result";
  id: string;
  isError: boolean;
  content: SentResultContent[];
  /** Browser tools report the active tab, so the server knows the site for approvals; desktop tools what they were about. */
  /** `files`: those a send_files result names, by the ids their uploads got (the server reads the rest from them). */
  meta?: { url?: string; title?: string; desktop?: DesktopNote; browser?: BrowserMeta; files?: { id: string; name?: string }[] };
}

/**
 * A file a bot sent its user with its answer (`send_files`, the canvas's "A bot sends you a picture or a file"):
 * uploaded by the computer on its own (`POST /api/computer/files`), named in the result by its id. What the
 * server keeps of it is read from what it stored, never from what a result says.
 */
export interface BotFile {
  id: string;
  name: string;
  mediaType: string;
  bytes: number;
  width?: number;
  height?: number;
}

/** A file a bot sends is at most this big, and it sends at most this many in one call. */
export const SENT_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const SENT_FILES_MAX = 10;

/** What a browser action tells besides its text: why it could not happen, what a page asks, what else happened. */
export interface BrowserMeta {
  why?: BrowserWhy;
  /** A page waits for an answer to this (alert, confirm, prompt, leaving). */
  asks?: string;
  /** What the bot was not told yet: a page asking for files, a check that a person is there, its user's actions. */
  notes?: string[];
  /** wait_for: whether the text showed. */
  seen?: boolean;
  /** The element the action was on (a ref, or the focused one), as the page names it, read right before it. */
  target?: { role: string; name?: string };
  /** dialog: what the page had asked. */
  asked?: string;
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

/** The computer ended a live view for good (it has no browser, the view could not start). */
export interface ViewEndMessage {
  t: "view.end";
  id: string;
  reason: string;
}

/**
 * What a view of a bot's browser shows: "live" (the page, as video), "no-browser" (the bot's
 * browser is not open; the view waits for it), "not-responding" (the page does not answer; the
 * view keeps asking) or "dialog" (the page asks something and stands still until it is answered).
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
 * How one side of a live view reaches the server's relay: its UDP port (on the address this
 * side already reaches the server at), and a name and password for this side alone.
 */
export interface RelaySide {
  port: number;
  /** Its TCP port, for a side on a network that lets no UDP through; missing when the relay has none. */
  tcpPort?: number;
  username: string;
  credential: string;
}

/** The computer answers a view's offer: the video is on its way. */
export interface StreamAnswerMessage {
  t: "stream.answer";
  id: string;
  sdp: string;
}

/** The computer's answer for a check of the way: every address it can be tried at; it answers there for a few seconds. */
export interface WayAnswerMessage {
  t: "way.answer";
  id: string;
  sdp: string;
}

/** The computer could not take part in a check of the way. */
export interface WayFailedMessage {
  t: "way.failed";
  id: string;
  reason: string;
}

/** The video could not start for a viewer, or stopped on the computer. */
export interface StreamEndedMessage {
  t: "stream.ended";
  id: string;
  reason: string;
  /** Asking again can help (what makes the video stopped by itself and starts again when asked). */
  again?: boolean;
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
  | ViewEndMessage
  | ViewStateMessage
  | ViewFocusMessage
  | ViewCopiedMessage
  | StreamAnswerMessage
  | WayAnswerMessage
  | WayFailedMessage
  | StreamEndedMessage;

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

/**
 * Someone looks at a bot's browser: the computer says what there is to see (`view.state`) for as
 * long as the view is open, and has the pictures of that tab ready for the video of whoever
 * watches (`stream.offer` with this view).
 */
export interface ViewStartMessage {
  t: "view.start";
  id: string;
  botId: string;
  /** Show this tab of the browser, wherever the bot is; without it the view follows the bot. */
  tab?: string;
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

/** The owner, in control, answers what the page asks with a dialog of its own (the state "dialog"). */
export interface ViewDialogMessage {
  t: "view.dialog";
  id: string;
  accept: boolean;
  /** What they typed, for a prompt. */
  text?: string;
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
  | ViewTabMessage
  | ViewDialogMessage
  | BrowserControlMessage
  | StreamOfferMessage
  | StreamViewMessage
  | StreamControlMessage
  | StreamEndMessage
  | WayCheckMessage;

/**
 * A viewer asks for video: its offer (what it can receive, and every address it has), and this
 * side's names for the relay. With `view` it is the video of that view of a bot's browser, made
 * by the bot's browser itself; without, the video of this computer's desktop.
 */
export interface StreamOfferMessage {
  t: "stream.offer";
  id: string;
  sdp: string;
  relay: RelaySide | null;
  view?: string;
}

/** A viewer of a bot's browser looks at another of its views (another tab): its video shows that one from now on. */
export interface StreamViewMessage {
  t: "stream.view";
  id: string;
  view: string;
}

/**
 * This viewer is in control of a bot's browser, or no longer: only while it is does the
 * computer apply the mouse and keyboard that arrive with its video. What it held down is let go
 * when control ends.
 */
export interface StreamControlMessage {
  t: "stream.control";
  id: string;
  on: boolean;
}

/** The viewer left: its video ends. */
export interface StreamEndMessage {
  t: "stream.end";
  id: string;
}

/**
 * A device of the owner's asks whether there is a direct way between it and this computer: its
 * offer (the name and password of its side for this check, and every address it can be tried
 * at), and where this computer can ask at which address the server sees it (the relay's UDP
 * port, on the host it reaches the server at). No video is made for it.
 */
export interface WayCheckMessage {
  t: "way.check";
  id: string;
  sdp: string;
  seenBy: { port: number } | null;
}

/** A message's JSON, from text or bytes (a Buffer is a Uint8Array). */
export function parseJson<T>(raw: string | ArrayBuffer | Uint8Array): T | null {
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw as ArrayBuffer);
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
