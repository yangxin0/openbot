// App state and the live connection to the server.

import { useSyncExternalStore } from "react";
import type {
  AgentRunDTO,
  ApprovalDTO,
  BotDTO,
  ChannelDTO,
  ComputerDTO,
  ConfigDTO,
  InboxDTO,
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
  // After emptying the lists: that change schedules writes, which are dropped here.
  cancelSaves();
  forgetPictures();
  pruned.clear();
  await history.clear();
}

export async function loadAll() {
  const [config, computers, bots, approvals, vaultRequests] = await Promise.all([
    api.get<ConfigDTO>("/api/config"),
    api.get<ComputerDTO[]>("/api/computers"),
    api.get<BotDTO[]>("/api/bots"),
    api.get<ApprovalDTO[]>("/api/approvals"),
    api.get<VaultRequestDTO[]>("/api/vault-requests"),
  ]);
  setState({ config, computers, bots, approvals, vaultRequests });
  connectLive();
  void pruneHistory();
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

export const refreshComputers = async () => setState({ computers: await api.get<ComputerDTO[]>("/api/computers") });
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

export const refreshBots = async () => setState({ bots: await api.get<BotDTO[]>("/api/bots") });
export const refreshTemplates = async () => setState({ templates: await api.get<TemplateDTO[]>("/api/templates") });

const threadPath = (botId: string, threadId: string) =>
  threadId === MAIN ? `/api/bots/${botId}/messages` : `/api/bots/${botId}/threads/${encodeURIComponent(threadId)}/messages`;

export async function loadThread(botId: string, threadId: string) {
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
    const [r, inbox] = await Promise.all([
      catchUp(state.messages[k], upTo.get(k), (q) => api.get<MessagePage<MessageDTO>>(`${path}?${q}`)),
      api.get<InboxDTO[]>(`/api/bots/${botId}/inbox`),
    ]);
    upTo.set(k, r.upTo);
    setState((s) => {
      const { list, more } = applySynced(s.messages[k], r);
      return { messages: { ...s.messages, [k]: list }, hasMore: { ...s.hasMore, [k]: more }, inbox: { ...s.inbox, [botId]: inbox } };
    });
    saveThread(botId, threadId);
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

// ---------- live events ----------

let socket: WebSocket | null = null;
let retry = 0;

function connectLive() {
  if (socket) return;
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`);
  socket = ws;
  ws.onopen = () => {
    const reconnect = retry > 0;
    retry = 0;
    setState({ live: true, offline: false });
    sendPresence();
    // Events may have been missed while disconnected, or (the first time) between loading the
    // lists and this socket opening: a computer that connected just then still shows offline.
    if (reconnect) void resync();
    else void Promise.all([refreshUser(), refreshComputers(), refreshBots(), ...reloadParts()]).catch(() => {});
  };
  ws.onmessage = (ev) => apply(JSON.parse(String(ev.data)) as ServerEvent);
  ws.onclose = () => {
    socket = null;
    setState({ live: false });
    if (!state.user) return;
    setState({ offline: true });
    retry++;
    setTimeout(connectLive, Math.min(15_000, 500 * 2 ** retry));
  };
}

export function disconnectLive() {
  const ws = socket;
  socket = null;
  ws?.close();
}

/** What is shown of computers' parts, asked again. */
const reloadParts = () => [...Object.keys(state.tabs).map(loadTabs), ...Object.keys(state.agentRuns).map(loadAgentRuns)];

/** Your account as the server has it now (another device may have changed it). */
async function refreshUser() {
  const user = await api.get<UserDTO>("/api/users/me");
  if (state.user?.id === user.id) setState({ user });
}

async function resync() {
  await Promise.all([loadAll(), refreshUser()]).catch(() => {});
  void Promise.all(reloadParts()).catch(() => {});
  for (const k of Object.keys(state.messages)) {
    const [botId, threadId] = k.split("|");
    await loadThread(botId, threadId).catch(() => {});
  }
}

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
    case "computer.status":
      setState((s) => ({
        computers: s.computers.map((c) => (c.id === e.computerId ? { ...c, online: e.online, lastSeen: e.lastSeen } : c)),
      }));
      return;
    case "computers.changed":
      void refreshComputers();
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
    case "bots.changed":
      void refreshBots();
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
      void refreshBots(); // its next run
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
