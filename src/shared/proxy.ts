// Proxies for model providers: their kinds, and reading an address as people write or paste it.

export const PROXY_KINDS = ["http", "https", "socks5"] as const;
export type ProxyKind = (typeof PROXY_KINDS)[number];
export const PROXY_NAMES: Record<ProxyKind, string> = { http: "HTTP", https: "HTTPS", socks5: "SOCKS5" };

/** "proxy.example", an IPv4 or an IPv6 address (without brackets). */
export const PROXY_HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?|[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]+)$/;

/** "proxy.example:1080", with brackets around an IPv6 address. */
export const proxyAddress = (p: { host: string; port: number }) => `${p.host.includes(":") ? `[${p.host}]` : p.host}:${p.port}`;

export interface ProxyText {
  /** From "socks5://…": the kind, when the text says one. */
  kind?: ProxyKind;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

/**
 * A proxy as people write it: "proxy.example:1080" or a whole
 * "socks5://name:password@proxy.example:1080". Null: not an address with a port.
 */
export function readProxy(text: string): ProxyText | null {
  const m = /^(?:([a-z0-9]+):\/\/)?(?:([^@/]*)@)?(\[[^\]]+\]|[^:/@\s]+):(\d{1,5})\/?$/i.exec(text.trim());
  if (!m) return null;
  const scheme = m[1]?.toLowerCase();
  const kind = scheme === "socks5h" || scheme === "socks" ? "socks5" : PROXY_KINDS.find((k) => k === scheme);
  if (scheme && !kind) return null;
  const host = m[3].replace(/^\[|\]$/g, "");
  const port = Number(m[4]);
  if (!PROXY_HOST.test(host) || port < 1 || port > 65535) return null;
  const out: ProxyText = { host, port };
  if (kind) out.kind = kind;
  if (m[2]) {
    const colon = m[2].indexOf(":");
    const plain = (s: string) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    out.username = plain(colon < 0 ? m[2] : m[2].slice(0, colon));
    if (colon >= 0) out.password = plain(m[2].slice(colon + 1));
  }
  return out;
}
