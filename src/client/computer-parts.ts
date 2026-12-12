// What a computer's three parts (desktop, browser, agents) say about themselves, in the card, the
// view and Settings: always the same three in the same order, and each gap in plain words.

import type { AgentRunDTO, ApprovalDTO, BotDTO, ComputerDTO } from "../shared/api.ts";
import { type AcpAgentInfo, agentUsable, type BrowserTab, type Part } from "../shared/protocol.ts";
import { timeAgo } from "./transcript.ts";

export interface PartState {
  text: string;
  /** It needs its owner (amber). */
  need?: boolean;
  /** The one button. */
  action?: "watch" | "fix" | "open" | "add";
}

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function desktopState(c: ComputerDTO): PartState {
  if (c.off.includes("desktop")) return { text: "Turned off in Settings" };
  const d = c.capabilities.desktop;
  if (!d) {
    // A Linux server gets a screen of OpenBot's own: it did not start, or could be added.
    const own = c.capabilities.ownScreen;
    if (own?.state === "failed") return { text: "Its screen did not start", need: true, action: "fix" };
    // No screen is not a fault: it is not amber, and "Add" offers one.
    return { text: "This computer has no screen", ...(own?.state === "missing" && own.known ? { action: "add" as const } : {}) };
  }
  const mac = c.platform === "darwin";
  if (!d.screen) return { text: mac ? "macOS blocks screen recording" : "OpenBot cannot see its screen", need: true, action: "fix" };
  if (!d.input) return { text: mac ? "macOS blocks mouse and keyboard" : "OpenBot cannot use its mouse", need: true, action: "fix" };
  if (!c.capabilities.view) return { text: "Watching is turned off there" };
  return { text: "Screen and mouse", action: "watch" };
}

/** `tabs`: null while the browser is not open, undefined while nothing is known yet. */
export function browserState(c: ComputerDTO, tabs: BrowserTab[] | null | undefined): PartState {
  if (c.off.includes("browser")) return { text: "Turned off in Settings" };
  if (!c.capabilities.browser) {
    // A computer without one gets a browser of OpenBot's own: on its way, or why not.
    const own = c.capabilities.ownBrowser;
    if (own?.state === "getting") return { text: `Getting a browser for bots… ${own.percent}%` };
    if (own?.state === "failed") return { text: "Could not get a browser", need: true, action: "fix" };
    if (own?.state === "lacks") return { text: "Chrome cannot start here", need: true, action: "fix" };
    return { text: "No Chrome, Edge or Chromium found", need: true, action: "fix" };
  }
  if (!c.capabilities.tabs) return { text: "Update OpenBot there to see its tabs", action: c.capabilities.view ? "watch" : undefined };
  if (tabs === undefined) return { text: "" };
  if (tabs === null) return { text: "Not open now", action: "open" };
  return { text: `${many(tabs.length, "tab")} open` };
}

export interface AgentState {
  agent: AcpAgentInfo;
  /** This bot's task with it, while it works. */
  run: AgentRunDTO | null;
  kind: "ready" | "working" | "asks" | "needs" | "checking" | "new";
  label: string;
}

/** What an agent asks its owner now, or undefined. */
export const askOf = (run: AgentRunDTO, approvals: ApprovalDTO[]) =>
  approvals.find((a) => a.botId === run.botId && a.toolUseId === run.toolUseId && a.tool === "computer_request");

/** A bot's agents on its computer: first what they do for it, else how they stand. */
export function agentStates(c: ComputerDTO, bot: BotDTO, runs: AgentRunDTO[], approvals: ApprovalDTO[]): AgentState[] {
  return c.capabilities.acp.filter(agentUsable).map((agent) => {
    const run = runs.find((r) => r.botId === bot.id && r.agent === agent.id && r.status === "working") ?? null;
    if (run && askOf(run, approvals)) return { agent, run, kind: "asks", label: "Asks you" };
    if (run) return { agent, run, kind: "working", label: "Working" };
    return { agent, run, ...STANDS[agent.status] };
  });
}

const STANDS: Record<AcpAgentInfo["status"], Pick<AgentState, "kind" | "label">> = {
  ready: { kind: "ready", label: "Ready" },
  "sign-in": { kind: "needs", label: "Sign in" },
  failed: { kind: "needs", label: "Does not start" },
  checking: { kind: "checking", label: "Checking" },
  unchecked: { kind: "new", label: "Not checked" },
  new: { kind: "new", label: "Not used yet" },
  missing: { kind: "new", label: "Not installed" },
};

export function agentsState(c: ComputerDTO, states: AgentState[]): PartState {
  if (c.off.includes("agents")) return { text: "Turned off in Settings" };
  if (states.length === 0) return { text: "None installed", action: "add" };
  const count = (kind: AgentState["kind"]) => states.filter((s) => s.kind === kind).length;
  const parts = [
    [count("ready"), "ready"],
    [count("working"), "working"],
    [count("asks"), count("asks") === 1 ? "asks you" : "ask you"],
    [count("needs"), count("needs") === 1 ? "needs you" : "need you"],
    [count("checking"), "checking"],
    [count("new"), "not used yet"],
  ] as const;
  return {
    text: parts
      .filter(([n]) => n > 0)
      .map(([n, what]) => `${n} ${what}`)
      .join(", "),
  };
}

/** What comes back when an offline computer is online again. */
export function backOnline(c: ComputerDTO): string {
  const agents = c.capabilities.acp.filter(agentUsable).length;
  const list = [
    c.capabilities.desktop ? "desktop" : "",
    c.capabilities.browser ? "browser" : "",
    agents ? many(agents, "agent") : "",
  ].filter(Boolean);
  if (list.length === 0) return "Its bots work again when it is online.";
  const text = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0];
  return `${text[0].toUpperCase()}${text.slice(1)} ${list.length > 1 || agents > 1 ? "come" : "comes"} back when it is online.`;
}

/** How many things of a computer need its owner (Settings' list). */
export function needsCount(c: ComputerDTO): number {
  const d = desktopState(c);
  const agents = c.off.includes("agents") ? 0 : c.capabilities.acp.filter((a) => a.status === "sign-in" || a.status === "failed").length;
  return (d.need ? 1 : 0) + (browserState(c, null).need ? 1 : 0) + agents;
}

/** The part the view opens with: where the bot is working, else the first it can show. */
export function firstPart(c: ComputerDTO | null, bot: BotDTO, runs: AgentRunDTO[]): Part {
  if (runs.some((r) => r.botId === bot.id && r.status === "working")) return "agents";
  if (c?.capabilities.browser) return "browser";
  return c?.capabilities.desktop?.screen ? "desktop" : "browser";
}

/** Whether a computer has anything to watch now. */
export const canWatch = (c: ComputerDTO | null) =>
  !!c?.online &&
  ((c.capabilities.view && !!(c.capabilities.browser || c.capabilities.desktop?.screen)) || c.capabilities.acp.some(agentUsable));

/** The commands that pair a computer with a code, each under what it is for. */
export function pairCommands(server: string, code: string, installer: boolean): { label: string; text: string }[] {
  return [
    ...(installer ? [{ label: "Install and connect (macOS, Linux)", text: `curl -fsSL ${server}/install.sh | sh -s -- ${code}` }] : []),
    { label: "With the agent already installed", text: `openbot-computer join ${server} ${code}` },
    { label: "From a clone of the OpenBot repository", text: `bun src/computer/main.ts join ${server} ${code}` },
  ];
}

// ---------- a computer in Settings ----------

export function osLabel(c: Pick<ComputerDTO, "platform" | "arch">): string {
  const os = c.platform === "darwin" ? "macOS" : c.platform === "win32" ? "Windows" : c.platform === "linux" ? "Linux" : (c.platform ?? "");
  return [os, c.arch].filter(Boolean).join(" ");
}

/** "used by Writer and Ops" */
function usedBy(bots: BotDTO[]): string {
  if (bots.length === 0) return "no bots";
  const names = bots.map((b) => b.name);
  return `used by ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}`;
}

/** "Online, macOS, used by Writer and Ops": a computer on one line. */
export function computerSummary(c: ComputerDTO, bots: BotDTO[]): string {
  const os = c.platform ? osLabel({ platform: c.platform, arch: null }) : "";
  return [c.online ? "Online" : c.lastSeen ? `Offline, last seen ${timeAgo(c.lastSeen)}` : "Not connected yet", os, usedBy(bots)]
    .filter(Boolean)
    .join(", ");
}

export const needsWords = (n: number) => (n === 1 ? "1 thing needs you" : `${n} things need you`);

const BROWSERS = { chrome: "Google Chrome", msedge: "Microsoft Edge", chromium: "Chromium" };

/** The browser bots use there, as what it is: "Google Chrome 158", or the one OpenBot brought. */
export const browserName = (b: NonNullable<ComputerDTO["capabilities"]["browser"]>) =>
  [b.own ? "Chrome for Testing" : BROWSERS[b.engine], b.version].filter(Boolean).join(" ");

/** How an agent stands on its computer: its dot, the words under it, and what is said at its end. */
export const AGENT_STANDS: Record<AcpAgentInfo["status"], { dot: "" | "need" | "off"; hint: string; note?: string }> = {
  ready: { dot: "", hint: "Signed in on this computer", note: "Ready" },
  "sign-in": { dot: "need", hint: "Not signed in" },
  failed: { dot: "need", hint: "Does not start" },
  checking: { dot: "off", hint: "Started to see how it stands", note: "Checking" },
  unchecked: { dot: "off", hint: "Not checked" },
  new: { dot: "off", hint: "Not used yet: it downloads when first used" },
  missing: { dot: "off", hint: "Not installed" },
};

/** An agent's words under its name. */
export function agentHint(a: AcpAgentInfo): string {
  const hint = a.status === "failed" && a.detail ? a.detail : AGENT_STANDS[a.status].hint;
  return a.id === "claude" && a.status !== "failed" ? `Claude Agent SDK. ${hint}` : hint;
}

/** What to run on a computer, seen from another device: a program is never added from far away. */
export interface ComputerCommand {
  title: string;
  text: string;
  command: string;
}

export const COMMANDS = {
  signIn: (c: ComputerDTO, a: AcpAgentInfo): ComputerCommand => ({
    title: `Sign in to ${a.name}`,
    text: `Run this on ${c.name}. It opens the sign-in page there.`,
    command: `openbot-computer agents sign-in ${a.id}`,
  }),
  install: (c: ComputerDTO, a: AcpAgentInfo): ComputerCommand => ({
    title: `Install ${a.name}`,
    text: `Run this on ${c.name}. It needs Node.js there.`,
    command: `openbot-computer agents install ${a.id}`,
  }),
  addAgent: (c: ComputerDTO): ComputerCommand => ({
    title: "Add an agent",
    text: `Run this on ${c.name}, with its name and the command that starts it. It runs as you: add only programs you trust.`,
    command: 'openbot-computer agents add Goose "goose acp"',
  }),
  screen: (c: ComputerDTO, lacks: string[]): ComputerCommand => ({
    title: `A screen for ${c.name}`,
    text: `Run this on ${c.name}. It installs what is missing from the system's packages (${lacks.join(" and ")}) and asks for your password there. OpenBot then starts a screen of its own.`,
    command: "openbot-computer install-packages",
  }),
  libraries: (c: ComputerDTO): ComputerCommand => ({
    title: "Libraries for Chrome",
    text: `Run this on ${c.name}. It installs the libraries and fonts Chrome needs from the system's packages and asks for your password there. The browser is then found by itself.`,
    command: "openbot-computer install-packages",
  }),
};

// ---------- tabs ----------

const SITE_COLORS = ["#5b5bd6", "#4b5563", "#0b7a75", "#b4432f", "#8a5a14", "#7a3e9d", "#2563a8", "#3f6b35"];

function urlOf(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** A site's letter and colour: its own picture would have to be fetched from it. */
export function siteMark(raw: string): { letter: string; color: string } {
  const host = urlOf(raw)?.host.replace(/^www\./, "") ?? "";
  let seed = 0;
  for (const ch of host) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  return host ? { letter: host[0].toUpperCase(), color: SITE_COLORS[seed % SITE_COLORS.length] } : { letter: "", color: SITE_COLORS[1] };
}

/** An address as a person reads it: without https:// and a lone slash. */
export function readableUrl(raw: string): string {
  const url = urlOf(raw);
  if (!url) return raw === "about:blank" ? "" : raw;
  return `${url.host}${url.pathname === "/" ? "" : url.pathname}${url.search}`.replace(/^www\./, "");
}

/** What was typed as an address: with a scheme, or null when it is none. */
export function typedUrl(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  const url = urlOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
  return url && (url.hostname.includes(".") || url.hostname === "localhost" || url.hostname.startsWith("[")) ? url.toString() : null;
}

/** A tab's name in a list. */
export const tabTitle = (t: BrowserTab) => t.title || readableUrl(t.url) || "New tab";

export const tabNeed = (t: BrowserTab) => (t.needs === "stopped" ? "Not responding" : t.needs ? "Asks you" : "");

// ---------- an agent's steps ----------

/** A step in words, with the part of it that is code. */
export function stepText(s: AgentRunDTO["steps"][number]): { verb: string; code: string; tail: string } {
  const bare = s.title.replace(/^`|`$/g, "");
  const failed = s.status === "failed" ? ", failed" : "";
  const files = s.files ?? [];
  if (s.kind === "execute") return { verb: s.status === "done" ? "Ran" : "Run", code: bare, tail: failed };
  if (s.kind === "edit" && files.length === 1) return { verb: s.status === "done" ? "Edited" : "Edit", code: files[0].path, tail: failed };
  if (s.kind === "edit" && files.length > 1)
    return { verb: `${s.status === "done" ? "Edited" : "Edit"} ${files.length} files`, code: "", tail: failed };
  if (s.kind === "read" && s.path) return { verb: "Read", code: s.path, tail: failed };
  return { verb: bare, code: "", tail: failed };
}

/** How a task ended: "Done in 4 min, 1 file changed". */
export function runEnd(r: AgentRunDTO): string {
  if (r.status !== "done" || r.endedAt === null) return "";
  const s = Math.max(1, Math.round((r.endedAt - r.startedAt) / 1000));
  const time = s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 360) / 10} h`;
  const files = new Set(r.steps.flatMap((x) => (x.status === "done" ? (x.files ?? []).map((f) => f.path) : []))).size;
  return `Done in ${time}${files ? `, ${many(files, "file")} changed` : ""}`;
}
