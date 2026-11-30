// Server-sent events from a fetch() body: yields the data of each event.

export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  const flush = function* () {
    if (data.length) yield data.join("\n");
    data = [];
  };
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line === "")
        yield* flush(); // blank line ends an event
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      // "event:", "id:" and comments are not needed: the JSON carries its type.
    }
  }
  if (buffer.startsWith("data:")) data.push(buffer.slice(5).replace(/^ /, ""));
  yield* flush();
}

/** OpenAI reasoning models take `reasoning` / `reasoning_effort`; others reject it. */
/** OpenAI reasoning models, also behind a router that prefixes the vendor ("openai/gpt-5"). */
export function isOpenAIReasoningModel(model: string): boolean {
  return /^(openai\/)?(o\d|gpt-5|codex)/i.test(model);
}

export function openAIEffort(effort: string): "low" | "medium" | "high" {
  return effort === "low" ? "low" : effort === "medium" ? "medium" : "high";
}
