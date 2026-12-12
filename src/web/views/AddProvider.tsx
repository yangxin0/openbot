import { useState } from "react";
import { api, errorText } from "../../client/api.ts";
import { ProviderProxy, type ProxyDraft, ProxyWarning, proxyToSave } from "./ProviderProxy.tsx";

/** Services known by name: they need only a key. */
const KNOWN = [
  { name: "Anthropic", type: "anthropic", baseUrl: undefined },
  { name: "OpenAI", type: "openai-responses", baseUrl: "https://api.openai.com/v1" },
  { name: "DeepSeek", type: "openai-chat", baseUrl: "https://api.deepseek.com/v1" },
] as const;
const OTHER = "OpenAI-compatible";

/** Adding a model provider in the server console (the canvas's "Adding a provider" board). */
export function AddProvider({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [kind, setKind] = useState<string>(KNOWN[0].name);
  const [label, setLabel] = useState<string>(KNOWN[0].name);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setKey] = useState("");
  const [style, setStyle] = useState<"openai-chat" | "openai-responses">("openai-chat");
  const [proxy, setProxy] = useState<ProxyDraft | null>(null);
  const [error, setError] = useState("");
  const known = KNOWN.find((k) => k.name === kind);
  const pick = (name: string) => {
    setKind(name);
    setLabel(name === OTHER ? "" : name);
    // A key for one service is none for another.
    setKey("");
    setError("");
  };
  const key = (
    <label className="field">
      <span className="field-label">Key</span>
      <input
        type="password"
        value={apiKey}
        onChange={(e) => setKey(e.target.value)}
        placeholder="Paste a key"
        required={!!known}
        autoComplete="new-password"
      />
    </label>
  );
  return (
    <form
      className="card padded stack"
      aria-label="Add a provider"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api.post("/api/server/providers", {
            label: label.trim(),
            type: known?.type ?? style,
            baseUrl: known ? known.baseUrl : baseUrl.trim(),
            apiKey: apiKey.trim() || undefined,
            ...(proxy ? { proxy: proxyToSave(proxy) } : {}),
          });
          onDone();
        } catch (err) {
          setError(errorText(err));
        }
      }}
    >
      <h2 className="card-title">Add a provider</h2>
      <fieldset className="segmented provider-kinds">
        <legend className="sr-only">Kind</legend>
        {[...KNOWN.map((k) => k.name), OTHER].map((name) => (
          <button key={name} type="button" aria-pressed={name === kind} onClick={() => pick(name)}>
            {name}
          </button>
        ))}
      </fieldset>
      <div className="two">
        <label className="field">
          <span className="field-label">Name</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={known?.name ?? "OpenRouter"} required />
        </label>
        {known ? (
          key
        ) : (
          <label className="field">
            <span className="field-label">Address</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://openrouter.ai/api/v1"
              required
              spellCheck={false}
            />
          </label>
        )}
      </div>
      {known ? null : key}
      <span className="field-hint">Sealed with the vault key. You can replace it later, never read it back.</span>
      <ProviderProxy proxy={null} draft={proxy} onDraft={setProxy} />
      <ProxyWarning baseUrl={known ? null : baseUrl} proxied={!!proxy?.kind} />
      {error ? <p className="error-text">{error}</p> : null}
      <div className="provider-add-end">
        {known ? (
          <span />
        ) : (
          <fieldset className="segmented">
            <legend className="sr-only">API</legend>
            <button type="button" aria-pressed={style === "openai-chat"} onClick={() => setStyle("openai-chat")}>
              Chat Completions
            </button>
            <button type="button" aria-pressed={style === "openai-responses"} onClick={() => setStyle("openai-responses")}>
              Responses
            </button>
          </fieldset>
        )}
        <span className="row-buttons">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!label.trim() || (known ? !apiKey.trim() : !baseUrl.trim())}>
            Add
          </button>
        </span>
      </div>
    </form>
  );
}
