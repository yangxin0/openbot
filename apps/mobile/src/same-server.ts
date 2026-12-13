// What the live view's web view may open (app/watch.tsx): this server's pages and nothing else, in any frame. An
// address is compared as text against the server's origin (React Native's URL is not a full parser): with no
// server known, nothing.

export function sameServer(origin: string, to: string): boolean {
  if (!/^https?:\/\/[^/?#\s]+$/.test(origin)) return false;
  return to === origin || to.startsWith(`${origin}/`) || to.startsWith(`${origin}?`) || to.startsWith(`${origin}#`);
}
