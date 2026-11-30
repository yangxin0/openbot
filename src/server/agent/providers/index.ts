import type { ModelOption } from "../../../shared/api.ts";
import type { Config, ProviderConfig } from "../../config.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { MockProvider } from "./mock.ts";
import { OpenAIChatProvider } from "./openai-chat.ts";
import { OpenAIResponsesProvider } from "./openai-responses.ts";
import { type ModelProvider, ProviderError } from "./types.ts";

export function createProvider(p: ProviderConfig): ModelProvider {
  const label = p.label ?? p.id;
  switch (p.type) {
    case "anthropic":
      return new AnthropicProvider({ id: p.id, label, apiKey: p.apiKey, baseURL: p.baseUrl, models: p.models });
    case "openai-responses":
    case "openai-chat": {
      const opts = {
        id: p.id,
        label,
        baseUrl: p.baseUrl!,
        apiKey: p.apiKey,
        models: p.models,
        headers: p.headers,
        apiKeyHeader: p.apiKeyHeader,
        images: p.images,
      };
      return p.type === "openai-chat" ? new OpenAIChatProvider(opts) : new OpenAIResponsesProvider(opts);
    }
  }
}

/** All configured model providers. Model ids look like "<provider>/<model>". */
export class Models {
  private providers = new Map<string, ModelProvider>();
  private options: ModelOption[] = [];

  constructor(private config: Config) {
    for (const p of config.providers) this.add(createProvider(p));
    if (config.mockModel) this.add(new MockProvider());
  }

  /** Adds or replaces a provider (tests use this to inject fakes). */
  add(provider: ModelProvider) {
    this.providers.set(provider.id, provider);
  }

  get providerIds(): string[] {
    return [...this.providers.keys()];
  }

  async refresh(): Promise<void> {
    const lists = await Promise.all([...this.providers.values()].map((p) => p.listModels().catch(() => [])));
    const seen = new Set<string>();
    const all: ModelOption[] = [];
    for (const opt of [...lists.flat(), ...this.config.extraModels.map((id) => ({ id, label: id }))]) {
      if (!seen.has(opt.id)) {
        seen.add(opt.id);
        all.push(opt);
      }
    }
    this.options = all;
  }

  list(): ModelOption[] {
    return this.options;
  }

  resolve(modelId: string): { provider: ModelProvider; model: string } {
    const slash = modelId.indexOf("/");
    if (slash > 0 && this.providers.has(modelId.slice(0, slash))) {
      return { provider: this.providers.get(modelId.slice(0, slash))!, model: modelId.slice(slash + 1) };
    }
    // A bare model name: guess the provider from the usual prefixes.
    const guess = modelId.startsWith("claude")
      ? "anthropic"
      : modelId.startsWith("grok")
        ? "xai"
        : /^(gpt|o\d)/.test(modelId)
          ? "openai"
          : null;
    if (!guess)
      throw new ProviderError(`Unknown model "${modelId}". Use "<provider>/<model>" with one of: ${this.providerIds.join(", ")}.`);
    const provider = this.providers.get(guess);
    if (!provider) throw new ProviderError(`The model provider "${guess}" is not configured on this server (set its API key).`);
    return { provider, model: modelId };
  }
}
