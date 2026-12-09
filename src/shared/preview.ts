// One line of a message for the sidebar: its words without the context block,
// a "[Routine …]" header or markdown marks. The server and the web app use it.

const CONTEXT = "<openbot-context>";

export function previewText(content: unknown): string {
  const blocks = Array.isArray(content) ? (content as { type?: string; text?: unknown }[]) : [];
  const text = blocks
    .filter((b) => b?.type === "text" && typeof b.text === "string" && !b.text.startsWith(CONTEXT) && !(b as { file?: unknown }).file)
    .map((b) => b.text as string)
    .join(" ")
    .replace(/^\[The user sent this while you were working\]\n/, "")
    .replace(/^\[[^\]\n]*\]\n/, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/(^|\n)\s*(#{1,6}|>|[-*])\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}
