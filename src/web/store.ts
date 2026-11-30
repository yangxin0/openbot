// App state and the live connection to the server.

import { useSyncExternalStore } from "react";
import type {
  ApprovalDTO,
  BotDTO,
  ComputerDTO,
  ConfigDTO,
  InboxDTO,
  MemoryDTO,
  MessageDTO,
  RoutineDTO,
  ServerEvent,
  UserDTO,
} from "../shared/api.ts";
import { api } from "./api.ts";

export interface Streaming {
  text: string;
  thinking: string;
}

export interface State {
  user: UserDTO | null | undefined; // undefined: not checked yet
  signupOpen: boolean;
  config: ConfigDTO | null;
  computers: ComputerDTO[];
  bots: BotDTO[];
  approvals: ApprovalDTO[];
  messages: Record<string, MessageDTO[]>;
  hasMore: Record<string, boolean>;
  inbox: Record<string, InboxDTO[]>;
  streaming: Record<string, Streaming>;
  toolOutput: Record<string, string>;
  memories: Record<string, MemoryDTO[]>;
  routines: Record<string, RoutineDTO[]>;
  live: boolean;
  toast: { text: string; kind: "error" | "info" } | null;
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
  streaming: {},
  toolOutput: {},
  memories: {},
  routines: {},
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
  const [config, computers, bots, approvals] = await Promise.all([
    api.get<ConfigDTO>("/api/config"),
    api.get<ComputerDTO[]>("/api/computers"),
    api.get<BotDTO[]>("/api/bots"),
    api.get<ApprovalDTO[]>("/api/approvals"),
  ]);
  setState({ config, computers, bots, approvals });
  connectLive();
}

export const refreshComputers = async () => setState({ computers: await api.get<ComputerDTO[]>("/api/computers") });
export const refreshBots = async () => setState({ bots: await api.get<BotDTO[]>("/api/bots") });

export async function loadMessages(botId: string) {
  const [page, inbox] = await Promise.all([
    api.get<{ messages: MessageDTO[]; hasMore: boolean }>(`/api/bots/${botId}/messages?limit=150`),
    api.get<InboxDTO[]>(`/api/bots/${botId}/inbox`),
  ]);
  setState((s) => ({
    messages: { ...s.messages, [botId]: page.messages },
    hasMore: { ...s.hasMore, [botId]: page.hasMore },
    inbox: { ...s.inbox, [botId]: inbox.filter((i) => i.threadId === MAIN) },
  }));
}

export async function loadOlder(botId: string) {
  const current = state.messages[botId] ?? [];
  if (!current.length) return;
  const page = await api.get<{ messages: MessageDTO[]; hasMore: boolean }>(`/api/bots/${botId}/messages?limit=150&before=${current[0].id}`);
  setState((s) => ({
    messages: { ...s.messages, [botId]: [...page.messages, ...(s.messages[botId] ?? [])] },
    hasMore: { ...s.hasMore, [botId]: page.hasMore },
  }));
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

const MAIN = "main";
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
  for (const botId of Object.keys(state.messages)) await loadMessages(botId).catch(() => {});
}

function apply(e: ServerEvent) {
  switch (e.type) {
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
    case "bot.state":
      setState((s) => ({
        bots: s.bots.map((b) => (b.id === e.botId ? { ...b, state: e.state } : b)),
        streaming: e.state === "idle" ? { ...s.streaming, [e.botId]: { text: "", thinking: "" } } : s.streaming,
      }));
      return;
    case "message":
      if (e.message.threadId !== MAIN) return; // other threads get their own views
      setState((s) => {
        const list = s.messages[e.botId];
        if (!list || list.some((m) => m.id === e.message.id)) return {};
        return {
          messages: { ...s.messages, [e.botId]: [...list, e.message] },
          streaming: e.message.role === "assistant" ? { ...s.streaming, [e.botId]: { text: "", thinking: "" } } : s.streaming,
        };
      });
      return;
    case "messages.cleared":
      if (e.threadId !== MAIN) return;
      setState((s) => ({ messages: { ...s.messages, [e.botId]: [] }, hasMore: { ...s.hasMore, [e.botId]: false } }));
      return;
    case "inbox":
      setState((s) => ({ inbox: { ...s.inbox, [e.botId]: e.inbox.filter((i) => i.threadId === MAIN) } }));
      return;
    case "delta":
      if (e.threadId !== MAIN) return;
      setState((s) => {
        const cur = s.streaming[e.botId] ?? { text: "", thinking: "" };
        const next = e.kind === "text" ? { ...cur, text: cur.text + e.text } : { ...cur, thinking: cur.thinking + e.text };
        return { streaming: { ...s.streaming, [e.botId]: next } };
      });
      return;
    case "delta.reset":
      if (e.threadId !== MAIN) return;
      setState((s) => ({ streaming: { ...s.streaming, [e.botId]: { text: "", thinking: "" } } }));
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
    case "memories.changed":
      if (state.memories[e.botId]) void loadMemories(e.botId);
      return;
    case "routines.changed":
      if (state.routines[e.botId]) void loadRoutines(e.botId);
      return;
    case "error":
      return; // shown as a notice in the chat
  }
}
