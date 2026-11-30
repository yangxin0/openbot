import type { ModelOption } from "../../../shared/api.ts";
import type { Config } from "../../config.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { MockProvider } from "./mock.ts";
import { OpenAICompatibleProvider } from "./openai.ts";
import { type ModelProvider, ProviderError } from "./types.ts";

/** All configured model providers. Model ids look like "<provider>/<model>". */
export class Models {
  private providers = new Map<string, ModelProvider>();
  private options: ModelOption[] = [];

  constructor(private config: Config) {
    // Anthropic is always listed: the SDK can also find credentials in an
    // `ant auth login` profile, so a missing env var is not proof of no key.
    this.add(new AnthropicProvider({ apiKey: config.anthropicApiKey, baseURL: config.anthropicBaseUrl }));
    if (config.xaiApiKey) {
      this.add(new OpenAICompatibleProvider("xai", "xAI", config.xaiBaseUrl, config.xaiApiKey));
    }
    if (config.openaiApiKey || config.openaiBaseUrl) {
      this.add(
        new OpenAICompatibleProvider(
          "openai",
          config.openaiLabel,
          config.openaiBaseUrl ?? "https://api.openai.com/v1",
          config.openaiApiKey,
        ),
      );
    }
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
    let providerId: string;
    let model: string;
    const slash = modelId.indexOf("/");
    if (slash > 0 && this.providers.has(modelId.slice(0, slash))) {
      providerId = modelId.slice(0, slash);
      model = modelId.slice(slash + 1);
    } else if (modelId.startsWith("claude")) {
      providerId = "anthropic";
      model = modelId;
    } else if (modelId.startsWith("grok")) {
      providerId = "xai";
      model = modelId;
    } else {
      throw new ProviderError(`Unknown model "${modelId}". Use "<provider>/<model>" with one of: ${this.providerIds.join(", ")}.`);
    }
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new ProviderError(`The model provider "${providerId}" is not configured on this server (set its API key).`);
    }
    return { provider, model };
  }
}
