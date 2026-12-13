// Something shared from another app into a bot, in both apps (the web app's Share page, the phone app's sheet from
// the system's share sheet, PLAN 160h2): what they say, and the message made of what was shared.

export const SHARE_TITLE = "Send to a bot";
export const SHARED_FROM = "Shared from another app.";
export const NO_BOTS_TO_SHARE = "You have no bots yet. Create one first.";

/** The message: its title, text and link, each once (a link is often in the text too), one a line. */
export function sharedMessage(parts: (string | null | undefined)[]): string {
  const kept: string[] = [];
  for (const p of parts) {
    const t = p?.trim();
    if (!t || kept.some((k) => k === t || k.includes(t))) continue;
    kept.push(t);
  }
  return kept.join("\n");
}
