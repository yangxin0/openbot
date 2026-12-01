import type { Effort, ModelOption } from "../../../shared/api.ts";

/** A stored conversation message, in the Anthropic Messages format. */
export interface ConversationMessage {
  role: "user" | "assistant";
  content: any[];
}

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /**
   * Set for tools that match an Anthropic client toolset. Claude models that
   * support the toolset get it instead of this function tool.
   */
  toolset?: "browser" | "computer";
}

export interface TurnRequest {
  model: string; // the provider's own model name (no "provider/" prefix)
  system: string;
  messages: ConversationMessage[];
  tools: ToolSpec[];
  effort: Effort;
  signal: AbortSignal;
  onText: (delta: string) => void;
  onThinking: (delta: string) => void;
  /** The provider restarted the turn; drop the streamed text so far. */
  onReset: () => void;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "pause_turn" | "other";

export interface TurnResult {
  /** Assistant content blocks to store and replay, in Anthropic format. */
  content: any[];
  stopReason: StopReason;
  /** Human-readable note for a refusal or other unusual stop. */
  note?: string;
  /** Tokens the turn used, when the provider says (input includes cached input). */
  usage?: { input: number; output: number };
}

export interface ModelProvider {
  readonly id: string;
  readonly label: string;
  listModels(): Promise<ModelOption[]>;
  turn(req: TurnRequest): Promise<TurnResult>;
}

export class ProviderError extends Error {}
