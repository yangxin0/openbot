// App state and the live connection to the server.

import { useSyncExternalStore } from "react";
import type {
  AgentRunDTO,
  ApprovalDTO,
  BotDTO,
  ChannelDTO,
  ComputerDTO,
  ConfigDTO,
  Decision,
  FreshCopy,
  Have,
  InboxDTO,
  LiveFrame,
  MemoryDTO,
  MessageDTO,
  MessagePage,
  RoutineDTO,
  SectionDTO,
  ServerEvent,
  TemplateDTO,
  ThreadDTO,
  UserDTO,
  VaultRequestDTO,
} from "../shared/api.ts";
import { type BrowserNote, withChange } from "../shared/browser-steps.ts";
import { follow } from "../shared/changes.ts";
import type { FileLink, SentFile } from "../shared/message-files.ts";
import type { PictureLink } from "../shared/message-pictures.ts";
import { previewText } from "../shared/preview.ts";
import type { BrowserTab } from "../shared/protocol.ts";
import { ApiError, api, errorText } from "./api.ts";
import { type ChatPicture, chatFile, chatPicture, forgetPictures } from "./chat-pictures.ts";
import { type ChatNote, type CopyWrite, history, savedPictures } from "./history.ts";
import { type Mood, type MoodFacts, moodOf } from "./moods.ts";
import type { BotEyes } from "./picture-look.ts";
import { platform } from "./platform.ts";
import { applySynced, catchUp, mergeById, PAGE } from "./sync.ts";

export const MAIN = "main";

export interface Streaming {
  text: string;
  thinking: string;
}

/** Messages and streams are kept per bot thread: "<botId>|<threadId>". */
export const tkey = (botId: string, threadId: string) => `${botId}|${threadId}`;

export interface State {
  user: UserDTO | null | undefined; // undefined: not checked yet
  signupOpen: boolean;
  config: ConfigDTO | null;
  computers: ComputerDTO[];
  bots: BotDTO[];
  /** The sections you made in your list of bots, in your order. */
  sections: SectionDTO[];
  approvals: ApprovalDTO[];
  messages: Record<string, MessageDTO[]>;
  hasMore: Record<string, boolean>;
  /** Chats whose earlier messages are being asked for. */
  earlier: Record<string, true>;
  /** Queued input per bot, all threads (each item names its thread). */
  inbox: Record<string, InboxDTO[]>;
  streaming: Record<string, Streaming>;
  toolOutput: Record<string, string>;
  /** What each running browser script has done so far, by its tool call. */
  toolProgress: Record<string, BrowserNote>;
  threads: Record<string, ThreadDTO[]>;
  memories: Record<string, MemoryDTO[]>;
  routines: Record<string, RoutineDTO[]>;
  /** Yours first, then the gallery; loaded when needed. */
  templates: TemplateDTO[];
  /** Bots waiting for you to put a secret into the vault. */
  vaultRequests: VaultRequestDTO[];
  /** Channels per bot, loaded when its settings open. */
  channels: Record<string, ChannelDTO[]>;
  /** The tabs of bots' browsers (null: not open), loaded when they are first shown. */
  tabs: Record<string, BrowserTab[] | null>;
  /** What coding agents do, per computer, newest first; loaded when first shown. */
  agentRuns: Record<string, AgentRunDTO[]>;
  /** The live connection is open. Nothing on screen says so (a chat has no online or offline). */
  live: boolean;
  /** A picture on its way also says its size (Settings, General; kept on this device like the theme). */
  pictureSizes: boolean;
  /** Bots' eyes: every bot looking up, or each its own look (kept on this device like the theme). */
  botEyes: BotEyes;
  /** What you sent that is not in its chat as a message yet, oldest first. */
  outbox: Outgoing[];
  /** A message you took back to change: the box of its bot's chat takes it. */
  editing: Outgoing | null;
  /** Bots you pressed Stop for: the run that is being stopped. */
  stopping: Record<string, string>;
  /** Cards you answered: your answer on its way. */
  answering: Record<string, Decision>;
  toast: { text: string; kind: "error" | "info" } | null;
}

/**
 * A message you sent, from the moment you press Send until it is a message of its chat (the
 * canvas's "A message on its way" board). It carries its own id, so it can be sent again
 * after a lost answer without ever becoming two messages.
 */
export interface Outgoing {
  /** Its own id, from this device. */
  id: string;
  botId: string;
  text: string;
  timezone: string;
  images?: { mediaType: "image/jpeg" | "image/png"; data: string }[];
  files?: SentFile[];
  /** When you pressed Send. */
  at: number;
  /** The server has it. */
  sent?: boolean;
  /** It waits there for the bot, which is busy. */
  waiting?: boolean;
  /** The server said no, in its words. */
  refused?: string;
}

const PICTURE_SIZES = "openbot.pictureSizes";
const BOT_EYES_KEY = "openbot.botEyes";

/** What this device chose; one that never chose shows every bot looking up. */
function readBotEyes(): BotEyes {
  return platform().setting(BOT_EYES_KEY) === "own" ? "own" : "up";
}

function readPictureSizes(): boolean {
  return platform().setting(PICTURE_SIZES) === "1";
}

let state: State = {
  user: undefined,
  signupOpen: false,
  config: null,
  computers: [],
  sections: [],
  bots: [],
  approvals: [],
  messages: {},
  hasMore: {},
  earlier: {},
  inbox: {},
  tabs: {},
  agentRuns: {},
  streaming: {},
  toolOutput: {},
  toolProgress: {},
  threads: {},
  memories: {},
  routines: {},
  templates: [],
  vaultRequests: [],
  channels: {},
  live: false,
  pictureSizes: readPictureSizes(),
  botEyes: readBotEyes(),
  outbox: [],
  editing: null,
  stopping: {},
  answering: {},
  toast: null,
};

const listeners = new Set<() => void>();

/** Calls fn after every change of the state; returns a function that stops it. */
export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState(): State {
  return state;
}

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => select(state),
  );
}

/** Bots' eyes on this device: the pictures change at once. */
export function setBotEyes(eyes: BotEyes) {
  // Without storage it holds until the app is closed.
  platform().setSetting(BOT_EYES_KEY, eyes);
  setState({ botEyes: eyes });
}

/** Whether a picture on its way says its size too. */
export function setPictureSizes(on: boolean) {
  // Without storage it holds until the app is closed.
  platform().setSetting(PICTURE_SIZES, on ? "1" : "0");
  setState({ pictureSizes: on });
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, kind: "error" | "info" = "error") {
  setState({ toast: { text, kind } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), 6000);
}

// ---------- loading ----------

/**
 * What the app shows at once when it starts on this device, before the server answers: how
 * things were at the number the copy stands for ("have", saved in the same write).
 */
interface Snapshot {
  user: UserDTO;
  config: ConfigDTO | null;
  bots: BotDTO[];
  computers: ComputerDTO[];
  /** A copy saved before the list had sections has none. */
  sections?: SectionDTO[];
  // A copy saved before the numbered changes has none of these, and stands for no number.
  approvals?: ApprovalDTO[];
  vaultRequests?: VaultRequestDTO[];
  inbox?: Record<string, InboxDTO[]>;
  newest?: Record<string, number>;
}

let offlineTries = 0;

/** A fetch that never reached the server (fetch rejects with a TypeError then). */
const unreachable = (err: unknown) => err instanceof TypeError;

export async function loadSession() {
  if (state.user === undefined) {
    const saved = await history.all();
    const session = saved.get("session") as Snapshot | undefined;
    if (session?.user && state.user === undefined) {
      // Which bots work is told when the app goes live; until then none is shown as working.
      const bots = session.bots.map((b) => ({ ...b, state: "idle" as const, activeThread: null, run: null }));
      // What you sent and the server did not have yet goes out again by itself.
      const out = `${session.user.id}|out|`;
      const outbox = [...saved].filter(([key]) => key.startsWith(out)).map(([, value]) => value as Outgoing);
      setState({
        user: session.user,
        config: session.config,
        bots,
        computers: session.computers,
        sections: session.sections ?? [],
        approvals: session.approvals ?? [],
        vaultRequests: session.vaultRequests ?? [],
        inbox: session.inbox ?? {},
        outbox: outbox.sort((a, b) => a.at - b.at),
      });
      // The chats this device keeps, and how far each is complete.
      const prefix = `${session.user.id}|bot|`;
      for (const [key, value] of saved) if (key.startsWith(prefix)) notes.set(key.slice(prefix.length), value as ChatNote);
      // The copy stands for a number when it was saved with one: the app goes on from there.
      const number = saved.get("have") as Have | undefined;
      if (number && session.newest) {
        have = number;
        newest = session.newest;
      }
    }
  }
  let s: { user: UserDTO | null; signupOpen: boolean };
  try {
    s = await api.get("/api/session");
  } catch (err) {
    if (!unreachable(err) || !state.user) throw err;
    // Not reached: keep showing what this device saved, and try again.
    setTimeout(() => void loadSession().catch(() => {}), Math.min(15_000, 1000 * 2 ** offlineTries++));
    return;
  }
  offlineTries = 0;
  // Signed out on the server, or someone else signed in: the copy is not theirs.
  if (!s.user || (state.user && state.user.id !== s.user.id)) await forgetDevice();
  setState({ user: s.user, signupOpen: s.signupOpen });
  if (s.user) await loadAll();
}

/** The bot whose chat with you is open. */
let openChat: string | null = null;
export function chatOpened(botId: string | null) {
  openChat = botId;
}

/** The bot whose chat you are looking at: what it writes is read, before its mark is set. */
export const chatInView = () => (platform().looked() ? openChat : null);

/**
 * You are looking at a bot's chat: its replies so far are read. The server keeps the mark
 * (in its own time: the newest reply this page has), so reloads and other devices agree.
 */
export function markRead(botId: string) {
  const bot = state.bots.find((b) => b.id === botId);
  if (!state.user || !bot || !platform().looked()) return;
  const list = state.messages[tkey(botId, MAIN)];
  const at = Math.max(bot.preview?.at ?? 0, bot.recentReplies[0] ?? 0, list?.[list.length - 1]?.createdAt ?? 0);
  if (at <= (bot.readAt ?? 0)) return;
  setReadAt(botId, at);
  void api.patch(`/api/bots/${botId}`, { readAt: at }).catch(() => {});
}

/**
 * What you keep about a bot in your list (pinned, marked as unread; the canvas's "Right-click
 * on a bot" board). It shows at once; the server is told, and keeps it for every device. If
 * that fails it is put back, and said unless nobody asked (`quiet`).
 */
export async function keepBot(
  botId: string,
  patch: { pinned?: boolean; unread?: boolean; sectionId?: string | null; hidden?: boolean },
  quiet = false,
) {
  const before = state.bots.find((b) => b.id === botId);
  if (!before) return;
  const shown: Partial<BotDTO> = {};
  if (patch.pinned !== undefined) shown.pinned = patch.pinned;
  if (patch.unread !== undefined) shown.markedUnread = patch.unread;
  if (patch.sectionId !== undefined) shown.sectionId = patch.sectionId;
  if (patch.hidden !== undefined) shown.hidden = patch.hidden;
  // "Mark as read" reads what the bot said so far.
  if (patch.unread === false)
    shown.readAt = Math.max(before.readAt ?? 0, before.recentReplies[0] ?? 0, before.preview?.at ?? 0) || before.readAt;
  const put = (values: Partial<BotDTO>) => setState((s) => ({ bots: s.bots.map((b) => (b.id === botId ? { ...b, ...values } : b)) }));
  put(shown);
  try {
    await api.patch(`/api/bots/${botId}`, patch);
  } catch (err) {
    put(Object.fromEntries(Object.keys(shown).map((key) => [key, before[key as keyof BotDTO]])));
    if (!quiet) toast(errorText(err));
  }
}

/** Changes a bot (its model, effort, permissions…); what goes wrong is said. */
export async function patchBot(bot: BotDTO, patch: Record<string, unknown>) {
  try {
    await api.patch(`/api/bots/${bot.id}`, patch);
  } catch (err) {
    toast(errorText(err));
  }
}

/** A new section at the end of your list of bots; null when the server said no (which is said). */
export async function createSection(name: string): Promise<SectionDTO | null> {
  try {
    const made = await api.post<SectionDTO>("/api/sections", { name });
    setState((s) => (s.sections.some((x) => x.id === made.id) ? {} : { sections: [...s.sections, made] }));
    return made;
  } catch (err) {
    toast(errorText(err));
    return null;
  }
}

/** A section's new name, or its new place among your sections (from 0): shown at once, put back on a "no". */
export async function changeSection(id: string, patch: { name?: string; position?: number }) {
  const before = state.sections;
  const section = before.find((s) => s.id === id);
  if (!section) return;
  let next = before.map((s) => (s.id === id && patch.name !== undefined ? { ...s, name: patch.name } : s));
  if (patch.position !== undefined) {
    const moved = next.find((s) => s.id === id) as SectionDTO;
    next = next.filter((s) => s.id !== id);
    next.splice(Math.max(0, Math.min(patch.position, next.length)), 0, moved);
  }
  setState({ sections: next });
  try {
    await api.patch(`/api/sections/${id}`, patch);
  } catch (err) {
    setState({ sections: before });
    toast(errorText(err));
  }
}

/** Deletes a section, after asking. Its bots stay in your list. */
export async function deleteSection(section: SectionDTO) {
  if (!confirm(`Delete the section ${section.name}? Its bots stay in your list.`)) return;
  await api.del(`/api/sections/${section.id}`).catch((err) => toast(errorText(err)));
}

/** A chat was opened: a mark you set by hand ("Mark as unread") goes, on every device. */
export function unmarkOpened(botId: string) {
  const bot = state.bots.find((b) => b.id === botId);
  if (bot?.markedUnread && platform().looked()) void keepBot(botId, { unread: false }, true);
}

/** A later read mark for a bot (marks never go back). */
function setReadAt(botId: string, at: number) {
  setState((s) => ({ bots: s.bots.map((b) => (b.id === botId && at > (b.readAt ?? 0) ? { ...b, readAt: at } : b)) }));
}

/** Deletes everything this device saved (signing out). */
export async function forgetDevice() {
  // What was found about the ways to this account's computers goes too.
  platform().ways?.forget();
  forgetMemory();
  await history.clear();
}

/** What this device holds in memory of an account's chats; its copy is history's. */
function forgetMemory() {
  setState({
    messages: {},
    hasMore: {},
    earlier: {},
    bots: [],
    computers: [],
    sections: [],
    approvals: [],
    vaultRequests: [],
    inbox: {},
    tabs: {},
    agentRuns: {},
    outbox: [],
    editing: null,
    stopping: {},
    answering: {},
  });
  notes.clear();
  have = null;
  newest = null;
  // After emptying the lists: that change asks for a write, which is dropped here.
  dropWrites();
  forgetPictures();
}

/** Signs this device out: the server forgets its session, and the device what it saved. */
export async function signOut() {
  await api.del("/api/session").catch(() => {});
  disconnectLive();
  await forgetDevice();
  setState({ user: null });
}

/**
 * Leaves this server for another (the phone app keeps several, each with its own copy): what waits to be
 * saved goes into this server's copy first, then the live connection ends and what is in memory goes. The
 * copy stays, for when the server is opened again; the next is loaded as at the app's start.
 */
export function leaveServer() {
  if (writing) {
    clearTimeout(writing);
    writeCopy();
  }
  disconnectLive();
  platform().ways?.forget();
  forgetMemory();
  seenSession = [];
  setState({
    user: undefined,
    config: null,
    threads: {},
    memories: {},
    routines: {},
    templates: [],
    channels: {},
    streaming: {},
    toolOutput: {},
    toolProgress: {},
  });
}

/**
 * Starts the app for whoever is signed in: the live connection brings everything it keeps
 * live (a fresh copy, then each change), so no list is asked for on the side.
 */
export async function loadAll() {
  const config = api.get<ConfigDTO>("/api/config").then((config) => setState({ config }));
  connectLive();
  await Promise.all([config, nowLive()]);
}

// ---------- the copy on this device ----------
//
// The app shows what its copy holds, and follows the numbered changes from the number the copy
// stands for (history.ts). What changes is written a moment later, in one write with that
// number: a message as one record, the session only when it changed.

const threadKey = (botId: string, threadId: string) => (state.user ? `${state.user.id}|bot|${botId}|${threadId}` : null);
/** A chat's key in the copy, from its tkey. */
const listKey = (k: string) => (state.user ? `${state.user.id}|bot|${k}` : null);

/**
 * The chats this device keeps (by tkey). `upTo`: the newest message with nothing missing
 * before it, set by pages from the server, and by a message that comes live to a copy that
 * was whole. A copy that lacks earlier messages is not made to look whole by a later one.
 */
const notes = new Map<string, ChatNote>();

let toWrite: CopyWrite = {};
/** Chats whose note changed since the last write. */
const noted = new Set<string>();
/** The session as the listener last saw it, and as it was last written. */
let seenSession: unknown[] = [];
let writtenSession: unknown[] = [];
let writtenSeq = -1;
let writing: ReturnType<typeof setTimeout> | undefined;

function writeSoon() {
  writing ??= setTimeout(writeCopy, 400);
}

/** Drops what was to be written (signing out). */
function dropWrites() {
  clearTimeout(writing);
  writing = undefined;
  toWrite = {};
  noted.clear();
  writtenSession = [];
  writtenSeq = -1;
}

function writeCopy() {
  writing = undefined;
  const user = state.user;
  const w = toWrite;
  toWrite = {};
  if (!user) return noted.clear();
  const lists: [string, unknown][] = [];
  for (const k of noted) {
    const note = notes.get(k);
    if (note) lists.push([`${user.id}|bot|${k}`, note]);
  }
  noted.clear();
  const parts = [
    user,
    state.config,
    state.bots,
    state.computers,
    state.sections,
    state.approvals,
    state.vaultRequests,
    state.inbox,
    newest,
  ];
  if (!parts.every((p, i) => p === writtenSession[i])) {
    writtenSession = parts;
    const session: Snapshot = {
      user,
      config: state.config,
      bots: state.bots,
      computers: state.computers,
      sections: state.sections,
      approvals: state.approvals,
      vaultRequests: state.vaultRequests,
      inbox: state.inbox,
      ...(newest ? { newest } : {}),
    };
    lists.push(["session", session]);
  }
  // The number goes with what it stands for, in the same write.
  if (have && have.seq !== writtenSeq) {
    writtenSeq = have.seq;
    lists.push(["have", have]);
  }
  if (lists.length || w.messages || w.emptied || w.trimmed || w.gone) void history.write({ ...w, lists });
}

// What the session shows changed: it is saved a moment later.
listeners.add(() => {
  if (!state.user) return;
  const parts = [state.user, state.config, state.bots, state.computers, state.sections, state.approvals, state.vaultRequests, state.inbox];
  if (parts.every((p, i) => p === seenSession[i])) return;
  seenSession = parts;
  writeSoon();
});

/** Messages go into the copy of a chat, each as a record of its own. */
function keepMessages(k: string, messages: MessageDTO[]) {
  const list = listKey(k);
  if (!list || !messages.length) return;
  toWrite.messages = [...(toWrite.messages ?? []), ...messages.map((m): [string, MessageDTO] => [list, m])];
  writeSoon();
}

/** A chat's messages leave the copy (it was cleared, or the newest page replaces what was kept). */
function emptyCopy(k: string) {
  const list = listKey(k);
  if (!list) return;
  // What was on its way into the copy goes too.
  toWrite.messages = toWrite.messages?.filter(([l]) => l !== list);
  toWrite.emptied = [...(toWrite.emptied ?? []), list];
  writeSoon();
}

function setNote(k: string, note: ChatNote) {
  notes.set(k, note);
  noted.add(k);
  writeSoon();
}

/** A bot is gone: its chats leave the copy, with their pictures. */
function forgetChats(botId: string) {
  for (const k of [...notes.keys()]) {
    if (!k.startsWith(`${botId}|`)) continue;
    const list = listKey(k);
    emptyCopy(k);
    notes.delete(k);
    noted.delete(k);
    if (!list) continue;
    toWrite.gone = [...(toWrite.gone ?? []), list];
    void savedPictures.deleteBefore(list);
  }
}

/** Forgets saved chats of bots that are gone (and anything else saved under a user's id). */
async function pruneHistory() {
  const user = state.user;
  if (!user) return;
  const bots = new Set(state.bots.map((b) => b.id));
  const prefix = `${user.id}|bot|`;
  const gone: string[] = [];
  for (const key of await history.keys()) {
    if (key === "session" || key === "have") continue;
    const [owner, kind, id] = key.split("|");
    // What waits to be sent stays, also for a bot that is gone: the server says no, in words.
    if (owner === user.id && kind === "out") continue;
    if (owner !== user.id || kind !== "bot" || !bots.has(id)) gone.push(key);
  }
  for (const key of gone) if (key.startsWith(prefix)) notes.delete(key.slice(prefix.length));
  if (gone.length) void history.write({ emptied: gone, gone });
  void savedPictures.prune((list) => {
    const [owner, kind, id] = list.split("|");
    return owner === user.id && kind === "bot" && bots.has(id);
  });
}

/** A message's picture as a chat shows it, kept on this device with the chat. */
export const pictureOf = (botId: string, threadId: string, link: PictureLink): ChatPicture => chatPicture(link, threadKey(botId, threadId));

/** A message's file as a chat opens it, kept on this device with the chat. */
export const fileOf = (botId: string, threadId: string, link: FileLink): ChatPicture => chatFile(link, threadKey(botId, threadId));

/**
 * A request that did not reach the server, with a saved copy shown: not an error worth a
 * notice. The chat goes on showing its copy, and what it missed comes by itself.
 */
function lostOk(err: unknown, shown: unknown[] | undefined) {
  if (unreachable(err) && shown) return;
  throw err;
}

// A list that is asked for can be older than what the live socket told meanwhile: each change is
// told, so what was heard while the answer was on its way wins.
const heardTabs = new Map<string, number>();
const heardRuns = new Map<string, number>();
let heard = 0;

export async function loadTabs(botId: string) {
  const from = ++heard;
  const { tabs } = await api.get<{ tabs: BrowserTab[] | null }>(`/api/bots/${botId}/browser`);
  if ((heardTabs.get(botId) ?? 0) > from) return;
  setState((s) => ({ tabs: { ...s.tabs, [botId]: tabs } }));
}

export async function loadAgentRuns(computerId: string) {
  const from = ++heard;
  const asked = await api.get<AgentRunDTO[]>(`/api/computers/${computerId}/agent-runs`);
  setState((s) => {
    const newer = (s.agentRuns[computerId] ?? []).filter((r) => (heardRuns.get(r.id) ?? 0) > from);
    return { agentRuns: { ...s.agentRuns, [computerId]: newer.reduce(withRun, asked) } };
  });
}

/** The newest task of each bot with each agent, with one more told. */
function withRun(runs: AgentRunDTO[], run: AgentRunDTO): AgentRunDTO[] {
  if (runs.some((r) => r.id === run.id)) return runs.map((r) => (r.id === run.id ? run : r));
  const same = (r: AgentRunDTO) => r.botId === run.botId && r.agent === run.agent;
  if (runs.some((r) => same(r) && r.startedAt > run.startedAt)) return runs;
  return [run, ...runs.filter((r) => !same(r))];
}

/** A bot this app just made: shown at once, also when its change has not arrived yet. */
export function haveBot(bot: BotDTO) {
  setState((s) => (s.bots.some((b) => b.id === bot.id) ? {} : { bots: [...s.bots, bot] }));
}

export const refreshTemplates = async () => setState({ templates: await api.get<TemplateDTO[]>("/api/templates") });

const threadPath = (botId: string, threadId: string) =>
  threadId === MAIN ? `/api/bots/${botId}/messages` : `/api/bots/${botId}/threads/${encodeURIComponent(threadId)}/messages`;

/**
 * The newest message the server has of each chat (by tkey), as far as this app knows: from its
 * last fresh copy, and from every message that came live since.
 */
let newest: Record<string, number> | null = null;

/** Whether the chat this device keeps lacks messages the server has, or was cleared while the app was away. */
function behind(k: string): boolean {
  // Before the first fresh copy nothing is known: the copy says so when it comes.
  if (!newest) return false;
  const mine = notes.get(k)?.upTo ?? 0;
  const theirs = newest[k] ?? 0;
  if (mine < theirs) return true;
  // The server has no message of a chat this device keeps some of (and its bot is still there).
  return theirs === 0 && mine > 0 && state.bots.some((b) => k.startsWith(`${b.id}|`));
}

/** Chats whose messages are being asked for: one request at a time each. */
const loading = new Map<string, Promise<void>>();
export function loadThread(botId: string, threadId: string): Promise<void> {
  const k = tkey(botId, threadId);
  let going = loading.get(k);
  if (!going) {
    going = fetchThread(botId, threadId).finally(() => loading.delete(k));
    loading.set(k, going);
  }
  return going;
}

/**
 * Chats being read from the copy. A message that comes live meanwhile, or was still on its way
 * into the copy, is not in what is read: it is kept here and put with it.
 */
const reading = new Map<string, { live: MessageDTO[]; cleared: boolean }>();

/** Shows a chat from the copy this device keeps of it. */
async function readCopy(botId: string, threadId: string, key: string) {
  const k = tkey(botId, threadId);
  const waiting = (toWrite.messages ?? []).filter(([list]) => list === key).map(([, m]) => m as MessageDTO);
  const mine = { live: waiting, cleared: toWrite.emptied?.includes(key) ?? false };
  reading.set(k, mine);
  const saved = await history.messages<MessageDTO>(key);
  reading.delete(k);
  if (state.messages[k]) return;
  const list = mergeById(mine.cleared ? [] : saved.messages, mine.live);
  const note = notes.get(k);
  // More than is read: the older ones leave the copy, with their pictures.
  if (saved.more && list.length) {
    toWrite.trimmed = [...(toWrite.trimmed ?? []), [key, list[0].id]];
    void savedPictures.deleteBefore(key, list[0].id);
    if (note && !note.hasMore) setNote(k, { ...note, hasMore: true });
    writeSoon();
  }
  const hasMore = saved.more || (note?.hasMore ?? false);
  setState((s) => ({ messages: { ...s.messages, [k]: list }, hasMore: { ...s.hasMore, [k]: hasMore } }));
}

async function fetchThread(botId: string, threadId: string) {
  const k = tkey(botId, threadId);
  const key = threadKey(botId, threadId);
  if (!state.messages[k] && key && notes.has(k)) await readCopy(botId, threadId, key);
  // The server is asked only when the copy cannot be taken as whole: there is none, it does
  // not say how far it is complete (an older version's: it shows at once, and the newest page
  // replaces it), nothing is known yet of what the server has, or it is behind.
  if (state.messages[k] && notes.get(k)?.upTo !== undefined && newest && !behind(k)) return;
  const path = threadPath(botId, threadId);
  try {
    // A page can lack a message the server has: one that came between the page and this
    // app's fresh copy (the changes it follows start after the copy), or one that came live
    // while the chat's first page was on its way and found no chat to go into. The app knows
    // each chat's newest message, so it sees that, and asks once more (test/chat-sync.test.ts).
    for (let round = 0; round < 2; round++) {
      const r = await catchUp(state.messages[k], notes.get(k)?.upTo, (q) => api.get<MessagePage<MessageDTO>>(`${path}?${q}`));
      let more = false;
      setState((s) => {
        const synced = applySynced(s.messages[k], r);
        more = synced.more;
        return { messages: { ...s.messages, [k]: synced.list }, hasMore: { ...s.hasMore, [k]: more } };
      });
      // Into the copy: the newest page in place of what was kept, or what is new; nothing
      // from before the oldest message the server still has (a cleared chat).
      if (r.replace) {
        emptyCopy(k);
        keepMessages(k, state.messages[k] ?? []);
      } else if (r.oldestId === null) emptyCopy(k);
      else {
        keepMessages(k, r.fresh);
        if (key) toWrite.trimmed = [...(toWrite.trimmed ?? []), [key, r.oldestId]];
      }
      // Pictures go with their messages: all of a cleared chat, those from before what is kept.
      if (key) void savedPictures.deleteBefore(key, r.replace ? r.replace[0]?.id : (r.oldestId ?? undefined));
      setNote(k, { hasMore: more, upTo: r.oldestId === null ? 0 : r.upTo });
      if (!behind(k)) break;
    }
  } catch (err) {
    lostOk(err, state.messages[k]);
  }
}

/** Chats whose list of messages is on screen right now (the list says so while it is there). */
const onScreen = new Map<string, number>();
export function chatOnScreen(botId: string, threadId: string): () => void {
  const k = tkey(botId, threadId);
  onScreen.set(k, (onScreen.get(k) ?? 0) + 1);
  return () => {
    const left = (onScreen.get(k) ?? 1) - 1;
    if (left > 0) onScreen.set(k, left);
    else onScreen.delete(k);
  };
}

/** Chats whose earlier messages are on their way, and those the server said "no" for. */
const gettingEarlier = new Set<string>();
const noEarlier = new Set<string>();

/**
 * Asks for the messages before a chat's oldest one, a page at a time and one request at a
 * time (the canvas's "Earlier messages as you scroll" board). Not reaching the server is no
 * failure and says nothing: it is asked again, for as long as the chat is on screen.
 */
export function loadEarlier(botId: string, threadId: string) {
  const k = tkey(botId, threadId);
  if (gettingEarlier.has(k) || noEarlier.has(k) || !state.hasMore[k] || !state.messages[k]?.length) return;
  gettingEarlier.add(k);
  setState((s) => ({ earlier: { ...s.earlier, [k]: true } }));
  void getEarlier(botId, threadId).finally(() => {
    gettingEarlier.delete(k);
    setState((s) => {
      const { [k]: _, ...earlier } = s.earlier;
      return { earlier };
    });
  });
}

async function getEarlier(botId: string, threadId: string) {
  const k = tkey(botId, threadId);
  for (let tries = 0; onScreen.has(k); tries++) {
    const first = state.messages[k]?.[0]?.id;
    if (first === undefined) return;
    let page: MessagePage<MessageDTO>;
    try {
      page = await api.get<MessagePage<MessageDTO>>(`${threadPath(botId, threadId)}?limit=${PAGE}&before=${first}`);
    } catch (err) {
      // A "no" is not asked again; anything else is the link, and is.
      if (refusal(err) || (err instanceof ApiError && err.status === 401)) {
        noEarlier.add(k);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(15_000, 1000 * 2 ** tries)));
      continue;
    }
    // The chat was cleared or replaced meanwhile: what was asked for no longer belongs above it.
    if (state.messages[k]?.[0]?.id !== first) return;
    setState((s) => ({
      messages: { ...s.messages, [k]: mergeById(page.messages, s.messages[k] ?? []) },
      hasMore: { ...s.hasMore, [k]: page.hasMore },
    }));
    keepMessages(k, page.messages);
    const note = notes.get(k);
    if (note) setNote(k, { ...note, hasMore: page.hasMore });
    return;
  }
}

export async function loadThreads(botId: string) {
  const list = await api.get<ThreadDTO[]>(`/api/bots/${botId}/threads`);
  setState((s) => ({ threads: { ...s.threads, [botId]: list } }));
}

export async function loadChannels(botId: string) {
  const list = await api.get<ChannelDTO[]>(`/api/bots/${botId}/channels`);
  setState((s) => ({ channels: { ...s.channels, [botId]: list } }));
}

export async function loadMemories(botId: string) {
  const list = await api.get<MemoryDTO[]>(`/api/bots/${botId}/memories`);
  setState((s) => ({ memories: { ...s.memories, [botId]: list } }));
}

export async function loadRoutines(botId: string) {
  const list = await api.get<RoutineDTO[]>(`/api/bots/${botId}/routines`);
  setState((s) => ({ routines: { ...s.routines, [botId]: list } }));
}

// ---------- the live connection ----------
//
// One socket brings everything this app keeps live (the canvas's "Messages on every device"
// board). The app says first how far it is; the server sends what it missed, or everything
// fresh; then "now live", and from there each change with the next number. A number that is
// not the next one, or 40 seconds without a word, means the connection lost something or is
// dead: the app connects again and goes on from its number. No list is asked for on the side.

let socket: WebSocket | null = null;
let retry = 0;
/** How far this app is in its list of changes; null: it has nothing yet. */
let have: Have | null = null;
/** The server said "now live": from here every change is the next number. */
let following = false;
/** When the server last said anything. */
let lastWord = 0;
/** After this long without a word the connection is dead (the server says how long). */
let silentMs = 40_000;
let watch: ReturnType<typeof setInterval> | undefined;
/** Connections this app let go itself, one after the other, without a change arriving in order between them. */
let hurried = 0;
const waiting: (() => void)[] = [];

const ALIVE = JSON.stringify({ type: "alive" });

/** Resolves once this app has everything and follows the changes live. */
function nowLive(): Promise<void> {
  return following ? Promise.resolve() : new Promise((resolve) => waiting.push(resolve));
}

function connectLive() {
  if (socket) return;
  const { url, headers } = platform().socket();
  // The phone app says who you are in the connection's headers (React Native's WebSocket takes them third).
  const ws = headers
    ? new (WebSocket as unknown as new (url: string, protocols: undefined, options: { headers: Record<string, string> }) => WebSocket)(
        url,
        undefined,
        { headers },
      )
    : new WebSocket(url);
  socket = ws;
  following = false;
  lastWord = Date.now();
  watchLink();
  ws.onopen = () => {
    retry = 0;
    lastWord = Date.now();
    setState({ live: true });
    ws.send(JSON.stringify({ type: "hello", have }));
    sendPresence();
    sendWaiting();
  };
  ws.onmessage = (ev) => {
    if (socket !== ws) return;
    lastWord = Date.now();
    hear(JSON.parse(String(ev.data)) as LiveFrame, ws);
  };
  ws.onclose = () => {
    // One this app let go itself is replaced already.
    if (socket !== ws) return;
    socket = null;
    following = false;
    setState({ live: false });
    if (!state.user) return;
    retry++;
    setTimeout(connectLive, Math.min(15_000, 500 * 2 ** retry));
  };
}

/**
 * Lets the connection go and makes a new one, which goes on from the number this app has: at
 * once the first time, then after a growing wait until changes arrive in order again, so a
 * link that keeps losing things is not asked again and again without a pause.
 */
function reconnect() {
  const ws = socket;
  socket = null;
  following = false;
  ws?.close();
  setState({ live: false });
  const wait = hurried === 0 ? 0 : Math.min(15_000, 500 * 2 ** hurried);
  hurried++;
  setTimeout(() => {
    if (state.user) connectLive();
  }, wait);
}

/** Looks whether the server still gives signs of life, a few times within the time it may be silent. */
function watchLink() {
  clearInterval(watch);
  watch = setInterval(checkLink, Math.min(5000, silentMs / 4));
}

function checkLink() {
  if (socket && Date.now() - lastWord > silentMs) reconnect();
}
// Timers stand still while a computer sleeps and run rarely in a hidden window: look at once
// when the window is seen again or the network is back.
platform().onBack(checkLink);
// The network changed: the way to each computer may be another now.
platform().onNetwork(() => platform().ways?.checkAll(state.computers));

export function disconnectLive() {
  const ws = socket;
  socket = null;
  following = false;
  have = null;
  clearInterval(watch);
  ws?.close();
  setState({ live: false });
}

function hear(f: LiveFrame, ws: WebSocket) {
  switch (f.type) {
    case "alive":
      // "Still here", both ways.
      ws.send(ALIVE);
      return;
    case "fresh":
      takeFresh(f);
      return;
    case "live": {
      if (have && f.seq > have.seq) have = { list: have.list, seq: f.seq };
      following = true;
      if (f.silentMs !== silentMs) {
        silentMs = f.silentMs;
        watchLink();
      }
      // What goes on right now: which bots work (all others are idle), and what they are
      // saying, with the words streamed while this app was away.
      const working = new Map(f.working.map((w) => [w.botId, w]));
      setState((s) => ({
        bots: s.bots.map((b) => {
          const now = working.get(b.id);
          const run = now?.state ?? "idle";
          const thread = now?.threadId ?? null;
          const id = now?.run ?? null;
          return b.state === run && b.activeThread === thread && b.run === id ? b : { ...b, state: run, activeThread: thread, run: id };
        }),
        streaming: Object.fromEntries(f.words.map((w) => [tkey(w.botId, w.threadId), { text: w.text, thinking: w.thinking }])),
      }));
      writeSoon();
      for (const done of waiting.splice(0)) done();
      // The app started, or connected again (its network may be another): is there a direct way to each computer?
      platform().ways?.checkAll(state.computers);
      return;
    }
  }
  if (typeof f.seq === "number") {
    const what = follow(have, following, f.seq);
    if (what === "old") return;
    // One or more changes before this one never arrived: go on from the number this app has.
    if (what === "gap") return reconnect();
    have = { list: (have as Have).list, seq: f.seq };
    if (following) hurried = 0;
    // The copy is saved with this number, a moment later.
    writeSoon();
  }
  apply(f);
}

/** Everything this app keeps live, whole: it had nothing, or could not go on from its number. */
function takeFresh(f: FreshCopy) {
  have = { list: f.list, seq: f.seq };
  if (state.user && state.user.id !== f.user.id) return;
  setState({
    user: f.user,
    computers: f.computers,
    bots: f.bots,
    sections: f.sections,
    approvals: f.approvals,
    vaultRequests: f.vaultRequests,
    inbox: f.inbox,
  });
  // What the server already had of yours is in its chats, or waits there for its bot.
  setOutbox(
    state.outbox
      .filter((o) => !o.sent)
      .concat(state.outbox.filter((o) => o.sent && o.waiting))
      .sort((a, b) => a.at - b.at),
  );
  for (const botId of new Set(state.outbox.map((o) => o.botId))) waitingOnServer(botId, f.inbox[botId] ?? []);
  // What this app holds beside that was not followed meanwhile: it is asked for again.
  void pruneHistory();
  void Promise.all([
    ...reloadParts(),
    ...Object.keys(state.threads).map(loadThreads),
    ...Object.keys(state.memories).map(loadMemories),
    ...Object.keys(state.routines).map(loadRoutines),
    ...Object.keys(state.channels).map(loadChannels),
  ]).catch(() => {});
  // Chats this app holds and that are behind are brought up to date; one whose page is on its
  // way looks again itself when the page is here.
  // A chat this device keeps and that is not open is brought up to date when it is opened.
  newest = f.newest;
  writeSoon();
  void (async () => {
    for (const k of Object.keys(state.messages)) {
      const [botId, threadId] = k.split("|");
      if (behind(k) && !loading.has(k)) await loadThread(botId, threadId).catch(() => {});
    }
  })();
}

/** What is shown of computers' parts, asked again. */
const reloadParts = () => [...Object.keys(state.tabs).map(loadTabs), ...Object.keys(state.agentRuns).map(loadAgentRuns)];

const EMPTY: Streaming = { text: "", thinking: "" };

// An app that offers a shortcut for each of your bots ("Ask <bot>") hears when they change.
const botsChanged = platform().botsChanged;
if (botsChanged) {
  let lastBots = "";
  listeners.add(() => {
    const bots = JSON.stringify(state.bots.map((b) => ({ id: b.id, name: b.name })));
    if (bots === lastBots) return;
    lastBots = bots;
    botsChanged(JSON.parse(bots));
  });
}

// The desktop app says whether you are at the computer; the server then holds phone pushes.
let presence: boolean | null = null;
function sendPresence() {
  if (presence !== null && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "presence", active: presence }));
}
platform().onPresence?.((active) => {
  presence = active;
  sendPresence();
});

function apply(e: ServerEvent) {
  switch (e.type) {
    case "notification":
      // The main window's page passes it on; a bot's own window would say it a second time.
      if (!platform().alone) platform().notify?.({ title: e.title, body: e.body, url: e.url, tag: e.tag });
      return;
    case "computer": {
      // A computer that came on is asked for the way to it; one that went off has none.
      const before = state.computers.find((c) => c.id === e.computer.id);
      if (before?.online !== e.computer.online || before?.capabilities.way !== e.computer.capabilities.way)
        platform().ways?.check(e.computer);
      setState((s) => ({
        computers: s.computers.some((c) => c.id === e.computer.id)
          ? s.computers.map((c) => (c.id === e.computer.id ? e.computer : c))
          : [...s.computers, e.computer],
      }));
      return;
    }
    case "computer.removed":
      setState((s) => ({ computers: s.computers.filter((c) => c.id !== e.computerId) }));
      return;
    case "browser.tabs":
      heardTabs.set(e.botId, ++heard);
      setState((s) => ({ tabs: { ...s.tabs, [e.botId]: e.tabs } }));
      return;
    case "agent.run":
      heardRuns.set(e.run.id, ++heard);
      setState((s) => ({
        agentRuns: { ...s.agentRuns, [e.run.computerId]: withRun(s.agentRuns[e.run.computerId] ?? [], e.run) },
      }));
      return;
    case "bot.read":
      setReadAt(e.botId, e.readAt);
      return;
    case "user.changed":
      if (state.user?.id === e.user.id) setState({ user: e.user });
      return;
    case "bot":
      setState((s) => ({
        bots: s.bots.some((b) => b.id === e.bot.id) ? s.bots.map((b) => (b.id === e.bot.id ? e.bot : b)) : [...s.bots, e.bot],
      }));
      return;
    case "sections":
      setState({ sections: e.sections });
      return;
    case "bot.removed":
      setState((s) => ({ bots: s.bots.filter((b) => b.id !== e.botId) }));
      forgetChats(e.botId);
      return;
    case "bot.state":
      setState((s) => {
        const prev = s.bots.find((b) => b.id === e.botId)?.activeThread;
        const streaming = e.state === "idle" && prev ? { ...s.streaming, [tkey(e.botId, prev)]: EMPTY } : s.streaming;
        return {
          bots: s.bots.map((b) => (b.id === e.botId ? { ...b, state: e.state, activeThread: e.threadId, run: e.run } : b)),
          streaming,
        };
      });
      if (e.threadId && state.threads[e.botId] && !state.threads[e.botId].some((t) => t.id === e.threadId)) void loadThreads(e.botId);
      return;
    case "message": {
      const k = tkey(e.botId, e.message.threadId);
      arrivedAsMessage(e.message);
      const known = newest?.[k] ?? 0;
      if (newest && e.message.id > known) newest = { ...newest, [k]: e.message.id };
      const note = notes.get(k);
      if (note) {
        // This device keeps the chat: the message goes into its copy, open or not. A copy that
        // was whole is whole with it; one that lacks earlier messages stays behind.
        keepMessages(k, [e.message]);
        reading.get(k)?.live.push(e.message);
        if (newest && note.upTo !== undefined && note.upTo >= known && e.message.id > note.upTo)
          setNote(k, { ...note, upTo: e.message.id });
      }
      setState((s) => {
        const list = s.messages[k];
        if (!list || list.some((m) => m.id === e.message.id)) return {};
        return {
          messages: { ...s.messages, [k]: [...list, e.message] },
          streaming: e.message.role === "assistant" ? { ...s.streaming, [k]: EMPTY } : s.streaming,
        };
      });
      // The sidebar shows the last words of each bot's chat with you, and whether its last run failed.
      if (e.message.threadId === MAIN) {
        const text = previewText(e.message.content);
        const failure = e.message.role === "notice" && text.startsWith("Error: ") ? text.slice(7) : null;
        const preview =
          e.message.role === "notice" ? null : { text, at: e.message.createdAt, author: e.message.role === "user" ? "you" : null };
        const reply =
          e.message.role === "assistant" &&
          e.message.content.some((c: { type?: string; text?: string }) => c.type === "text" && c.text?.trim());
        setState((s) => ({
          bots: s.bots.map((b) =>
            b.id === e.botId
              ? {
                  ...b,
                  failure,
                  ...(preview?.text ? { preview } : {}),
                  // (Once: a change can come twice when the copy was saved a moment before its number.)
                  ...(reply && !b.recentReplies?.includes(e.message.createdAt)
                    ? { recentReplies: [e.message.createdAt, ...(b.recentReplies ?? [])].slice(0, 9) }
                    : {}),
                }
              : b,
          ),
        }));
      }
      return;
    }
    case "messages.cleared": {
      const k = tkey(e.botId, e.threadId);
      if (newest && k in newest) {
        const { [k]: _cleared, ...rest } = newest;
        newest = rest;
      }
      if (notes.has(k)) {
        // The copy is emptied too, with its pictures; it is whole, with nothing in it.
        emptyCopy(k);
        setNote(k, { hasMore: false, upTo: 0 });
        const list = listKey(k);
        if (list) void savedPictures.deleteBefore(list);
        const read = reading.get(k);
        if (read) {
          read.cleared = true;
          read.live = [];
        }
      }
      setState((s) => ({ messages: { ...s.messages, [k]: [] }, hasMore: { ...s.hasMore, [k]: false } }));
      return;
    }
    case "inbox":
      setState((s) => ({ inbox: { ...s.inbox, [e.botId]: e.inbox } }));
      waitingOnServer(e.botId, e.inbox);
      return;
    case "delta": {
      const k = tkey(e.botId, e.threadId);
      setState((s) => {
        const cur = s.streaming[k] ?? EMPTY;
        const next = e.kind === "text" ? { ...cur, text: cur.text + e.text } : { ...cur, thinking: cur.thinking + e.text };
        return { streaming: { ...s.streaming, [k]: next } };
      });
      return;
    }
    case "delta.reset":
      setState((s) => ({ streaming: { ...s.streaming, [tkey(e.botId, e.threadId)]: EMPTY } }));
      return;
    case "tool.output":
      setState((s) => {
        const prev = s.toolOutput[e.toolUseId] ?? "";
        const joined = prev + e.chunk;
        return { toolOutput: { ...s.toolOutput, [e.toolUseId]: joined.length > 60_000 ? joined.slice(-60_000) : joined } };
      });
      return;
    case "tool.progress":
      setState((s) => ({ toolProgress: { ...s.toolProgress, [e.toolUseId]: withChange(s.toolProgress[e.toolUseId], e.change) } }));
      return;
    case "approval":
      setState((s) => ({ approvals: [...s.approvals.filter((a) => a.id !== e.approval.id), e.approval] }));
      return;
    case "approval.resolved":
      setState((s) => ({ approvals: s.approvals.filter((a) => a.id !== e.approvalId) }));
      return;
    case "vault.request":
      setState((s) => ({ vaultRequests: [...s.vaultRequests.filter((r) => r.id !== e.request.id), e.request] }));
      return;
    case "vault.request.resolved":
      setState((s) => ({ vaultRequests: s.vaultRequests.filter((r) => r.id !== e.requestId) }));
      return;
    case "memories.changed":
      if (state.memories[e.botId]) void loadMemories(e.botId);
      return;
    case "channels.changed":
      if (state.channels[e.botId]) void loadChannels(e.botId);
      return;
    case "routines.changed":
      if (state.routines[e.botId]) void loadRoutines(e.botId);
      return;
    case "error":
      return; // shown as a notice in the chat
  }
}

// ---------- what you send ----------
//
// A message you send shows in its chat at once and waits on this device until the server has
// it: sent again by itself after a lost answer, in the order you wrote, stored once (the
// canvas's "A message on its way" board). Not reaching the server is never a failure; only a
// "no" from the server is, and it holds the later messages of that chat until you decide.
// Stop and the answers to a card go the same way ("Stop and Allow on their way"): taken at
// once on this device, sent until they arrive, counted once.

const newId = () => Array.from(platform().random(12), (b) => b.toString(16).padStart(2, "0")).join("");

/** A "no" from the server, not a lost request or a server that is busy or down. */
const refusal = (err: unknown): err is ApiError =>
  err instanceof ApiError && err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status);

/** Puts the outbox in the state and saves what changed, at once: it must survive a quit. */
function setOutbox(next: Outgoing[]) {
  const before = state.outbox;
  const user = state.user;
  setState({ outbox: next });
  if (!user) return;
  const key = (id: string) => `${user.id}|out|${id}`;
  const lists = next.filter((o) => !before.includes(o)).map((o): [string, unknown] => [key(o.id), o]);
  const gone = before.filter((o) => !next.some((n) => n.id === o.id)).map((o) => key(o.id));
  if (lists.length || gone.length) void history.write({ lists, gone });
}

const changeOutgoing = (id: string, patch: Partial<Outgoing>) => setOutbox(state.outbox.map((o) => (o.id === id ? { ...o, ...patch } : o)));

/** Your message is in the chat from now, and goes out by itself. */
export function sendMessage(botId: string, m: { text: string; images?: Outgoing["images"]; files?: SentFile[] }) {
  const item: Outgoing = {
    id: newId(),
    botId,
    text: m.text,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(m.images?.length ? { images: m.images } : {}),
    ...(m.files?.length ? { files: m.files } : {}),
    at: Date.now(),
  };
  setOutbox([...state.outbox, item]);
  sendWaiting();
}

/** Takes a message back before the bot has read it. */
export function removeSend(id: string) {
  setOutbox(state.outbox.filter((o) => o.id !== id));
  sendWaiting();
}

/** A message the server refused is tried once more. */
export function retrySend(id: string) {
  changeOutgoing(id, { refused: undefined });
  sendWaiting();
}

/** A message the server refused goes back into the box, to be changed. */
export function editSend(id: string) {
  const item = state.outbox.find((o) => o.id === id);
  if (!item) return;
  removeSend(id);
  setState({ editing: item });
}

/** Chats with a message on its way to the server right now. */
const sending = new Set<string>();
let sendTries = 0;
let sendAgain: ReturnType<typeof setTimeout> | undefined;

/** Sends what waits, each chat in its order. */
function sendWaiting() {
  clearTimeout(sendAgain);
  for (const botId of new Set(state.outbox.map((o) => o.botId))) void sendNext(botId);
}

async function sendNext(botId: string) {
  if (sending.has(botId) || !state.user) return;
  // The first one of this chat the server does not have; one it refused holds those after it.
  const next = state.outbox.find((o) => o.botId === botId && !o.sent);
  if (!next || next.refused !== undefined) return;
  sending.add(botId);
  let arrived = false;
  try {
    await api.post(`/api/bots/${botId}/inbox`, {
      id: next.id,
      text: next.text,
      timezone: next.timezone,
      ...(next.images ? { images: next.images } : {}),
      ...(next.files ? { files: next.files } : {}),
    });
    arrived = true;
    sendTries = 0;
    // The server has it (now, or since an earlier try whose answer was lost). It stays in
    // the chat from here until its message, or its place in the bot's queue, has come.
    changeOutgoing(next.id, { sent: true });
  } catch (err) {
    if (refusal(err)) changeOutgoing(next.id, { refused: err.message });
    // Not reaching the server is no failure: it is tried again, a little later each time.
    else if (!(err instanceof ApiError) || err.status !== 401)
      sendAgain = setTimeout(sendWaiting, Math.min(15_000, 1000 * 2 ** sendTries++));
  } finally {
    sending.delete(botId);
  }
  if (arrived) void sendNext(botId);
}
platform().onNetwork(sendWaiting);

/** Messages that were in their chat as "on its way" until a moment ago, by their own id. */
const shownOnItsWay = new Set<string>();

/**
 * Whether a message of the chat was on screen already while it was on its way: it takes the
 * same place without coming in again.
 */
export const wasOnItsWay = (ids: string[] | undefined) => !!ids?.some((id) => shownOnItsWay.has(id));

/** A message of yours is in its chat now (the bot read it): it is no longer on its way. */
function arrivedAsMessage(message: MessageDTO) {
  const inputs = (message.meta?.inputs ?? []) as { clientId?: string }[];
  const ids = new Set(inputs.map((i) => i?.clientId).filter(Boolean));
  const mine = state.outbox.filter((o) => ids.has(o.id));
  if (!mine.length) return;
  for (const o of mine) shownOnItsWay.add(o.id);
  setOutbox(state.outbox.filter((o) => !ids.has(o.id)));
}

/** What waits for a bot on the server, as it is now: yours among it wait there, the rest of yours that did were taken back. */
function waitingOnServer(botId: string, inbox: InboxDTO[]) {
  const there = new Set(inbox.map((i) => i.meta?.clientId).filter(Boolean));
  const next = state.outbox.flatMap((o) => {
    if (o.botId !== botId) return [o];
    if (there.has(o.id)) return o.sent && o.waiting ? [o] : [{ ...o, sent: true, waiting: true }];
    return o.waiting ? [] : [o];
  });
  if (next.length !== state.outbox.length || next.some((o, i) => o !== state.outbox[i])) setOutbox(next);
}

/**
 * Sends something until the server has it. A lost request is tried again while it is still
 * wanted; a "no" from the server is said in its words, and `refused` puts things back.
 */
async function untilItArrives(send: () => Promise<unknown>, wanted: () => boolean, refused: () => void) {
  for (let tries = 0; wanted(); tries++) {
    try {
      await send();
      return;
    } catch (err) {
      if (refusal(err) || (err instanceof ApiError && err.status === 401)) {
        refused();
        toast(errorText(err));
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(15_000, 1000 * 2 ** tries)));
    }
  }
}

/** Stop: taken at once. It names the run it means, so it never stops what the bot begins afterwards. */
export function stopBot(botId: string) {
  const run = state.bots.find((b) => b.id === botId)?.run;
  if (!run || state.stopping[botId]) return;
  setState((s) => ({ stopping: { ...s.stopping, [botId]: run } }));
  void untilItArrives(
    () => api.del(`/api/bots/${botId}/run?run=${run}`),
    () => state.stopping[botId] === run,
    () => setState((s) => ({ stopping: without(s.stopping, botId) })),
  );
}

/** Your answer to a card: taken at once; the card closes when the server has decided. */
export function answerCard(approvalId: string, decision: Decision) {
  if (state.answering[approvalId]) return;
  setState((s) => ({ answering: { ...s.answering, [approvalId]: decision } }));
  void untilItArrives(
    () => api.patch(`/api/approvals/${approvalId}`, { decision }),
    () => state.answering[approvalId] === decision,
    () => setState((s) => ({ answering: without(s.answering, approvalId) })),
  );
}

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = map;
  return rest;
}

// A press is over when what it was about is: the run ended (stopped, or done before the Stop
// arrived), the card is answered (by you here, or first on another device).
listeners.add(() => {
  const stopped = Object.keys(state.stopping).filter((id) => state.bots.find((b) => b.id === id)?.run !== state.stopping[id]);
  const answered = Object.keys(state.answering).filter((id) => !state.approvals.some((a) => a.id === id));
  if (!stopped.length && !answered.length) return;
  setState((s) => ({
    stopping: stopped.reduce(without, s.stopping),
    answering: answered.reduce(without, s.answering),
  }));
});

// ---------- moods ----------

export const moodFacts = (s: State): MoodFacts => ({
  approvals: s.approvals,
  vaultRequests: s.vaultRequests,
});

/** A bot's mood, kept current. */
export function useMood(bot: BotDTO | undefined): Mood {
  return useStore((s) => (bot ? moodOf(s.bots.find((b) => b.id === bot.id) ?? bot, moodFacts(s)) : "idle"));
}

/** How many things wait for you: bots that need you. */
export function needsYou(s: State): number {
  const f = moodFacts(s);
  return s.bots.filter((b) => moodOf(b, f) === "waiting").length;
}
