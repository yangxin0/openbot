// OpenAI Chat Completions API (`POST /chat/completions`), which most
// OpenAI-compatible servers speak: OpenAI, xAI Grok, Ollama, OpenRouter, vLLM.
// The conversation is stored in Anthropic format and translated every turn.

import { fileAsText, isStoredFile } from "../../../shared/message-files.ts";
import { compactionText, NO_IMAGE_NOTE, OpenAIBase, parseArguments, toolResultImages, toolResultText } from "./openai-common.ts";
import { isOpenAIReasoningModel, openAIEffort, sseData } from "./sse.ts";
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

export class OpenAIChatProvider extends OpenAIBase implements ModelProvider {
  async turn(req: TurnRequest): Promise<TurnResult> {
    const body: Record<string, unknown> = {
      model: req.model,
      stream: true,
      messages: [{ role: "system", content: req.system } as ChatMessage, ...toChatMessages(req.messages, { images: this.images })],
    };
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.input_schema },
      }));
    }
    if (isOpenAIReasoningModel(req.model)) body.reasoning_effort = openAIEffort(req.effort);

    const stream = await this.post("/chat/completions", body, req.signal);
    let text = "";
    let finish: string | null = null;
    let usage: { input: number; output: number } | undefined;
    const calls: { id: string; name: string; args: string }[] = [];

    for await (const data of sseData(stream)) {
      if (data === "[DONE]") break;
      let chunk: any;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) throw new ProviderError(`${this.label}: ${chunk.error.message ?? JSON.stringify(chunk.error)}`);
      // Servers that report usage send it in a chunk of its own, often the last.
      if (chunk.usage) usage = { input: chunk.usage.prompt_tokens ?? 0, output: chunk.usage.completion_tokens ?? 0 };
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
        // OpenAI sends the name once; some compatible servers repeat it in every chunk.
        if (tc.function?.name && !calls[i].name) calls[i].name = tc.function.name;
        if (tc.function?.arguments) calls[i].args += tc.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }

    const content: any[] = [];
    if (text) content.push({ type: "text", text });
    for (const c of calls.filter(Boolean)) {
      content.push({
        type: "tool_use",
        id: c.id || `call_${crypto.randomUUID().replace(/-/g, "")}`,
        name: c.name,
        input: parseArguments(c.args),
      });
    }
    const stopReason: StopReason =
      calls.length > 0 ? "tool_use" : finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : "end_turn";
    return { content, stopReason, usage };
  }
}

export function toChatMessages(messages: ConversationMessage[], opts: { images?: boolean } = {}): ChatMessage[] {
  const images = opts.images !== false;
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      const text = m.content.map((b) => (b.type === "text" ? b.text : compactionText(b))).join("");
      const toolCalls: ToolCall[] = m.content
        .filter((b) => b.type === "tool_use")
        .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      if (!text && toolCalls.length === 0) continue;
      out.push({ role: "assistant", content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
      continue;
    }
    // Tool results become `tool` messages; the rest stays a user message.
    const parts: any[] = [];
    const toolImages: string[] = [];
    for (const b of m.content) {
      if (b.type === "tool_result") {
        const text = toolResultText(b);
        out.push({
          role: "tool",
          tool_call_id: b.tool_use_id,
          content: images ? text : text.replace("[image attached below]", NO_IMAGE_NOTE),
        });
        if (images) toolImages.push(...toolResultImages(b));
      } else if (b.type === "text") {
        parts.push({ type: "text", text: b.text });
      } else if (b.type === "image" && b.source?.type === "base64") {
        parts.push(
          images
            ? { type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } }
            : { type: "text", text: NO_IMAGE_NOTE },
        );
      } else if (isStoredFile(b)) {
        // A text file somebody added: this API takes no documents, so it gets the file in words.
        parts.push({ type: "text", text: fileAsText(b) });
      }
    }
    // Tool messages cannot carry images, so screenshots follow as a user message.
    if (toolImages.length) {
      parts.unshift(
        { type: "text", text: "Images returned by the tool calls above:" },
        ...toolImages.map((url) => ({ type: "image_url", image_url: { url } })),
      );
    }
    if (parts.length) {
      const onlyText = parts.every((p) => p.type === "text");
      out.push({ role: "user", content: onlyText ? parts.map((p) => p.text).join("\n") : parts });
    }
  }
  return out;
}
