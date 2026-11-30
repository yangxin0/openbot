// Messages exchanged between the OpenBot server and a computer agent.
//
// Each computer keeps ONE persistent WebSocket to the server
// (`/api/computer/ws`, `Authorization: Bearer <computer token>`). The server
// never connects to a computer; every tool call travels down that socket and
// its output comes back up the same socket.

export const PROTOCOL_VERSION = 1;

/** Seconds between heartbeats the computer sends while idle. */
export const HEARTBEAT_INTERVAL_SECONDS = 15;
/** A side that hears nothing for this long treats the connection as dead. */
export const HEARTBEAT_TIMEOUT_SECONDS = 45;

export type ComputerToolName = "shell" | "read_file" | "write_file" | "edit_file" | "list_files" | "screenshot";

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

/** Context the server sends with every tool call. */
export interface ToolCallContext {
  botId: string;
  botName: string;
  /** Working folder of the bot on this computer. May start with `~`. */
  workspace: string;
}

export type ToolResultContent =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string };

// ---------- computer -> server ----------

export interface HelloMessage {
  t: "hello";
  protocol: number;
  info: ComputerInfo;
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
}

export type ComputerToServer = HelloMessage | PingMessage | ToolOutputMessage | ToolResultMessage;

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
}

export interface ToolCancelMessage {
  t: "tool.cancel";
  id: string;
}

export type ServerToComputer = WelcomeMessage | PongMessage | ToolCallMessage | ToolCancelMessage;

export function parseJson<T>(raw: string | Buffer | ArrayBuffer | Uint8Array): T | null {
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw as ArrayBuffer);
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
