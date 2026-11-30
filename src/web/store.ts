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
  RoutineDTO,
  ServerEvent,
  TemplateDTO,
  ThreadDTO,
  UserDTO,
  VaultRequestDTO,
} from "../shared/api.ts";
import { api } from "./api.ts";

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
  live: boolean;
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
  live: false,
  toast: null,
};

const listeners = new Set<() => void>();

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

export async function loadSession() {
  const s = await api.get<{ user: UserDTO | null; signupOpen: boolean }>("/api/session");
  setState({ user: s.user, signupOpen: s.signupOpen });
  if (s.user) await loadAll();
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
}

export const refreshComputers = async () => setState({ computers: await api.get<ComputerDTO[]>("/api/computers") });
export const refreshBots = async () => setState({ bots: await api.get<BotDTO[]>("/api/bots") });
export const refreshChats = async () => setState({ chats: await api.get<ChatDTO[]>("/api/chats") });
export const refreshInvitations = async () => setState({ invitations: await api.get<InvitationDTO[]>("/api/invitations") });
export const refreshTemplates = async () => setState({ templates: await api.get<TemplateDTO[]>("/api/templates") });

const threadPath = (botId: string, threadId: string) =>
  threadId === MAIN ? `/api/bots/${botId}/messages` : `/api/bots/${botId}/threads/${encodeURIComponent(threadId)}/messages`;

export async function loadThread(botId: string, threadId: string) {
  const [page, inbox] = await Promise.all([
    api.get<{ messages: MessageDTO[]; hasMore: boolean }>(`${threadPath(botId, threadId)}?limit=150`),
    api.get<InboxDTO[]>(`/api/bots/${botId}/inbox`),
  ]);
  const k = tkey(botId, threadId);
  setState((s) => ({
    messages: { ...s.messages, [k]: page.messages },
    hasMore: { ...s.hasMore, [k]: page.hasMore },
    inbox: { ...s.inbox, [botId]: inbox },
  }));
}

export async function loadOlder(botId: string, threadId: string) {
  const k = tkey(botId, threadId);
  const current = state.messages[k] ?? [];
  if (!current.length) return;
  const page = await api.get<{ messages: MessageDTO[]; hasMore: boolean }>(
    `${threadPath(botId, threadId)}?limit=150&before=${current[0].id}`,
  );
  setState((s) => ({
    messages: { ...s.messages, [k]: [...page.messages, ...(s.messages[k] ?? [])] },
    hasMore: { ...s.hasMore, [k]: page.hasMore },
  }));
}

export async function loadThreads(botId: string) {
  const list = await api.get<ThreadDTO[]>(`/api/bots/${botId}/threads`);
  setState((s) => ({ threads: { ...s.threads, [botId]: list } }));
}

export async function loadChatMessages(chatId: string) {
  const page = await api.get<{ messages: ChatMessageDTO[]; hasMore: boolean }>(`/api/chats/${chatId}/messages?limit=150`);
  setState((s) => ({
    chatMessages: { ...s.chatMessages, [chatId]: page.messages },
    chatHasMore: { ...s.chatHasMore, [chatId]: page.hasMore },
  }));
}

export async function loadOlderChat(chatId: string) {
  const current = state.chatMessages[chatId] ?? [];
  if (!current.length) return;
  const page = await api.get<{ messages: ChatMessageDTO[]; hasMore: boolean }>(
    `/api/chats/${chatId}/messages?limit=150&before=${current[0].id}`,
  );
  setState((s) => ({
    chatMessages: { ...s.chatMessages, [chatId]: [...page.messages, ...(s.chatMessages[chatId] ?? [])] },
    chatHasMore: { ...s.chatHasMore, [chatId]: page.hasMore },
  }));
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
    setState({ live: true });
    sendPresence();
    // Events may have been missed while disconnected.
    if (reconnect) void resync();
  };
  ws.onmessage = (ev) => apply(JSON.parse(String(ev.data)) as ServerEvent);
  ws.onclose = () => {
    socket = null;
    setState({ live: false });
    if (!state.user) return;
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

/** The desktop app's bridge (apps/desktop/src/preload.ts), when OpenBot runs inside it. */
interface DesktopBridge {
  notify(n: { title: string; body: string; url?: string; tag?: string }): void;
  setWaiting(count: number): void;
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

// The desktop app's tray and badge show how many approvals and vault requests wait.
if (desktop) {
  let last = -1;
  listeners.add(() => {
    const count = state.approvals.length + state.vaultRequests.length;
    if (count === last) return;
    last = count;
    desktop.setWaiting(count);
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
      return;
    }
    case "messages.cleared": {
      const k = tkey(e.botId, e.threadId);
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
    case "chat.message":
      setState((s) => {
        const list = s.chatMessages[e.chatId];
        if (!list || list.some((m) => m.id === e.message.id)) return {};
        return { chatMessages: { ...s.chatMessages, [e.chatId]: [...list, e.message] } };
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
