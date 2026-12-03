import type { ClipboardEvent } from "react";
import type { ProviderProxyDTO } from "../../shared/api.ts";
import { PROXY_KINDS, PROXY_NAMES, type ProxyKind, proxyAddress, readProxy } from "../../shared/proxy.ts";

/** A provider's proxy as it is being written; no kind: none. */
export interface ProxyDraft {
  kind: ProxyKind | null;
  address: string;
  username: string;
  password: string;
}

export const draftOf = (p: ProviderProxyDTO | null): ProxyDraft => ({
  kind: p?.kind ?? null,
  address: p ? proxyAddress(p) : "",
  username: p?.username ?? "",
  password: "",
});

/** What to save: null for no proxy. Throws, in words, when the address is none. */
export function proxyToSave(d: ProxyDraft) {
  if (!d.kind) return null;
  const read = readProxy(d.address);
  if (!read) throw new Error(`Write the proxy's address with its port, such as ${EXAMPLES[d.kind]}.`);
  const username = read.username ?? d.username.trim();
  const password = read.password ?? d.password;
  // Left out: the password it has is kept.
  return { kind: read.kind ?? d.kind, host: read.host, port: read.port, username, ...(password ? { password } : {}) };
}

const EXAMPLES: Record<ProxyKind, string> = { http: "proxy.example:8080", https: "proxy.example:443", socks5: "proxy.example:1080" };

/** A provider's proxy: what it is, and after a click, the fields to change it. */
export function ProviderProxy({
  proxy,
  draft,
  onDraft,
}: {
  proxy: ProviderProxyDTO | null;
  /** Null: not being changed. */
  draft: ProxyDraft | null;
  onDraft: (d: ProxyDraft) => void;
}) {
  if (!draft)
    return (
      <div className="provider-proxy">
        <span className="provider-proxy-label">Proxy</span>
        <span className="provider-proxy-value">{proxy ? `${PROXY_NAMES[proxy.kind]}, ${proxyAddress(proxy)}` : "None"}</span>
        <button type="button" aria-label={proxy ? "Change the proxy" : "Add a proxy"} onClick={() => onDraft(draftOf(proxy))}>
          {proxy ? "Change" : "Add"}
        </button>
      </div>
    );
  const read = readProxy(draft.address);
  const kept =
    !!proxy?.hasPassword && read?.host === proxy.host && read.port === proxy.port && (read.username ?? draft.username) === proxy.username;
  // A whole "socks5://name:password@proxy.example:1080" fills every field.
  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    const all = readProxy(e.clipboardData.getData("text"));
    if (!all?.kind && !all?.username) return;
    e.preventDefault();
    onDraft({
      kind: all.kind ?? draft.kind,
      address: proxyAddress(all),
      username: all.username ?? "",
      password: all.password ?? "",
    });
  };
  return (
    <>
      <div className="provider-proxy">
        <span className="provider-proxy-label">Proxy</span>
        <fieldset className="segmented">
          <legend className="sr-only">Proxy</legend>
          <button type="button" aria-pressed={draft.kind === null} onClick={() => onDraft({ ...draft, kind: null })}>
            None
          </button>
          {PROXY_KINDS.map((kind) => (
            <button key={kind} type="button" aria-pressed={draft.kind === kind} onClick={() => onDraft({ ...draft, kind })}>
              {PROXY_NAMES[kind]}
            </button>
          ))}
        </fieldset>
      </div>
      {draft.kind ? (
        <div className="provider-fields proxy">
          <label className="field wide">
            <span className="field-label">Proxy address</span>
            <input
              value={draft.address}
              onChange={(e) => onDraft({ ...draft, address: e.target.value })}
              onPaste={paste}
              placeholder={EXAMPLES[draft.kind]}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span className="field-label">User name</span>
            <input
              value={draft.username}
              onChange={(e) => onDraft({ ...draft, username: e.target.value })}
              placeholder="If it needs one"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <input
              type="password"
              value={draft.password}
              onChange={(e) => onDraft({ ...draft, password: e.target.value })}
              placeholder={kept ? "Kept; type to replace" : "If it needs one"}
              autoComplete="new-password"
            />
          </label>
        </div>
      ) : null}
    </>
  );
}

/** An http address is open to whoever passes it on. */
export function ProxyWarning({ baseUrl, proxied }: { baseUrl: string | null; proxied: boolean }) {
  return proxied && baseUrl?.startsWith("http://") ? (
    <p className="provider-warning">This provider's address is http, not https, so the proxy can read your key and messages.</p>
  ) : null;
}
