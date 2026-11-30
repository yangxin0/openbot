// Any OpenAI-compatible Chat Completions API: xAI Grok, OpenAI, Ollama,
// OpenRouter, vLLM. The conversation is stored in Anthropic format and
// translated here on every turn.

import type { ModelOption } from "../../../shared/api.ts";
import {
  type ConversationMessage,
  type ModelProvider,
  ProviderError,
  type StopReason,
  type TurnRequest,
  type TurnResult,
} from "./types.ts";

type ChatMessage =
  | { role: "system" | "user"; content: string | any[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export class OpenAICompatibleProvider implements ModelProvider {
  constructor(
    readonly id: string,
    readonly label: string,
    private baseURL: string,
    private apiKey: string | undefined,
    private fallbackModels: string[] = [],
  ) {
    this.baseURL = baseURL.replace(/\/+$/, "");
  }

  async listModels(): Promise<ModelOption[]> {
    try {
      const res = await fetch(`${this.baseURL}/models`, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { data?: { id: string }[] };
      const ids = (body.data ?? []).map((m) => m.id).sort();
      if (ids.length) return ids.map((id) => ({ id: `${this.id}/${id}`, label: `${this.label} ${id}` }));
    } catch {
      // fall through to the configured list
    }
    return this.fallbackModels.map((id) => ({ id: `${this.id}/${id}`, label: `${this.label} ${id}` }));
  }

  async turn(req: TurnRequest): Promise<TurnResult> {
    const body = {
      model: req.model,
      stream: true,
      messages: [{ role: "system", content: req.system } as ChatMessage, ...toChatMessages(req.messages)],
      tools: req.tools.length
        ? req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }))
        : undefined,
    };
    const res = await fetch(`${this.baseURL}/chat/completions`, {
      method: "POST",
      headers: { ...this.headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: req.signal,
    });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      throw new ProviderError(`${this.label} returned HTTP ${res.status}: ${text.slice(0, 500)}`);
    }

    let text = "";
    let finish: string | null = null;
    const calls: { id: string; name: string; args: string }[] = [];

    for await (const data of sseData(res.body)) {
      if (data === "[DONE]") break;
      let chunk: any;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) throw new ProviderError(`${this.label}: ${chunk.error.message ?? JSON.stringify(chunk.error)}`);
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === "string" && reasoning) req.onThinking(reasoning);
      if (typeof delta.content === "string" && delta.content) {
        text += delta.content;
        req.onText(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const i = typeof tc.index === "number" ? tc.index : calls.length;
        calls[i] ??= { id: "", name: "", args: "" };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].name += tc.function.name;
        if (tc.function?.arguments) calls[i].args += tc.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }

    const content: any[] = [];
    if (text) content.push({ type: "text", text });
    for (const c of calls.filter(Boolean)) {
      let input: unknown = {};
      try {
        input = c.args ? JSON.parse(c.args) : {};
      } catch {
        input = { __invalid_json: c.args };
      }
      content.push({ type: "tool_use", id: c.id || `call_${crypto.randomUUID()}`, name: c.name, input });
    }
    const stopReason: StopReason =
      calls.length > 0 ? "tool_use" : finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : "end_turn";
    return { content, stopReason };
  }

  private headers(): Record<string, string> {
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
  }
}

export function toChatMessages(messages: ConversationMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      // A Claude compaction summary becomes plain text, so switching a bot
      // from Claude to another provider keeps the earlier context.
      const text = m.content
        .map((b) =>
          b.type === "text" ? b.text : b.type === "compaction" && b.content ? `Summary of the earlier conversation:\n${b.content}\n\n` : "",
        )
        .join("");
      const toolCalls: ToolCall[] = m.content
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      out.push({ role: "assistant", content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
      continue;
    }
    // Tool results become `tool` messages; the rest stays a user message.
    const parts: any[] = [];
    for (const b of m.content) {
      if (b.type === "tool_result") {
        out.push({ role: "tool", tool_call_id: b.tool_use_id, content: toolResultText(b) });
      } else if (b.type === "text") {
        parts.push({ type: "text", text: b.text });
      } else if (b.type === "image" && b.source?.type === "base64") {
        parts.push({ type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
      }
    }
    if (parts.length) {
      const onlyText = parts.every((p) => p.type === "text");
      out.push({ role: "user", content: onlyText ? parts.map((p) => p.text).join("\n") : parts });
    }
  }
  return out;
}

function toolResultText(block: any): string {
  const prefix = block.is_error ? "ERROR: " : "";
  if (typeof block.content === "string") return prefix + block.content;
  const parts = (block.content ?? []).map((c: any) => (c.type === "text" ? c.text : `[${c.type} omitted]`));
  return prefix + parts.join("\n");
}

async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  if (buffer.startsWith("data:")) yield buffer.slice(5).trim();
}
