// What a typed server address means (PLAN 160b), as the web-view shell read it: https unless it says
// http, no path, the host in small letters. Null: not a server address.

export function serverOrigin(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text.includes("://") ? text : `https://${text}`);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname || url.username || url.password) return null;
  return `${url.protocol}//${url.host.toLowerCase()}`;
}

/** A server's name on screen: its host, and its port when it has one. */
export const serverName = (origin: string) => origin.replace(/^https?:\/\//, "");
