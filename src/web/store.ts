// App state and the live connection to the server.

import { useSyncExternalStore } from "react";
import type {
  ApprovalDTO,
  BotDTO,
  ChannelDTO,
  ChatDTO,
  ChatMessageDTO,
  ComputerDTO,
  ConfigDTO,
  InboxDTO,
  InvitationDTO,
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
import { previewText } from "../shared/preview.ts";
import { api } from "./api.ts";
import { cancelSaves, history, type SavedList, savedList, saveSoon } from "./history.ts";
import { type MoodFacts, moodOf } from "./moods.ts";
import type { Mood } from "./pictures.tsx";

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
  chats: ChatDTO[];
  approvals: ApprovalDTO[];
  messages: Record<string, MessageDTO[]>;
  hasMore: Record<string, boolean>;
  /** Queued input per bot, all threads (each item names its thread). */
  inbox: Record<string, InboxDTO[]>;
  streaming: Record<string, Streaming>;
  toolOutput: Record<string, string>;
  threads: Record<string, ThreadDTO[]>;
  chatMessages: Record<string, ChatMessageDTO[]>;
  chatHasMore: Record<string, boolean>;
  memories: Record<string, MemoryDTO[]>;
  routines: Record<string, RoutineDTO[]>;
  /** Yours first, then the gallery; loaded when needed. */
  templates: TemplateDTO[];
  /** Bots waiting for you to put a secret into the vault. */
  vaultRequests: VaultRequestDTO[];
  /** Invitations to other people's group chats. */
  invitations: InvitationDTO[];
  /** Channels per bot, loaded when its settings open. */
  channels: Record<string, ChannelDTO[]>;
  /** When you last saw each bot's chat (kept on this device): newer replies are unread. */
  readAt: Record<string, number>;
  live: boolean;
  /** The server cannot be reached; the app shows what this device saved. */
  offline: boolean;
  toast: { text: string; kind: "error" | "info" } | null;
}

let state: State = {
  user: undefined,
  signupOpen: false,
  config: null,
  computers: [],
  bots: [],
  chats: [],
  approvals: [],
  messages: {},
  hasMore: {},
  inbox: {},
  streaming: {},
  toolOutput: {},
  threads: {},
  chatMessages: {},
  chatHasMore: {},
  memories: {},
  routines: {},
  templates: [],
  vaultRequests: [],
  invitations: [],
  channels: {},
  readAt: {},
  live: false,
  offline: false,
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
  chats: ChatDTO[];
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
      setState({ user: saved.user, config: saved.config, bots, chats: saved.chats, computers: saved.computers });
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
  setState({ user: s.user, signupOpen: s.signupOpen, offline: false, readAt: s.user ? readTimes(s.user.id) : {} });
  if (s.user) await loadAll();
}

const readKey = (userId: string) => `openbot.read.${userId}`;
function readTimes(userId: string): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(readKey(userId)) ?? "{}");
  } catch {
    return {};
  }
}

/** You are looking at a bot's chat: its replies so far are read. */
export function markRead(botId: string) {
  const user = state.user;
  if (!user || document.visibilityState !== "visible") return;
  const readAt = { ...state.readAt, [botId]: Date.now() };
  setState({ readAt });
  localStorage.setItem(readKey(user.id), JSON.stringify(readAt));
}

/** Deletes everything this device saved (signing out). */
export async function forgetDevice() {
  if (state.user) localStorage.removeItem(readKey(state.user.id));
  setState({ messages: {}, hasMore: {}, chatMessages: {}, chatHasMore: {}, bots: [], chats: [], computers: [], approvals: [], readAt: {} });
  // After emptying the lists: that change schedules writes, which are dropped here.
  cancelSaves();
  await history.clear();
}

export async function loadAll() {
  const [config, computers, bots, chats, approvals, vaultRequests, invitations] = await Promise.all([
    api.get<ConfigDTO>("/api/config"),
    api.get<ComputerDTO[]>("/api/computers"),
    api.get<BotDTO[]>("/api/bots"),
    api.get<ChatDTO[]>("/api/chats"),
    api.get<ApprovalDTO[]>("/api/approvals"),
    api.get<VaultRequestDTO[]>("/api/vault-requests"),
    api.get<InvitationDTO[]>("/api/invitations"),
  ]);
  setState({ config, computers, bots, chats, approvals, vaultRequests, invitations });
  connectLive();
  void pruneHistory();
}

// The last lists are saved too, so the app opens at once (and offline) on this device.
let lastSnapshot: unknown[] = [];
listeners.add(() => {
  const user = state.user;
  if (!user) return;
  const parts = [user, state.config, state.bots, state.chats, state.computers];
  if (parts.every((p, i) => p === lastSnapshot[i])) return;
  lastSnapshot = parts;
  saveSoon("session", (): Snapshot | undefined =>
    state.user?.id === user.id
      ? { user, config: state.config, bots: state.bots, chats: state.chats, computers: state.computers }
      : undefined,
  );
});

/** Forgets saved chats of bots and group chats that are gone. */
async function pruneHistory() {
  const user = state.user;
  if (!user) return;
  const bots = new Set(state.bots.map((b) => b.id));
  const chats = new Set(state.chats.map((c) => c.id));
  for (const key of await history.keys()) {
    if (key === "session") continue;
    const [owner, kind, id] = key.split("|");
    if (owner !== user.id || (kind === "bot" && !bots.has(id)) || (kind === "chat" && !chats.has(id))) void history.delete(key);
  }
}

// ---------- history: saved on this device, brought up to date from the server ----------

const PAGE = 150;
const CATCH_UP = 500;
/** Further behind than this, the newest page replaces the saved copy. */
const MAX_CATCH_UP = 2000;

const threadKey = (botId: string, threadId: string) => (state.user ? `${state.user.id}|bot|${botId}|${threadId}` : null);
const chatKey = (chatId: string) => (state.user ? `${state.user.id}|chat|${chatId}` : null);

function mergeById<T extends { id: number }>(a: T[], b: T[]): T[] {
  if (!b.length) return a;
  const seen = new Set(a.map((m) => m.id));
  return [...a, ...b.filter((m) => !seen.has(m.id))].sort((x, y) => x.id - y.id);
}

interface Synced<T> {
  /** A fresh newest page (nothing was saved, or the copy was too far behind). */
  replace?: T[];
  /** Messages newer than the copy's last one. */
  fresh: T[];
  oldestId: number | null;
  hasMore: boolean;
}

/**
 * Brings a list up to date: without a copy, the newest page; with one, only
 * the messages after its last one, a page at a time.
 */
async function catchUp<T extends { id: number }>(
  have: T[] | undefined,
  get: (query: string) => Promise<MessagePage<T>>,
): Promise<Synced<T>> {
  if (!have?.length) {
    const p = await get(`limit=${PAGE}`);
    return { replace: p.messages, fresh: [], oldestId: p.oldestId, hasMore: p.hasMore };
  }
  let after = have[have.length - 1].id;
  const fresh: T[] = [];
  for (;;) {
    const p = await get(`after=${after}&limit=${CATCH_UP}`);
    fresh.push(...p.messages);
    if (!p.hasMore || !p.messages.length) return { fresh, oldestId: p.oldestId, hasMore: false };
    if (fresh.length >= MAX_CATCH_UP) {
      const newest = await get(`limit=${PAGE}`);
      return { replace: newest.messages, fresh: [], oldestId: newest.oldestId, hasMore: newest.hasMore };
    }
    after = p.messages[p.messages.length - 1].id;
  }
}

/** Merges a catch-up into the list now shown (live messages may have arrived meanwhile). */
function applySynced<T extends { id: number }>(cur: T[] | undefined, r: Synced<T>): { list: T[]; more: boolean } {
  if (r.replace) {
    const last = r.replace.at(-1)?.id ?? 0;
    return {
      list: mergeById(
        r.replace,
        (cur ?? []).filter((m) => m.id > last),
      ),
      more: r.hasMore,
    };
  }
  // Saved messages older than the server's oldest were cleared there.
  const kept = r.oldestId === null ? [] : (cur ?? []).filter((m) => m.id >= (r.oldestId as number));
  const list = mergeById(kept, r.fresh);
  return { list, more: list.length > 0 && r.oldestId !== null && list[0].id > r.oldestId };
}

function saveThread(botId: string, threadId: string) {
  const key = threadKey(botId, threadId);
  const k = tkey(botId, threadId);
  if (key)
    saveSoon(key, () => (threadKey(botId, threadId) === key ? savedList(state.messages[k] ?? [], state.hasMore[k] ?? false) : undefined));
}

function saveChat(chatId: string) {
  const key = chatKey(chatId);
  if (key)
    saveSoon(key, () =>
      chatKey(chatId) === key ? savedList(state.chatMessages[chatId] ?? [], state.chatHasMore[chatId] ?? false) : undefined,
    );
}

/** Offline with a saved copy shown: not an error worth a notice. */
function offlineOk(err: unknown, shown: unknown[] | undefined) {
  if (unreachable(err) && shown) {
    setState({ offline: true });
    return;
  }
  throw err;
}

export const refreshComputers = async () => setState({ computers: await api.get<ComputerDTO[]>("/api/computers") });
export const refreshBots = async () => setState({ bots: await api.get<BotDTO[]>("/api/bots") });
export const refreshChats = async () => setState({ chats: await api.get<ChatDTO[]>("/api/chats") });
export const refreshInvitations = async () => setState({ invitations: await api.get<InvitationDTO[]>("/api/invitations") });
export const refreshTemplates = async () => setState({ templates: await api.get<TemplateDTO[]>("/api/templates") });

const threadPath = (botId: string, threadId: string) =>
  threadId === MAIN ? `/api/bots/${botId}/messages` : `/api/bots/${botId}/threads/${encodeURIComponent(threadId)}/messages`;

export async function loadThread(botId: string, threadId: string) {
  const k = tkey(botId, threadId);
  const key = threadKey(botId, threadId);
  if (!state.messages[k] && key) {
    const saved = await history.get<SavedList<MessageDTO>>(key);
    if (saved && !state.messages[k])
      setState((s) => ({ messages: { ...s.messages, [k]: saved.messages }, hasMore: { ...s.hasMore, [k]: saved.hasMore } }));
  }
  const path = threadPath(botId, threadId);
  try {
    const [r, inbox] = await Promise.all([
      catchUp(state.messages[k], (q) => api.get<MessagePage<MessageDTO>>(`${path}?${q}`)),
      api.get<InboxDTO[]>(`/api/bots/${botId}/inbox`),
    ]);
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

export async function loadChatMessages(chatId: string) {
  const key = chatKey(chatId);
  if (!state.chatMessages[chatId] && key) {
    const saved = await history.get<SavedList<ChatMessageDTO>>(key);
    if (saved && !state.chatMessages[chatId])
      setState((s) => ({
        chatMessages: { ...s.chatMessages, [chatId]: saved.messages },
        chatHasMore: { ...s.chatHasMore, [chatId]: saved.hasMore },
      }));
  }
  try {
    const r = await catchUp(state.chatMessages[chatId], (q) => api.get<MessagePage<ChatMessageDTO>>(`/api/chats/${chatId}/messages?${q}`));
    setState((s) => {
      const { list, more } = applySynced(s.chatMessages[chatId], r);
      return { chatMessages: { ...s.chatMessages, [chatId]: list }, chatHasMore: { ...s.chatHasMore, [chatId]: more } };
    });
    saveChat(chatId);
  } catch (err) {
    offlineOk(err, state.chatMessages[chatId]);
  }
}

export async function loadOlderChat(chatId: string) {
  const current = state.chatMessages[chatId] ?? [];
  if (!current.length) return;
  const page = await api.get<MessagePage<ChatMessageDTO>>(`/api/chats/${chatId}/messages?limit=${PAGE}&before=${current[0].id}`);
  setState((s) => ({
    chatMessages: { ...s.chatMessages, [chatId]: mergeById(page.messages, s.chatMessages[chatId] ?? []) },
    chatHasMore: { ...s.chatHasMore, [chatId]: page.hasMore },
  }));
  saveChat(chatId);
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
    else void Promise.all([refreshComputers(), refreshBots()]).catch(() => {});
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

async function resync() {
  await loadAll().catch(() => {});
  for (const k of Object.keys(state.messages)) {
    const [botId, threadId] = k.split("|");
    await loadThread(botId, threadId).catch(() => {});
  }
  for (const chatId of Object.keys(state.chatMessages)) await loadChatMessages(chatId).catch(() => {});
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
    case "bots.changed":
      void refreshBots();
      return;
    case "chats.changed":
      void refreshChats();
      return;
    case "invitations.changed":
      void refreshInvitations();
      return;
    case "chat.bot":
      setState((s) => ({
        chats: s.chats.map((c) =>
          c.id === e.chatId
            ? { ...c, bots: c.bots.map((b) => (b.id === e.botId ? { ...b, state: e.state, waitingFor: e.waitingFor } : b)) }
            : c,
        ),
      }));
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
    case "chat.message":
      setState((s) => {
        const list = s.chatMessages[e.chatId];
        if (!list || list.some((m) => m.id === e.message.id)) return {};
        return { chatMessages: { ...s.chatMessages, [e.chatId]: [...list, e.message] } };
      });
      if (state.chatMessages[e.chatId]) saveChat(e.chatId);
      if (e.message.author.kind !== "notice") {
        const text = previewText([{ type: "text", text: e.message.text }]);
        const preview = { text, at: e.message.createdAt, author: e.message.author.name };
        if (text) setState((s) => ({ chats: s.chats.map((c) => (c.id === e.chatId ? { ...c, preview } : c)) }));
      }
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
  readAt: s.readAt,
});

/** A bot's mood, kept current. */
export function useMood(bot: BotDTO | undefined): Mood {
  return useStore((s) => (bot ? moodOf(s.bots.find((b) => b.id === bot.id) ?? bot, moodFacts(s)) : "idle"));
}

/** How many things wait for you: bots that need you and invitations. */
export function needsYou(s: State): number {
  const f = moodFacts(s);
  return s.bots.filter((b) => moodOf(b, f) === "waiting").length + s.invitations.length;
}
