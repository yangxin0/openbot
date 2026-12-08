import type { Effort, ModelOption } from "../../../shared/api.ts";

/** A model as its provider lists it; the server adds whose it is and its own name (`Models`). */
export type ListedModel = Pick<ModelOption, "id" | "label">;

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
  /**
   * Whether `listModels` asks the provider (a real call that shows its key works) or
   * returns a list someone wrote (an admin's, or a test's).
   */
  readonly asksForModels?: boolean;
  /**
   * The models this provider offers. Never a list of our own: the provider is asked,
   * unless an admin wrote the list. Throws, with the provider's words, when it cannot be asked.
   */
  listModels(): Promise<ListedModel[]>;
  turn(req: TurnRequest): Promise<TurnResult>;
  /** It is replaced or removed: what it holds open may go. */
  close?(): void;
}

export class ProviderError extends Error {}
