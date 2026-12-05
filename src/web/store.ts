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
import { cancelSaves, history, type SavedList, savedList, savedPictures, saveSoon } from "./history.ts";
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

/** What the app shows at once when it starts on this device, before the server answers. */
interface Snapshot {
  user: UserDTO;
  config: ConfigDTO | null;
  bots: BotDTO[];
  computers: ComputerDTO[];
}

let offlineTries = 0;

/** A fetch that never reached the server (fetch rejects with a TypeError then). */
const unreachable = (err: unknown) => err instanceof TypeError;

export async function loadSession() {
  if (state.user === undefined) {
    const saved = await history.get<Snapshot>("session");
    if (saved?.user && state.user === undefined) {
      // Bots shown as working when the copy was saved may have finished since.
      const bots = saved.bots.map((b) => ({ ...b, state: "idle" as const }));
      setState({ user: saved.user, config: saved.config, bots, computers: saved.computers });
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
  setState({ messages: {}, hasMore: {}, bots: [], computers: [], approvals: [], tabs: {}, agentRuns: {} });
  upTo.clear();
  have = null;
  newest = null;
  // After emptying the lists: that change schedules writes, which are dropped here.
  cancelSaves();
  forgetPictures();
  pruned.clear();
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

// The last lists are saved too, so the app opens at once (and offline) on this device.
let lastSnapshot: unknown[] = [];
listeners.add(() => {
  const user = state.user;
  if (!user) return;
  const parts = [user, state.config, state.bots, state.computers];
  if (parts.every((p, i) => p === lastSnapshot[i])) return;
  lastSnapshot = parts;
  saveSoon("session", (): Snapshot | undefined =>
    state.user?.id === user.id ? { user, config: state.config, bots: state.bots, computers: state.computers } : undefined,
  );
});

/** Forgets saved chats of bots that are gone (and anything else saved under a user's id). */
async function pruneHistory() {
  const user = state.user;
  if (!user) return;
  const bots = new Set(state.bots.map((b) => b.id));
  for (const key of await history.keys()) {
    if (key === "session") continue;
    const [owner, kind, id] = key.split("|");
    if (owner !== user.id || kind !== "bot" || !bots.has(id)) void history.delete(key);
  }
  void savedPictures.prune((list) => {
    const [owner, kind, id] = list.split("|");
    return owner === user.id && kind === "bot" && bots.has(id);
  });
}

// ---------- history: saved on this device, brought up to date from the server ----------

const threadKey = (botId: string, threadId: string) => (state.user ? `${state.user.id}|bot|${botId}|${threadId}` : null);

/** How far each chat (by tkey) is complete: the newest message fetched with nothing missing before it. */
const upTo = new Map<string, number>();

/** Per chat: the oldest message whose pictures this device still keeps. */
const pruned = new Map<string, number | undefined>();

function saveThread(botId: string, threadId: string) {
  const key = threadKey(botId, threadId);
  const k = tkey(botId, threadId);
  if (key)
    saveSoon(key, () => {
      if (threadKey(botId, threadId) !== key) return undefined;
      const list = savedList(state.messages[k] ?? [], state.hasMore[k] ?? false, upTo.get(k));
      // Pictures go with their messages: those of messages no longer kept, all of a cleared chat.
      const oldest = list.messages[0]?.id;
      if (!pruned.has(key) || pruned.get(key) !== oldest) {
        pruned.set(key, oldest);
        void savedPictures.deleteBefore(key, oldest);
      }
      return list;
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

/** Whether the chat this app holds lacks messages the server has, or was cleared while it was away. */
function behind(k: string): boolean {
  // Before the first fresh copy nothing is known: the copy says so when it comes.
  if (!newest) return false;
  const mine = state.messages[k]?.at(-1)?.id ?? 0;
  const theirs = newest[k] ?? 0;
  if (mine < theirs) return true;
  // The server has no message of a chat this app shows some of (and its bot is still there).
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

async function fetchThread(botId: string, threadId: string) {
  const k = tkey(botId, threadId);
  const key = threadKey(botId, threadId);
  if (!state.messages[k] && key) {
    const saved = await history.get<SavedList<MessageDTO>>(key);
    if (saved && !state.messages[k]) {
      // A copy that does not say how far it is complete (an older version saved it) may have
      // holes: it still shows at once, and the newest page replaces it when it comes.
      if (typeof saved.upTo === "number") upTo.set(k, saved.upTo);
      const moved = movePictures(botId, key, saved.messages);
      setState((s) => ({ messages: { ...s.messages, [k]: moved ?? saved.messages }, hasMore: { ...s.hasMore, [k]: saved.hasMore } }));
      if (moved) saveThread(botId, threadId);
    }
  }
  const path = threadPath(botId, threadId);
  try {
    // A page can lack a message the server has: one that came between the page and this
    // app's fresh copy (the changes it follows start after the copy), or one that came live
    // while the chat's first page was on its way and found no chat to go into. The app knows
    // each chat's newest message, so it sees that, and asks once more (test/chat-sync.test.ts).
    for (let round = 0; round < 2; round++) {
      const r = await catchUp(state.messages[k], upTo.get(k), (q) => api.get<MessagePage<MessageDTO>>(`${path}?${q}`));
      upTo.set(k, r.upTo);
      setState((s) => {
        const { list, more } = applySynced(s.messages[k], r);
        return { messages: { ...s.messages, [k]: list }, hasMore: { ...s.hasMore, [k]: more } };
      });
      saveThread(botId, threadId);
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
  saveThread(botId, threadId);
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
      // What bots are saying right now: words streamed while this app was away are in it.
      setState({ streaming: Object.fromEntries(f.words.map((w) => [tkey(w.botId, w.threadId), { text: w.text, thinking: w.thinking }])) });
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
  newest = f.newest;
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
      if (newest && e.message.id > (newest[k] ?? 0)) newest[k] = e.message.id;
      setState((s) => {
        const list = s.messages[k];
        if (!list || list.some((m) => m.id === e.message.id)) return {};
        return {
          messages: { ...s.messages, [k]: [...list, e.message] },
          streaming: e.message.role === "assistant" ? { ...s.streaming, [k]: EMPTY } : s.streaming,
        };
      });
      if (state.messages[k]) saveThread(e.botId, e.message.threadId);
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
                  ...(reply ? { recentReplies: [e.message.createdAt, ...(b.recentReplies ?? [])].slice(0, 9) } : {}),
                }
              : b,
          ),
        }));
      }
      return;
    }
    case "messages.cleared": {
      const k = tkey(e.botId, e.threadId);
      if (newest) delete newest[k];
      setState((s) => ({ messages: { ...s.messages, [k]: [] }, hasMore: { ...s.hasMore, [k]: false } }));
      saveThread(e.botId, e.threadId);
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
