// A model whose replies a test scripts turn by turn, as a pi provider (`@earendil-works/pi-ai`): each turn
// may stream words and thinking, wait, fail, or end with words and tool calls. Add it with
// `models.add(scripted.entry)` and give the bot the model "<id>/any".

import { type AssistantMessage, createAssistantMessageEventStream, createProvider, type TranscriptContext } from "@earendil-works/pi-ai";
import type { ProviderEntry } from "../../src/server/agent/models.ts";

/** What a scripted turn can do while it runs. */
export interface Turn {
  /** The request: the system prompt and the messages pi sent. */
  context: TranscriptContext;
  signal?: AbortSignal;
  text(delta: string): void;
  thinking(delta: string): void;
}

/** How a scripted turn ends: its words (streamed ones are kept when left out) and its tool calls. */
export interface Reply {
  text?: string;
  calls?: { id: string; name: string; input: Record<string, unknown> }[];
  /** What the provider says it stopped for; by default "toolUse" with calls, else "stop". */
  stopReason?: "stop" | "toolUse";
}

export type Step = (turn: Turn) => Reply | Promise<Reply>;

const ZERO = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export function scriptedModel(
  steps: Step[],
  id = "scripted",
  options: { contextWindow?: number } = {},
): { entry: ProviderEntry; requests: TranscriptContext[]; steps: Step[] } {
  const requests: TranscriptContext[] = [];
  const streamSimple = (model: any, context: TranscriptContext, options?: { signal?: AbortSignal }) => {
    const s = createAssistantMessageEventStream();
    requests.push(context);
    const step: Step = steps.shift() ?? (() => ({ text: "done" }));
    const partial: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: ZERO,
      stopReason: "stop",
      timestamp: Date.now(),
    } as AssistantMessage;
    let said = "";
    let thought = "";
    const turn: Turn = {
      context,
      signal: options?.signal,
      text(delta) {
        if (!said) partial.content.push({ type: "text", text: "" });
        said += delta;
        const at = partial.content.findIndex((c) => c.type === "text");
        (partial.content[at] as { text: string }).text = said;
        s.push({ type: "text_delta", contentIndex: at, delta, partial });
      },
      thinking(delta) {
        if (!thought) partial.content.push({ type: "thinking", thinking: "" });
        thought += delta;
        const at = partial.content.findIndex((c) => c.type === "thinking");
        (partial.content[at] as { thinking: string }).thinking = thought;
        s.push({ type: "thinking_delta", contentIndex: at, delta, partial });
      },
    };
    void (async () => {
      s.push({ type: "start", partial });
      try {
        const aborted = new Promise<never>((_r, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
        const reply = await Promise.race([Promise.resolve(step(turn)), aborted]);
        const content: AssistantMessage["content"] = [];
        if (thought) content.push({ type: "thinking", thinking: thought });
        const text = reply.text ?? said;
        if (text) content.push({ type: "text", text });
        for (const c of reply.calls ?? []) content.push({ type: "toolCall", id: c.id, name: c.name, arguments: c.input as never });
        const stopReason = reply.stopReason ?? (reply.calls?.length ? "toolUse" : "stop");
        // Tokens as a provider counts them, about four characters each: pi decides on compaction by them.
        const input = Math.ceil(JSON.stringify(context.messages).length / 4);
        const output = Math.ceil(JSON.stringify(content).length / 4);
        const message = {
          ...partial,
          content,
          stopReason,
          usage: { ...ZERO, input, output, totalTokens: input + output },
        } as AssistantMessage;
        s.push({ type: "done", reason: stopReason, message });
        s.end(message);
      } catch (err) {
        const reason = options?.signal?.aborted ? "aborted" : "error";
        const message = {
          ...partial,
          stopReason: reason,
          errorMessage: err instanceof Error ? err.message : String(err),
        } as AssistantMessage;
        s.push({ type: "error", reason, error: message });
        s.end(message);
      }
    })();
    return s;
  };
  const pi = createProvider({
    id,
    name: id,
    auth: { apiKey: { name: id, resolve: async () => ({ auth: {} }) } },
    models: [
      {
        id: "any",
        name: "any",
        api: "scripted",
        provider: id,
        baseUrl: "",
        reasoning: false,
        input: ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: options.contextWindow ?? 100_000,
        maxTokens: 1_000,
      } as never,
    ],
    api: { scripted: { stream: streamSimple, streamSimple } } as never,
  });
  return { entry: { id, label: "Scripted", type: "mock", api: "scripted", asksForModels: false, pi }, requests, steps };
}
