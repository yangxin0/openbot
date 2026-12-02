import { afterAll, describe, expect, test } from "bun:test";
import { AnthropicProvider, replayable } from "../src/server/agent/providers/anthropic.ts";
import { createProvider, Models } from "../src/server/agent/providers/index.ts";
import { OpenAIChatProvider, toChatMessages } from "../src/server/agent/providers/openai-chat.ts";
import { browserStateText } from "../src/server/agent/providers/openai-common.ts";
import { OpenAIResponsesProvider, toResponsesInput } from "../src/server/agent/providers/openai-responses.ts";
import type { ConversationMessage, TurnRequest } from "../src/server/agent/providers/types.ts";
import { loadConfig, loadProviders } from "../src/server/config.ts";

// ---------- a fake OpenAI-compatible server ----------

let lastBody: any = null;
let lastAuth: string | null = null;
let lastHeaders: Headers | null = null;
let nextEvents: unknown[] = [];
let nextStatus = 200;

// Started at load time: the providers below are built while the suites are defined.
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    lastAuth = req.headers.get("authorization");
    lastHeaders = req.headers;
    if (req.method === "GET") return Response.json({ data: [{ id: "fake-model" }] });
    lastBody = await req.json();
    if (nextStatus !== 200) return Response.json({ error: { message: "bad key" } }, { status: nextStatus });
    const body = `${nextEvents.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("")}`;
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  },
});

afterAll(() => {
  server.stop(true);
});

const base = () => `http://127.0.0.1:${server.port}/v1`;

function request(model: string, messages: ConversationMessage[], extra: Partial<TurnRequest> = {}) {
  const text: string[] = [];
  const thinking: string[] = [];
  const req: TurnRequest = {
    model,
    system: "You are a test bot.",
    messages,
    tools: [{ name: "shell", description: "Run a command", input_schema: { type: "object", properties: { command: { type: "string" } } } }],
    effort: "high",
    signal: new AbortController().signal,
    onText: (t) => text.push(t),
    onThinking: (t) => thinking.push(t),
    onReset: () => {},
    ...extra,
  };
  return { req, text, thinking };
}

const user = (text: string): ConversationMessage => ({ role: "user", content: [{ type: "text", text }] });

// ---------- Responses API ----------

describe("OpenAI Responses API", () => {
  const provider = new OpenAIResponsesProvider({ id: "openai", label: "OpenAI", baseUrl: base(), apiKey: "sk-test" });

  test("streams text and reasoning, returns text, tool calls and the reasoning item", async () => {
    nextStatus = 200;
    nextEvents = [
      { type: "response.reasoning_summary_text.delta", delta: "Thinking about it" },
      { type: "response.output_text.delta", delta: "Let me " },
      { type: "response.output_text.delta", delta: "check." },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            { type: "reasoning", id: "rs_1", summary: [{ type: "summary_text", text: "Thinking about it" }], encrypted_content: "ENC" },
            { type: "message", role: "assistant", content: [{ type: "output_text", text: "Let me check." }] },
            { type: "function_call", call_id: "call_1", name: "shell", arguments: '{"command":"ls"}' },
          ],
        },
      },
    ];
    const { req, text, thinking } = request("gpt-5", [user("list files")]);
    const result = await provider.turn(req);

    expect(text.join("")).toBe("Let me check.");
    expect(thinking.join("")).toBe("Thinking about it");
    expect(result.stopReason).toBe("tool_use");
    expect(result.content.map((b) => b.type)).toEqual(["openai_reasoning", "text", "tool_use"]);
    expect(result.content[2]).toEqual({ type: "tool_use", id: "call_1", name: "shell", input: { command: "ls" } });

    expect(lastAuth).toBe("Bearer sk-test");
    expect(lastBody).toMatchObject({
      model: "gpt-5",
      instructions: "You are a test bot.",
      store: false,
      stream: true,
      reasoning: { effort: "high", summary: "auto" },
      include: ["reasoning.encrypted_content"],
      input: [{ role: "user", content: [{ type: "input_text", text: "list files" }] }],
    });
    expect(lastBody.tools[0]).toMatchObject({ type: "function", name: "shell", description: "Run a command" });
  });

  test("non-reasoning models get no reasoning parameters", async () => {
    nextEvents = [{ type: "response.completed", response: { status: "completed", output: [] } }];
    await provider.turn(request("gpt-4.1", [user("hi")]).req);
    expect(lastBody.reasoning).toBeUndefined();
    expect(lastBody.include).toBeUndefined();
  });

  test("replays reasoning, calls and results; reasoning only to the provider that made it", () => {
    const history: ConversationMessage[] = [
      user("list files"),
      {
        role: "assistant",
        content: [
          {
            type: "openai_reasoning",
            provider: "openai",
            summary: "",
            item: { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "ENC" },
          },
          { type: "text", text: "Let me check." },
          { type: "tool_use", id: "call_1", name: "shell", input: { command: "ls" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "call_1", content: [{ type: "text", text: "a.txt" }] },
          { type: "text", text: "and hurry" },
        ],
      },
    ];
    expect(toResponsesInput(history, "openai")).toEqual([
      { role: "user", content: [{ type: "input_text", text: "list files" }] },
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "ENC" },
      { role: "assistant", content: "Let me check." },
      { type: "function_call", call_id: "call_1", name: "shell", arguments: '{"command":"ls"}' },
      { type: "function_call_output", call_id: "call_1", output: "a.txt" },
      { role: "user", content: [{ type: "input_text", text: "and hurry" }] },
    ]);
    expect(toResponsesInput(history, "azure").some((i) => i.type === "reasoning")).toBe(false);
  });

  test("a screenshot from a tool follows as an input image", () => {
    const items = toResponsesInput(
      [
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_2",
              content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }],
            },
          ],
        },
      ],
      "openai",
    );
    expect(items[0]).toEqual({ type: "function_call_output", call_id: "call_2", output: "[image attached below]" });
    expect(items[1].content[1]).toEqual({ type: "input_image", image_url: "data:image/png;base64,AAAA" });
  });

  test("an output limit and a refusal map to stop reasons", async () => {
    nextEvents = [
      {
        type: "response.incomplete",
        response: {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [{ type: "message", content: [{ type: "output_text", text: "cut" }] }],
        },
      },
    ];
    expect((await provider.turn(request("gpt-5", [user("x")]).req)).stopReason).toBe("max_tokens");
    nextEvents = [
      {
        type: "response.completed",
        response: { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "No." }] }] },
      },
    ];
    const refused = await provider.turn(request("gpt-5", [user("x")]).req);
    expect(refused.stopReason).toBe("refusal");
    expect(refused.content).toEqual([{ type: "text", text: "No." }]);
  });

  test("errors carry the server's message", async () => {
    nextEvents = [{ type: "response.failed", response: { error: { message: "model overloaded" } } }];
    await expect(provider.turn(request("gpt-5", [user("x")]).req)).rejects.toThrow("model overloaded");
    nextStatus = 401;
    await expect(provider.turn(request("gpt-5", [user("x")]).req)).rejects.toThrow("API key was rejected");
    nextStatus = 200;
  });
});

// ---------- Chat Completions ----------

describe("OpenAI Chat Completions", () => {
  const provider = new OpenAIChatProvider({ id: "xai", label: "xAI", baseUrl: base(), apiKey: "xai-test" });

  test("assembles streamed text and tool calls", async () => {
    nextEvents = [
      { choices: [{ delta: { content: "On it." } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_9", function: { name: "shell", arguments: '{"comm' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'and":"pwd"}' } }] }, finish_reason: "tool_calls" }] },
      "[DONE]",
    ];
    const { req, text } = request("grok-4", [user("where am I")]);
    const result = await provider.turn(req);
    expect(text.join("")).toBe("On it.");
    expect(result).toEqual({
      content: [
        { type: "text", text: "On it." },
        { type: "tool_use", id: "call_9", name: "shell", input: { command: "pwd" } },
      ],
      stopReason: "tool_use",
    });
    expect(lastBody.messages[0]).toEqual({ role: "system", content: "You are a test bot." });
    expect(lastBody.tools[0]).toMatchObject({ type: "function", function: { name: "shell" } });
    expect(lastBody.reasoning_effort).toBeUndefined();
  });

  test("OpenAI reasoning models get reasoning_effort", async () => {
    nextEvents = [{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, "[DONE]"];
    await provider.turn(request("o4-mini", [user("x")], { effort: "low" }).req);
    expect(lastBody.reasoning_effort).toBe("low");
  });

  test("a tool name repeated in every chunk is not doubled", async () => {
    nextEvents = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "shell", arguments: '{"command":' } }] } }] },
      {
        choices: [
          { delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "shell", arguments: '"ls"}' } }] }, finish_reason: "tool_calls" },
        ],
      },
      "[DONE]",
    ];
    const result = await provider.turn(request("qwen3", [user("list")]).req);
    expect(result.content).toEqual([{ type: "tool_use", id: "c1", name: "shell", input: { command: "ls" } }]);
  });

  test("OpenAI models behind a router still get reasoning_effort", async () => {
    nextEvents = [{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, "[DONE]"];
    await provider.turn(request("openai/gpt-5", [user("x")], { effort: "medium" }).req);
    expect(lastBody.reasoning_effort).toBe("medium");
    await provider.turn(request("meta-llama/llama-4", [user("x")]).req);
    expect(lastBody.reasoning_effort).toBeUndefined();
  });

  test("custom headers and a key header for compatible endpoints", async () => {
    const azure = createProvider({
      id: "azure",
      type: "openai-chat",
      baseUrl: base(),
      apiKey: "az-key",
      apiKeyHeader: "api-key",
      headers: { "X-Title": "OpenBot" },
    });
    nextEvents = [{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, "[DONE]"];
    await azure.turn(request("gpt-4.1", [user("x")]).req);
    expect(lastHeaders?.get("api-key")).toBe("az-key");
    expect(lastHeaders?.get("authorization")).toBeNull();
    expect(lastHeaders?.get("x-title")).toBe("OpenBot");
  });

  test("text-only models get a note instead of images", () => {
    const shot = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    const history: ConversationMessage[] = [
      user("look"),
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "screenshot", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [shot] }] },
      { role: "user", content: [{ type: "text", text: "and this" }, shot] },
    ];
    const withImages = JSON.stringify(toChatMessages(history));
    expect(withImages).toContain("image_url");
    const textOnly = toChatMessages(history, { images: false });
    expect(JSON.stringify(textOnly)).not.toContain("image_url");
    expect(textOnly[2]).toEqual({
      role: "tool",
      tool_call_id: "t1",
      content: "[An image was returned here, but this model cannot see images.]",
    });
    expect(JSON.stringify(toResponsesInput(history, "x", { images: false }))).not.toContain("input_image");
  });

  test("tool results become tool messages and skip other providers' blocks", () => {
    const out = toChatMessages([
      user("go"),
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", signature: "sig" },
          { type: "openai_reasoning", provider: "openai", item: {} },
          { type: "tool_use", id: "toolu_1", name: "shell", input: { command: "ls" } },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", is_error: true, content: [{ type: "text", text: "denied" }] }],
      },
    ]);
    expect(out).toEqual([
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "toolu_1", type: "function", function: { name: "shell", arguments: '{"command":"ls"}' } }],
      },
      { role: "tool", tool_call_id: "toolu_1", content: "ERROR: denied" },
    ]);
  });
});

// ---------- Anthropic replay and configuration ----------

describe("Anthropic replay", () => {
  test("drops OpenAI blocks and messages left empty", () => {
    const out = replayable([
      user("hi"),
      { role: "assistant", content: [{ type: "openai_reasoning", provider: "openai", item: {} }] },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
    ]);
    expect(out).toEqual([user("hi"), { role: "assistant", content: [{ type: "text", text: "hello" }] }]);
  });

  test("starts at the latest compaction block with a user stub", () => {
    const out = replayable([user("old"), { role: "assistant", content: [{ type: "compaction", content: "summary" }] }, user("new")]);
    expect(out[0].role).toBe("user");
    expect(out[1].content[0].type).toBe("compaction");
    expect(out).toHaveLength(3);
  });
});

describe("Anthropic toolsets", () => {
  const provider = new AnthropicProvider({ apiKey: "test" });
  const tools = [
    { name: "shell", description: "Run a command", input_schema: { type: "object" } },
    { name: "browser", description: "Use the browser", input_schema: { type: "object" }, toolset: "browser" as const },
    { name: "computer", description: "Use the desktop", input_schema: { type: "object" }, toolset: "computer" as const },
  ];
  const req = (model: string) => provider.buildRequest({ model, system: "s", messages: [user("hi")], tools, effort: "high" });

  test("supported models get the browser toolset instead of the function tool", () => {
    const params = req("claude-opus-5-5");
    const types = params.tools!.map((t: any) => t.type ?? t.name);
    expect(types).toContain("browser_toolset_20260801");
    expect(types).not.toContain("browser");
    expect(types).toContain("shell");
  });

  test("uploads are turned on; nothing else optional is", () => {
    const params = new AnthropicProvider({ apiKey: "k" }).buildRequest({
      model: "claude-opus-5-5",
      system: "s",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools,
      effort: "high",
    } as any);
    expect(params.tools!.find((t: any) => t.type === "browser_toolset_20260801")).toEqual({
      type: "browser_toolset_20260801",
      configs: { file_upload: { enabled: true } },
    } as any);
  });

  test("the other providers get the tabs and downloads in words", () => {
    expect(
      browserStateText({
        type: "browser_state",
        tabs: [{ tab_id: "tab-1", title: "T", url: "https://x.example/", active: true }],
        state_changes: [
          { type: "download_completed", download_id: "dl-1", url: "https://x.example/a.csv", path: "/w/downloads/a.csv", size_bytes: 5 },
          { type: "download_failed", download_id: "dl-2", url: "", error: "too large" },
        ],
      }),
    ).toBe(
      'Tabs:\n  - tab-1: "T" (https://x.example/) (current)\nDownload dl-1 from https://x.example/a.csv completed, saved to /w/downloads/a.csv (5 bytes).\nDownload dl-2 failed: too large.',
    );
  });

  test("the computer toolset only goes to the models that take it", () => {
    const names = (model: string) => req(model).tools!.map((t: any) => t.type ?? t.name);
    expect(names("claude-sonnet-5-5")).toEqual(expect.arrayContaining(["computer_toolset_20260801", "browser_toolset_20260801"]));
    expect(names("claude-sonnet-5-5")).not.toContain("computer");
    expect(names("claude-opus-5")).toContain("browser_toolset_20260801");
    expect(names("claude-opus-5")).toContain("computer");
    expect(names("claude-opus-5")).not.toContain("computer_toolset_20260801");
  });

  test("other models get the function tool", () => {
    const names = req("claude-haiku-4-5").tools!.map((t: any) => t.name ?? t.type);
    expect(names).toContain("browser");
    expect(names).not.toContain("browser_toolset_20260801");
  });
});

describe("a provider's models are the provider's", () => {
  // A stand-in for Anthropic's Models API (two pages), or its refusal.
  let refusal: { status: number; message: string } | null = null;
  const asked: { path: string; key: string | null; auth: string | null }[] = [];
  const anthropic = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      asked.push({ path: url.pathname + url.search, key: req.headers.get("x-api-key"), auth: req.headers.get("authorization") });
      if (refusal) {
        return Response.json({ type: "error", error: { type: "permission_error", message: refusal.message } }, { status: refusal.status });
      }
      const model = (id: string, name: string) => ({ type: "model", id, display_name: name, created_at: "2026-01-01T00:00:00Z" });
      return url.searchParams.get("after_id")
        ? Response.json({
            data: [model("claude-haiku-5-5", "Claude Haiku 5.5")],
            has_more: false,
            first_id: "claude-haiku-5-5",
            last_id: "claude-haiku-5-5",
          })
        : Response.json({
            data: [model("claude-opus-5-5", "Claude Opus 5.5"), model("claude-sonnet-5-5", "Claude Sonnet 5.5")],
            has_more: true,
            first_id: "claude-opus-5-5",
            last_id: "claude-sonnet-5-5",
          });
    },
  });
  afterAll(() => anthropic.stop(true));
  const there = () => `http://127.0.0.1:${anthropic.port}`;

  test("Anthropic is asked what this key can use: no list of our own", async () => {
    refusal = null;
    asked.length = 0;
    const provider = new AnthropicProvider({ apiKey: "sk-ant-test", baseURL: there() });
    expect(provider.asksForModels).toBe(true);
    expect(await provider.listModels()).toEqual([
      { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "anthropic/claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "anthropic/claude-haiku-5-5", label: "Claude Haiku 5.5" },
    ]);
    expect(asked.map((a) => a.path.split("?")[0])).toEqual(["/v1/models", "/v1/models"]);
    expect(asked[0].auth).toBe("Bearer sk-ant-test");

    // A bearer token instead of a key.
    asked.length = 0;
    await new AnthropicProvider({ authToken: "token-1", baseURL: there() }).listModels();
    expect(asked[0].auth).toBe("Bearer token-1");

    // A list the admin wrote is used as written, and nothing is asked.
    asked.length = 0;
    const written = new AnthropicProvider({ apiKey: "k", baseURL: there(), models: ["claude-opus-5-5"] });
    expect(written.asksForModels).toBe(false);
    expect(await written.listModels()).toEqual([{ id: "anthropic/claude-opus-5-5", label: "Anthropic claude-opus-5-5" }]);
    expect(asked).toEqual([]);
  });

  test("a provider that refuses offers no models and is marked with what it said", async () => {
    // What Anthropic answers a server in a region it does not serve.
    refusal = { status: 403, message: "Request not allowed" };
    const models = new Models({
      ...loadConfig({ ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: there(), OPENAI_API_KEY: "o", OPENAI_BASE_URL: base() }),
    });
    await models.refresh();
    expect(models.list().map((m) => m.id)).toEqual(["openai/fake-model"]);
    expect(models.health.get("anthropic")).toMatchObject({ ok: false, error: "Anthropic answered 403 (Request not allowed)" });
    // The one that answered is marked as working: asking for its models was a real call.
    expect(models.health.get("openai")).toMatchObject({ ok: true, error: null });

    // Allowed again: its models are back and its light is on.
    refusal = null;
    await models.refresh();
    expect(models.list().map((m) => m.id)).toContain("anthropic/claude-opus-5-5");
    expect(models.health.get("anthropic")).toMatchObject({ ok: true, error: null });
  });

  test("an OpenAI-compatible service that cannot be asked says why", async () => {
    const closed = new OpenAIChatProvider({ id: "gone", label: "Gone", baseUrl: "http://127.0.0.1:9/v1" });
    await expect(closed.listModels()).rejects.toThrow("Gone could not be reached");
    // An address that answers, but not with models.
    const wrong = new OpenAIChatProvider({ id: "wrong", label: "Wrong", baseUrl: `${there()}/nothing` });
    refusal = { status: 404, message: "no such page" };
    await expect(wrong.listModels()).rejects.toThrow("Wrong answered 404 (no such page)");
    refusal = null;
  });
});

describe("provider configuration", () => {
  test("shortcuts: OpenAI uses the Responses API unless OPENAI_API=chat; xAI uses Chat Completions", () => {
    const list = loadProviders({ ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o", XAI_API_KEY: "x" });
    expect(list.map((p) => [p.id, p.type, p.env])).toEqual([
      ["anthropic", "anthropic", "ANTHROPIC_API_KEY"],
      ["openai", "openai-responses", "OPENAI_API_KEY"],
      ["xai", "openai-chat", "XAI_API_KEY"],
    ]);
    expect(loadProviders({ OPENAI_API_KEY: "o", OPENAI_API: "chat" })[0].type).toBe("openai-chat");
  });

  test("a provider is on the server only when something set it: no key, no provider", () => {
    expect(loadProviders({})).toEqual([]);
    expect(loadProviders({ OPENAI_API_KEY: "o" }).map((p) => p.id)).toEqual(["openai"]);
    // Anthropic by a key, a bearer token, an `ant auth login` profile or an address; the card names which.
    for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_BASE_URL"]) {
      expect(loadProviders({ [name]: "v" })).toMatchObject([{ id: "anthropic", env: name }]);
    }
    expect(loadProviders({ ANTHROPIC_API_KEY: "" })).toEqual([]);
  });

  test("OPENBOT_PROVIDERS adds providers, reads keys from env and replaces shortcuts", () => {
    const list = loadProviders({
      OPENAI_API_KEY: "o",
      LOCAL_KEY: "secret",
      OPENBOT_PROVIDERS: JSON.stringify([
        { id: "ollama", type: "openai-chat", baseUrl: "http://localhost:11434/v1", models: ["qwen3"] },
        { id: "openai", type: "openai-chat", baseUrl: "https://proxy.example/v1", apiKeyEnv: "LOCAL_KEY" },
      ]),
    });
    expect(list.find((p) => p.id === "ollama")).toMatchObject({ type: "openai-chat", models: ["qwen3"] });
    expect(list.find((p) => p.id === "openai")).toMatchObject({
      type: "openai-chat",
      baseUrl: "https://proxy.example/v1",
      apiKey: "secret",
    });
    expect(list.filter((p) => p.id === "openai")).toHaveLength(1);
  });

  test("invalid OPENBOT_PROVIDERS entries are refused", () => {
    const one = (p: object) => () =>
      loadProviders({ OPENBOT_PROVIDERS: JSON.stringify([{ id: "x", type: "openai-chat", baseUrl: "http://h/v1", ...p }]) });
    expect(one({ headers: { a: 1 } })).toThrow('"headers" of provider "x"');
    expect(one({ apiKeyHeader: "bad header" })).toThrow('"apiKeyHeader" of provider "x"');
    expect(one({ images: "no" })).toThrow('"images" of provider "x"');
    expect(one({ headers: { "HTTP-Referer": "https://bots.example" }, apiKeyHeader: "api-key", images: false })).not.toThrow();
    expect(() => loadProviders({ OPENBOT_PROVIDERS: "{" })).toThrow("not valid JSON");
    expect(() => loadProviders({ OPENBOT_PROVIDERS: '[{"id":"x","type":"nope"}]' })).toThrow('needs "type"');
    expect(() => loadProviders({ OPENBOT_PROVIDERS: '[{"id":"x","type":"openai-chat"}]' })).toThrow('needs "baseUrl"');
    expect(() => loadProviders({ OPENBOT_PROVIDERS: '[{"id":"Bad Id","type":"anthropic"}]' })).toThrow("not a valid id");
  });

  test("model ids resolve to providers; bare names are guessed", async () => {
    const models = new Models(
      loadConfig({
        OPENAI_API_KEY: "o",
        // The local fake server, so listing models never waits on the network.
        OPENAI_BASE_URL: base(),
        OPENBOT_PROVIDERS: '[{"id":"local","type":"openai-chat","baseUrl":"http://x/v1","models":["m1"]}]',
      }),
    );
    expect(models.resolve("local/m1").provider.id).toBe("local");
    expect(models.resolve("openai/gpt-5").model).toBe("gpt-5");
    expect(models.resolve("gpt-5").provider.id).toBe("openai");
    expect(() => models.resolve("claude-opus-5-5")).toThrow('The model provider "anthropic" is not configured');
    expect(() => models.resolve("anthropic/claude-opus-5-5")).toThrow('it has no provider "anthropic"');
    expect(() => models.resolve("grok-4")).toThrow("not configured");
    await models.refresh();
    expect(models.list().map((m) => m.id)).toContain("local/m1");
  });
});
