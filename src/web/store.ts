// App state and the live connection to the server.

import { useSyncExternalStore } from "react";
import type {
  AgentRunDTO,
  ApprovalDTO,
  BotDTO,
  ChannelDTO,
  ComputerDTO,
  ConfigDTO,
  FreshCopy,
  Have,
  InboxDTO,
  LiveFrame,
  MemoryDTO,
  MessageDTO,
  MessagePage,
  RoutineDTO,
  ServerEvent,
  TemplateDTO,
  ThreadDTO,
  UserDTO,
  VaultRequestDTO,
} from "../shared/api.ts";
import { follow } from "../shared/changes.ts";
import type { FileLink } from "../shared/message-files.ts";
import { imageBlocks, linkPictures, messagePictureUrl, type PictureLink } from "../shared/message-pictures.ts";
import { previewText } from "../shared/preview.ts";
import type { BrowserTab } from "../shared/protocol.ts";
import { api } from "./api.ts";
import { type ChatPicture, chatFile, chatPicture, forgetPictures, keepPicture } from "./chat-pictures.ts";
import { type ChatNote, type CopyWrite, history, savedPictures } from "./history.ts";
import { type MoodFacts, moodOf } from "./moods.ts";
import type { Mood } from "./pictures.tsx";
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
  approvals: ApprovalDTO[];
  messages: Record<string, MessageDTO[]>;
  hasMore: Record<string, boolean>;
  /** Queued input per bot, all threads (each item names its thread). */
  inbox: Record<string, InboxDTO[]>;
  streaming: Record<string, Streaming>;
  toolOutput: Record<string, string>;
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
  live: boolean;
  /** The server cannot be reached; the app shows what this device saved. */
  offline: boolean;
  /** A picture on its way also says its size (Settings, General; kept on this device like the theme). */
  pictureSizes: boolean;
  toast: { text: string; kind: "error" | "info" } | null;
}

const PICTURE_SIZES = "openbot.pictureSizes";

function readPictureSizes(): boolean {
  try {
    return localStorage.getItem(PICTURE_SIZES) === "1";
  } catch {
    return false;
  }
}

let state: State = {
  user: undefined,
  signupOpen: false,
  config: null,
  computers: [],
  bots: [],
  approvals: [],
  messages: {},
  hasMore: {},
  inbox: {},
  tabs: {},
  agentRuns: {},
  streaming: {},
  toolOutput: {},
  threads: {},
  memories: {},
  routines: {},
  templates: [],
  vaultRequests: [],
  channels: {},
  live: false,
  offline: false,
  pictureSizes: readPictureSizes(),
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

/** Whether a picture on its way says its size too. */
export function setPictureSizes(on: boolean) {
  try {
    localStorage.setItem(PICTURE_SIZES, on ? "1" : "0");
  } catch {
    // Without storage it holds until the page is closed.
  }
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
      const bots = session.bots.map((b) => ({ ...b, state: "idle" as const, activeThread: null }));
      setState({
        user: session.user,
        config: session.config,
        bots,
        computers: session.computers,
        approvals: session.approvals ?? [],
        vaultRequests: session.vaultRequests ?? [],
        inbox: session.inbox ?? {},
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
    // Offline: keep showing what this device saved, and try again.
    setState({ offline: true });
    setTimeout(() => void loadSession().catch(() => {}), Math.min(15_000, 1000 * 2 ** offlineTries++));
    return;
  }
  offlineTries = 0;
  // Signed out on the server, or someone else signed in: the copy is not theirs.
  if (!s.user || (state.user && state.user.id !== s.user.id)) await forgetDevice();
  setState({ user: s.user, signupOpen: s.signupOpen, offline: false });
  if (s.user) await loadAll();
}

/** The bot whose chat with you is open. */
let openChat: string | null = null;
export function chatOpened(botId: string | null) {
  openChat = botId;
}

/** The bot whose chat you are looking at: what it writes is read, before its mark is set. */
export const chatInView = () => (document.visibilityState === "visible" ? openChat : null);

/**
 * You are looking at a bot's chat: its replies so far are read. The server keeps the mark
 * (in its own time: the newest reply this page has), so reloads and other devices agree.
 */
export function markRead(botId: string) {
  const bot = state.bots.find((b) => b.id === botId);
  if (!state.user || !bot || document.visibilityState !== "visible") return;
  const list = state.messages[tkey(botId, MAIN)];
  const at = Math.max(bot.preview?.at ?? 0, bot.recentReplies[0] ?? 0, list?.[list.length - 1]?.createdAt ?? 0);
  if (at <= (bot.readAt ?? 0)) return;
  setReadAt(botId, at);
  void api.patch(`/api/bots/${botId}`, { readAt: at }).catch(() => {});
}

/** A later read mark for a bot (marks never go back). */
function setReadAt(botId: string, at: number) {
  setState((s) => ({ bots: s.bots.map((b) => (b.id === botId && at > (b.readAt ?? 0) ? { ...b, readAt: at } : b)) }));
}

/** Deletes everything this device saved (signing out). */
export async function forgetDevice() {
  setState({
    messages: {},
    hasMore: {},
    bots: [],
    computers: [],
    approvals: [],
    vaultRequests: [],
    inbox: {},
    tabs: {},
    agentRuns: {},
  });
  notes.clear();
  have = null;
  newest = null;
  // After emptying the lists: that change asks for a write, which is dropped here.
  dropWrites();
  forgetPictures();
  await history.clear();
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
  const parts = [user, state.config, state.bots, state.computers, state.approvals, state.vaultRequests, state.inbox, newest];
  if (!parts.every((p, i) => p === writtenSession[i])) {
    writtenSession = parts;
    const session: Snapshot = {
      user,
      config: state.config,
      bots: state.bots,
      computers: state.computers,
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
  const parts = [state.user, state.config, state.bots, state.computers, state.approvals, state.vaultRequests, state.inbox];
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
 * A chat copy saved before pictures left the messages holds them inside: they go to the
 * pictures this device keeps (nothing is fetched again), and the messages point to them.
 */
function movePictures(botId: string, list: string, messages: MessageDTO[]): MessageDTO[] | null {
  if (!messages.some((m) => imageBlocks(m.content).length)) return null;
  return messages.map((m) => {
    const inside = imageBlocks(m.content);
    if (!inside.length) return m;
    inside.forEach((b, n) => void keepPicture(savedPictures.key(list, m.id, n), String(b.source.media_type), b.source.data));
    return { ...m, content: linkPictures(m.content, (n) => messagePictureUrl(botId, m.id, n)) as any[] };
  });
}

/**
 * A request that did not reach the server, with a saved copy shown: not an error worth a
 * notice. It says "offline" only while the live socket is down too: one request lost on a
 * lossy link left the note up while messages kept arriving (test/chat-sync.test.ts); the
 * socket's own close and open set and clear it.
 */
function offlineOk(err: unknown, shown: unknown[] | undefined) {
  if (unreachable(err) && shown) {
    if (!state.live) setState({ offline: true });
    return;
  }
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
  let list = mergeById(mine.cleared ? [] : saved.messages, mine.live);
  // A copy from before pictures left the messages: they are kept, and the records point to them.
  const moved = movePictures(botId, key, list);
  if (moved) {
    list = moved;
    keepMessages(k, moved);
  }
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
    offlineOk(err, state.messages[k]);
  }
}

export async function loadOlder(botId: string, threadId: string) {
  const k = tkey(botId, threadId);
  const current = state.messages[k] ?? [];
  if (!current.length) return;
  const page = await api.get<MessagePage<MessageDTO>>(`${threadPath(botId, threadId)}?limit=${PAGE}&before=${current[0].id}`);
  setState((s) => ({
    messages: { ...s.messages, [k]: mergeById(page.messages, s.messages[k] ?? []) },
    hasMore: { ...s.hasMore, [k]: page.hasMore },
  }));
  keepMessages(k, page.messages);
  const note = notes.get(k);
  if (note) setNote(k, { ...note, hasMore: page.hasMore });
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
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`);
  socket = ws;
  following = false;
  lastWord = Date.now();
  watchLink();
  ws.onopen = () => {
    retry = 0;
    lastWord = Date.now();
    setState({ live: true, offline: false });
    ws.send(JSON.stringify({ type: "hello", have }));
    sendPresence();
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
    setState({ offline: true });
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
document.addEventListener("visibilitychange", checkLink);
window.addEventListener("online", checkLink);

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
          return b.state === run && b.activeThread === thread ? b : { ...b, state: run, activeThread: thread };
        }),
        streaming: Object.fromEntries(f.words.map((w) => [tkey(w.botId, w.threadId), { text: w.text, thinking: w.thinking }])),
      }));
      writeSoon();
      for (const done of waiting.splice(0)) done();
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
  setState({ user: f.user, computers: f.computers, bots: f.bots, approvals: f.approvals, vaultRequests: f.vaultRequests, inbox: f.inbox });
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

/** The desktop app's bridge (apps/desktop/src/preload.ts), when OpenBot runs inside it (the tray: desktop.ts). */
interface DesktopBridge {
  notify(n: { title: string; body: string; url?: string; tag?: string }): void;
  onPresence?(fn: (active: boolean) => void): void;
}
const desktop = (window as unknown as { openbotDesktop?: DesktopBridge }).openbotDesktop;

/** The iOS and Android apps' bridge: they offer "Ask <bot>" shortcuts for your bots. */
const phoneApp = (window as unknown as { openbotApp?: { setBots(bots: { id: string; name: string }[]): void } }).openbotApp;
if (phoneApp) {
  let lastBots = "";
  listeners.add(() => {
    const bots = JSON.stringify(state.bots.map((b) => ({ id: b.id, name: b.name })));
    if (bots === lastBots) return;
    lastBots = bots;
    phoneApp.setBots(JSON.parse(bots));
  });
}

// The desktop app says whether you are at the computer; the server then holds phone pushes.
let presence: boolean | null = null;
function sendPresence() {
  if (presence !== null && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "presence", active: presence }));
}
desktop?.onPresence?.((active) => {
  presence = active;
  sendPresence();
});

function apply(e: ServerEvent) {
  switch (e.type) {
    case "notification":
      desktop?.notify({ title: e.title, body: e.body, url: e.url, tag: e.tag });
      return;
    case "computer":
      setState((s) => ({
        computers: s.computers.some((c) => c.id === e.computer.id)
          ? s.computers.map((c) => (c.id === e.computer.id ? e.computer : c))
          : [...s.computers, e.computer],
      }));
      return;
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
    case "bot.removed":
      setState((s) => ({ bots: s.bots.filter((b) => b.id !== e.botId) }));
      forgetChats(e.botId);
      return;
    case "bot.state":
      setState((s) => {
        const prev = s.bots.find((b) => b.id === e.botId)?.activeThread;
        const streaming = e.state === "idle" && prev ? { ...s.streaming, [tkey(e.botId, prev)]: EMPTY } : s.streaming;
        return { bots: s.bots.map((b) => (b.id === e.botId ? { ...b, state: e.state, activeThread: e.threadId } : b)), streaming };
      });
      if (e.threadId && state.threads[e.botId] && !state.threads[e.botId].some((t) => t.id === e.threadId)) void loadThreads(e.botId);
      return;
    case "message": {
      const k = tkey(e.botId, e.message.threadId);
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

// ---------- moods ----------

export const moodFacts = (s: State): MoodFacts => ({
  computers: s.computers,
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
