// OpenAI Responses API (`POST /responses`). Requests use `store: false`, so
// the server keeps no conversation state; reasoning items come back encrypted
// and are replayed to the same provider on the next turn.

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

/** Stored block holding a Responses API reasoning item; other providers ignore it. */
export const REASONING_BLOCK = "openai_reasoning";

export class OpenAIResponsesProvider extends OpenAIBase implements ModelProvider {
  async turn(req: TurnRequest): Promise<TurnResult> {
    const reasoning = isOpenAIReasoningModel(req.model);
    const body: Record<string, unknown> = {
      model: req.model,
      instructions: req.system,
      input: toResponsesInput(req.messages, this.id, { images: this.images }),
      tools: req.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        parameters: t.input_schema,
        strict: false,
      })),
      stream: true,
      store: false,
    };
    if (reasoning) {
      body.reasoning = { effort: openAIEffort(req.effort), summary: "auto" };
      body.include = ["reasoning.encrypted_content"];
    }

    const stream = await this.post("/responses", body, req.signal);
    let final: any = null;
    for await (const data of sseData(stream)) {
      let event: any;
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      switch (event.type) {
        case "response.output_text.delta":
          if (event.delta) req.onText(event.delta);
          break;
        case "response.reasoning_summary_text.delta":
          if (event.delta) req.onThinking(event.delta);
          break;
        case "response.completed":
        case "response.incomplete":
          final = event.response;
          break;
        case "response.failed":
          throw new ProviderError(`${this.label}: ${event.response?.error?.message ?? "the response failed"}`);
        case "error":
          throw new ProviderError(`${this.label}: ${event.message ?? event.error?.message ?? "stream error"}`);
      }
    }
    if (!final) throw new ProviderError(`${this.label} closed the stream before the response was complete.`);
    return fromResponsesOutput(final, this.id);
  }
}

export function fromResponsesOutput(response: any, providerId: string): TurnResult {
  const content: any[] = [];
  let refused = false;
  for (const item of response.output ?? []) {
    if (item.type === "reasoning") {
      content.push({
        type: REASONING_BLOCK,
        provider: providerId,
        summary: (item.summary ?? []).map((s: any) => s.text).join("\n\n"),
        item: { type: "reasoning", id: item.id, summary: item.summary ?? [], encrypted_content: item.encrypted_content ?? null },
      });
    } else if (item.type === "message") {
      for (const part of item.content ?? []) {
        if (part.type === "output_text" && part.text) content.push({ type: "text", text: part.text });
        if (part.type === "refusal") {
          refused = true;
          content.push({ type: "text", text: part.refusal });
        }
      }
    } else if (item.type === "function_call") {
      content.push({ type: "tool_use", id: item.call_id, name: item.name, input: parseArguments(item.arguments) });
    }
  }
  const reason = response.incomplete_details?.reason;
  const stopReason: StopReason = content.some((b) => b.type === "tool_use")
    ? "tool_use"
    : refused || reason === "content_filter"
      ? "refusal"
      : response.status === "incomplete" && reason === "max_output_tokens"
        ? "max_tokens"
        : "end_turn";
  const usage = response.usage ? { input: response.usage.input_tokens ?? 0, output: response.usage.output_tokens ?? 0 } : undefined;
  return { content, stopReason, usage };
}

export function toResponsesInput(messages: ConversationMessage[], providerId: string, opts: { images?: boolean } = {}): any[] {
  const withImages = opts.images !== false;
  const items: any[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      let text = "";
      const flushText = () => {
        if (text) items.push({ role: "assistant", content: text });
        text = "";
      };
      for (const b of m.content) {
        if (b.type === "text") text += b.text;
        else if (b.type === "compaction") text += compactionText(b);
        else if (b.type === "tool_use") {
          flushText();
          items.push({ type: "function_call", call_id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) });
        } else if (b.type === REASONING_BLOCK && b.provider === providerId && b.item?.encrypted_content) {
          flushText();
          items.push(b.item);
        }
      }
      flushText();
      continue;
    }
    const parts: any[] = [];
    const images: string[] = [];
    for (const b of m.content) {
      if (b.type === "tool_result") {
        const text = toolResultText(b);
        items.push({
          type: "function_call_output",
          call_id: b.tool_use_id,
          output: withImages ? text : text.replace("[image attached below]", NO_IMAGE_NOTE),
        });
        if (withImages) images.push(...toolResultImages(b));
      } else if (b.type === "text") {
        parts.push({ type: "input_text", text: b.text });
      } else if (b.type === "image" && b.source?.type === "base64") {
        parts.push(
          withImages
            ? { type: "input_image", image_url: `data:${b.source.media_type};base64,${b.source.data}` }
            : { type: "input_text", text: NO_IMAGE_NOTE },
        );
      } else if (isStoredFile(b)) {
        // A text file somebody added, in words: its name, then its text.
        parts.push({ type: "input_text", text: fileAsText(b) });
      }
    }
    if (images.length) {
      parts.unshift(
        { type: "input_text", text: "Images returned by the tool calls above:" },
        ...images.map((url) => ({ type: "input_image", image_url: url })),
      );
    }
    if (parts.length) items.push({ role: "user", content: parts });
  }
  return items;
}
