// The server's model providers, made with pi (`src/server/agent/models.ts`): which models each offers
// (its own list), how a refusal shows, how the admin's key and headers go, who a request says it is
// from, and which provider a bot's model names. Every provider here is a local fake.

import { afterAll, describe, expect, test } from "bun:test";
import { createProviderEntry, Models } from "../src/server/agent/models.ts";
import { loadConfig, loadProviders, type ProviderConfig } from "../src/server/config.ts";

/** What a fake provider was asked. */
interface Asked {
  path: string;
  headers: Headers;
}

// A stand-in for Anthropic's Models API (two pages) and Messages API, or a refusal of everything.
let refusal: { status: number; message: string } | null = null;
const asked: Asked[] = [];
const anthropic = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    asked.push({ path: url.pathname + url.search, headers: req.headers });
    if (refusal) {
      return Response.json({ type: "error", error: { type: "permission_error", message: refusal.message } }, { status: refusal.status });
    }
    const model = (id: string, name: string) => ({ type: "model", id, display_name: name, created_at: "2026-01-01T00:00:00Z" });
    if (url.pathname === "/v1/models") {
      return url.searchParams.get("after_id")
        ? Response.json({ data: [model("claude-haiku-5-5", "Claude Haiku 5.5")], has_more: false, last_id: "claude-haiku-5-5" })
        : Response.json({
            data: [model("claude-opus-5-5", "Claude Opus 5.5"), model("claude-sonnet-5-5", "Claude Sonnet 5.5")],
            has_more: true,
            last_id: "claude-sonnet-5-5",
          });
    }
    return Response.json({ type: "error", error: { type: "invalid_request_error", message: "not here" } }, { status: 400 });
  },
});

// An OpenAI-compatible service: a model list, and a chat answer streamed as Chat Completions does.
const openai = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    asked.push({ path: url.pathname, headers: req.headers });
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "fake-b" }, { id: "fake-a" }] });
    const chunk = (delta: object, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return new Response(`${chunk({ role: "assistant", content: "OK" })}${chunk({}, "stop")}data: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  },
});

afterAll(() => {
  anthropic.stop(true);
  openai.stop(true);
});

const anthropicAt = () => `http://127.0.0.1:${anthropic.port}`;
const openaiAt = () => `http://127.0.0.1:${openai.port}/v1`;

/** A registry with only the providers given. */
function registry(providers: ProviderConfig[] = [], extraModels: string[] = []) {
  const models = new Models({ ...loadConfig({}), providers: [], mockModel: false, extraModels });
  for (const p of providers) models.add(createProviderEntry(p));
  return models;
}

describe("a provider's models are the provider's", () => {
  test("Anthropic is asked what this key can use, page by page: no list of our own", async () => {
    refusal = null;
    asked.length = 0;
    const models = registry([{ id: "anthropic", type: "anthropic", label: "Anthropic", apiKey: "sk-ant-test", baseUrl: anthropicAt() }]);
    expect(models.get("anthropic")?.asksForModels).toBe(true);
    await models.refresh();
    expect(models.list().map((m) => [m.id, m.label])).toEqual([
      ["anthropic/claude-opus-5-5", "Claude Opus 5.5"],
      ["anthropic/claude-sonnet-5-5", "Claude Sonnet 5.5"],
      ["anthropic/claude-haiku-5-5", "Claude Haiku 5.5"],
    ]);
    expect(asked.map((a) => a.path)).toEqual(["/v1/models?limit=100", "/v1/models?limit=100&after_id=claude-sonnet-5-5"]);
    expect(asked[0]?.headers.get("x-api-key")).toBe("sk-ant-test");
    expect(models.health.get("anthropic")).toMatchObject({ ok: true, error: null });

    // A bearer token instead of a key.
    asked.length = 0;
    await registry([{ id: "anthropic", type: "anthropic", authToken: "token-1", baseUrl: anthropicAt() }]).refresh();
    expect(asked[0]?.headers.get("authorization")).toBe("Bearer token-1");
    expect(asked[0]?.headers.get("x-api-key")).toBeNull();

    // A list the admin wrote is used as written, and nothing is asked.
    asked.length = 0;
    const written = registry([
      { id: "anthropic", type: "anthropic", label: "Anthropic", apiKey: "k", baseUrl: anthropicAt(), models: ["claude-opus-5-5"] },
    ]);
    expect(written.get("anthropic")?.asksForModels).toBe(false);
    await written.refresh();
    expect(written.list().map((m) => m.id)).toEqual(["anthropic/claude-opus-5-5"]);
    expect(asked).toEqual([]);
  });

  test("a provider that refuses offers no models and is marked with what it said", async () => {
    // What Anthropic answers a server in a region it does not serve.
    refusal = { status: 403, message: "Request not allowed" };
    const models = registry([
      { id: "anthropic", type: "anthropic", label: "Anthropic", apiKey: "sk-ant-test", baseUrl: anthropicAt() },
      { id: "openai", type: "openai-chat", label: "OpenAI", apiKey: "o", baseUrl: openaiAt() },
    ]);
    await models.refresh();
    expect(models.list().map((m) => m.id)).toEqual(["openai/fake-a", "openai/fake-b"]);
    expect(models.health.get("anthropic")).toMatchObject({ ok: false, error: "Anthropic answered 403 (Request not allowed)" });
    // The one that answered is marked as working: asking for its models was a real call.
    expect(models.health.get("openai")).toMatchObject({ ok: true, error: null });

    // Refusing after it answered: what it listed before is not offered either.
    refusal = { status: 403, message: "Request not allowed" };
    await models.refresh();
    expect(models.list().map((m) => m.id)).toEqual(["openai/fake-a", "openai/fake-b"]);
    refusal = null;
    await models.refresh();
    refusal = { status: 403, message: "Request not allowed" };
    await models.refresh();
    expect(models.list().some((m) => m.id.startsWith("anthropic/"))).toBe(false);

    // Allowed again: its models are back and its light is on.
    refusal = null;
    await models.refresh();
    expect(models.list().map((m) => m.id)).toContain("anthropic/claude-opus-5-5");
    expect(models.health.get("anthropic")).toMatchObject({ ok: true, error: null });
  });

  test("an OpenAI-compatible service that cannot be asked says why", async () => {
    const models = registry([
      { id: "gone", type: "openai-chat", label: "Gone", baseUrl: "http://127.0.0.1:9/v1" },
      // An address that answers, but not with models.
      { id: "wrong", type: "openai-chat", label: "Wrong", baseUrl: `${anthropicAt()}/nothing` },
    ]);
    refusal = { status: 404, message: "no such page" };
    await models.refresh();
    refusal = null;
    expect(models.list()).toEqual([]);
    expect(models.health.get("gone")?.error).toStartWith("Gone could not be reached");
    expect(models.health.get("wrong")?.error).toBe("Wrong answered 404 (no such page)");
  });

  test("an ant profile cannot be used: the provider is marked with why", () => {
    const models = new Models({ ...loadConfig({ ANTHROPIC_PROFILE: "work" }), mockModel: false });
    expect(models.providerIds).toEqual([]);
    expect(models.health.get("anthropic")?.error).toBe("Anthropic needs an API key (an ant profile cannot be used).");
  });
});

describe("a request to a provider", () => {
  test("the admin's key header and headers, and nothing of pi's own key", async () => {
    asked.length = 0;
    const models = registry([
      {
        id: "azure",
        type: "openai-chat",
        label: "Azure",
        baseUrl: openaiAt(),
        apiKey: "az-key",
        apiKeyHeader: "api-key",
        headers: { "X-Title": "OpenBot" },
        models: ["gpt-4.1"],
      },
    ]);
    const target = models.resolve("azure/gpt-4.1");
    const answer = await models.pi.completeSimple(
      target.model,
      { messages: [{ role: "user", content: "x", timestamp: 0 }] },
      { maxRetries: 0 },
    );
    expect(answer.stopReason).toBe("stop");
    const sent = asked.find((a) => a.path.endsWith("/chat/completions"))!;
    expect(sent.headers.get("api-key")).toBe("az-key");
    expect(sent.headers.get("authorization")).toBeNull();
    expect(sent.headers.get("x-title")).toBe("OpenBot");
  });

  test("a provider pi credits (OpenRouter): no attribution of pi's, and OpenBot's own name", async () => {
    asked.length = 0;
    const models = registry([
      { id: "openrouter", type: "openai-chat", label: "OpenRouter", baseUrl: openaiAt(), apiKey: "k-or", models: ["m2"] },
    ]);
    const target = models.resolve("openrouter/m2");
    await models.pi.completeSimple(target.model, { messages: [{ role: "user", content: "x", timestamp: 0 }] }, { maxRetries: 0 });
    const sent = asked.find((a) => a.path.endsWith("/chat/completions"))!;
    expect([...sent.headers.keys()].filter((h) => /referer|openrouter|x-title/i.test(h))).toEqual([]);
    expect(sent.headers.get("user-agent")).toBe("OpenBot");
    expect(sent.headers.get("authorization")).toBe("Bearer k-or");
  });
});

describe("the model runtime a bot's session uses", () => {
  test("a request carries the admin's key; a provider removed meanwhile refuses rather than going elsewhere", async () => {
    asked.length = 0;
    const models = registry([
      { id: "anthropic", type: "openai-chat", label: "Mine", baseUrl: openaiAt(), apiKey: "k-admin", models: ["m"] },
    ]);
    const runtime = await models.runtime();
    const target = models.resolve("anthropic/m");
    const ask = () =>
      runtime.completeSimple(target.model, { messages: [{ role: "user", content: "x", timestamp: 0 }] }, { maxRetries: 0 } as never);
    expect((await ask()).stopReason).toBe("stop");
    expect(asked.find((a) => a.path.endsWith("/chat/completions"))?.headers.get("authorization")).toBe("Bearer k-admin");
    // Gone from the server: pi's own "anthropic" (which can read a key from the environment) does not answer instead.
    models.remove("anthropic");
    asked.length = 0;
    const after = await ask().catch((err: Error) => ({ stopReason: "error", errorMessage: err.message }));
    expect(after.stopReason).toBe("error");
    expect(String((after as { errorMessage?: string }).errorMessage)).toContain("no longer on this server");
    expect(asked).toEqual([]);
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
    expect(loadProviders({ OPENAI_API_KEY: "o", OPENAI_API: "chat" })[0]?.type).toBe("openai-chat");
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
        OPENAI_BASE_URL: openaiAt(),
        OPENBOT_PROVIDERS: '[{"id":"local","type":"openai-chat","baseUrl":"http://x/v1","models":["m1"]}]',
      }),
    );
    expect(models.resolve("local/m1").provider.id).toBe("local");
    expect(models.resolve("openai/gpt-5").model.id).toBe("gpt-5");
    expect(models.resolve("openai/gpt-5").model.api).toBe("openai-responses");
    expect(models.resolve("gpt-5").provider.id).toBe("openai");
    expect(() => models.resolve("claude-opus-5-5")).toThrow('The model provider "anthropic" is not configured');
    expect(() => models.resolve("anthropic/claude-opus-5-5")).toThrow('it has no provider "anthropic"');
    expect(() => models.resolve("grok-4")).toThrow("not configured");
    expect(() => registry().resolve("openai/gpt-5")).toThrow("This server has no model provider yet.");
    await models.refresh();
    expect(models.list().map((m) => m.id)).toContain("local/m1");
  });
});
