// Files a bot sends its user (send_files; the canvas's "A bot sends you a picture or a file"): what one is
// called, and what kind it is when it is not a picture (a picture is known by its bytes).

/** Text the apps show as text: kept as plain text, never as anything a browser would run or render. */
const TEXT = new Set(["txt", "md", "log", "json", "yaml", "yml", "tsv", "ini", "toml", "xml"]);

/** What a file that is not a picture is, by its name: plain text, a table, or bytes to save. */
export function fileTypeOf(name: string): string {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (ext === "csv") return "text/csv";
  if (TEXT.has(ext)) return "text/plain";
  if (ext === "pdf") return "application/pdf";
  return "application/octet-stream";
}

/** A file's name as its computer sends it (URI-encoded): its last part, one line, at most 200 characters; null for none. */
export function sentFileName(raw: string | null): string | null {
  if (!raw) return null;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const last = name.split(/[\\/]/).pop() ?? "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is taken out
  const clean = last.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return clean && clean !== "." && clean !== ".." ? clean.slice(0, 200) : null;
}

/** Where a file a bot sent is: its owner fetches it from there. */
export const botFileUrl = (botId: string, id: string) => `/api/bots/${botId}/files/${encodeURIComponent(id)}`;

/** Whether the apps show a file a bot sent as a picture (else as a file's card). */
export const isPictureType = (mediaType: string) => /^image\/(png|jpeg|gif|webp)$/.test(mediaType);
