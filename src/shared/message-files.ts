// Text files of a message. A stored message holds each file whole, as a text part of pi's marked as a
// file, because the model reads it. What goes to the apps says only that it is there: its name,
// where it is and how big, so a file costs a chat nothing until somebody opens it (the
// canvas's "A file in a message" board; pictures go the same way, message-pictures.ts).
// Measured on 5 Dec 2026 with files still pasted into the words: a 90 KB file added 92 KB to
// every page of its chat, and a 4 KB file made its bubble 1,250 px tall.

import { partsOf } from "./message-pictures.ts";

/** A text file somebody adds to a message. */
export interface SentFile {
  name: string;
  text: string;
}

/** The biggest text file a message takes, in bytes (the composer says "200 KB at most"). */
export const MAX_FILE_BYTES = 200_000;
/** Files in one message: a bound for what the server reads, far above what a request can carry in full. */
export const MAX_FILES = 50;

/** Where a file is, in place of the file: the `source` of a document block sent to an app. */
export interface FileLink {
  type: "url";
  /** On this server; only its owner gets it. */
  url: string;
  media_type: string;
  bytes: number;
}

/** A file of a message as an app is told of it. */
export interface LinkedFile extends FileLink {
  name: string;
}

/** A text file a message can take: by its type, or its name when it has none. */
const TEXT_FILE =
  /\.(txt|md|csv|tsv|json|jsonl|log|ya?ml|toml|xml|html?|css|js|mjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cpp|sh|sql|ini|env\.example)$/i;
export const isTextFile = (name: string, type: string) => type.startsWith("text/") || type === "application/json" || TEXT_FILE.test(name);

/** The most pictures one message takes. */
export const MAX_PICTURES = 4;

/** How many bytes a text is as a file (UTF-8). */
export const textBytes = (text: string) => new TextEncoder().encode(text).length;

/** Which part of a stored message is a file, kept in the message's meta: pi keeps only a part's text. */
export interface FileMark {
  part: number;
  name: string;
  bytes: number;
}

/**
 * A file as a message stores it: a text part the model reads whole, its name and then its text in a
 * fence longer than any run of backticks inside it, so the file cannot end its own fence.
 */
export const filePart = (file: SentFile): { type: "text"; text: string } => {
  const longest = Math.max(0, ...(file.text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return { type: "text", text: `File "${file.name}":\n${fence}\n${file.text}\n${fence}` };
};

/** The marks of files sent as parts from `first` on. */
export const fileMarks = (files: SentFile[], first: number): FileMark[] =>
  files.map((f, i) => ({ part: first + i, name: f.name, bytes: textBytes(f.text) }));

/** The file's own text, without the name and the fence the model reads around it. */
export const fileText = (part: any): string => {
  const text = String(part?.text ?? "");
  const m = text.match(/^File "[^\n]*":\n(`{3,})\n([\s\S]*)\n\1$/);
  return m ? (m[2] as string) : text;
};

/**
 * A user message's parts as its input was given. pi keeps one text and the pictures; the message's meta
 * says how long each text was (`texts`), in order, joined by a line break: the text goes back into them.
 * A note pi added for the model in place of a picture it could not read is not the sender's: left out.
 */
export function inputParts(parts: unknown[], meta: { texts?: unknown } | null | undefined): unknown[] {
  const lengths = Array.isArray(meta?.texts) ? (meta.texts as number[]) : null;
  const first = parts[0] as { type?: string; text?: string } | undefined;
  if (!lengths || first?.type !== "text" || typeof first.text !== "string") return parts;
  const total = lengths.reduce((sum, n) => sum + n, 0) + Math.max(0, lengths.length - 1);
  if (total !== first.text.length) return parts;
  const texts: { type: "text"; text: string }[] = [];
  let at = 0;
  for (const n of lengths) {
    texts.push({ type: "text", text: first.text.slice(at, at + n) });
    at += n + 1;
  }
  return [...texts, ...parts.slice(1).filter((p: any) => p?.type !== "text")];
}

/** A message's parts with its files marked (`file`), as its meta says, for the apps. */
export function markFiles(parts: unknown[], meta: { files?: unknown } | null | undefined): unknown[] {
  const marks = Array.isArray(meta?.files) ? (meta.files as FileMark[]) : [];
  if (marks.length === 0) return parts;
  return parts.map((b: any, i) => {
    const mark = marks.find((m) => m.part === i);
    return mark && b?.type === "text" ? { ...b, file: { name: mark.name, bytes: mark.bytes } } : b;
  });
}

/** Whether a part, marked by `markFiles`, is a text file somebody added. */
export const isStoredFile = (b: any) => b?.type === "text" && typeof b.file?.name === "string";

/** The stored files of a message (or of its parts), in order, as its meta marks them. */
export function fileBlocks(stored: unknown, meta?: { files?: unknown; texts?: unknown } | null): any[] {
  return markFiles(inputParts(partsOf(stored), meta), meta).filter(isStoredFile);
}

/** Where an app gets a file of a message (`n` counted through the message, as `fileBlocks` does). */
export const messageFileUrl = (botId: string, messageId: number, n: number) => `/api/bots/${botId}/messages/${messageId}/files/${n}`;

/**
 * A message's content as the apps get it: each stored file replaced by where it is
 * (`urlOf(n)`, counted as `fileBlocks` does). The stored content is not changed.
 */
export function linkFiles(content: unknown, urlOf: (n: number) => string): unknown {
  if (!Array.isArray(content)) return content;
  let n = 0;
  return content.map((b: any) => {
    if (!isStoredFile(b)) return b;
    // In the app a file is a card: its name, its size and where it is; its text stays on the server.
    const source: FileLink = { type: "url", url: urlOf(n++), media_type: "text/plain", bytes: Number(b.file.bytes) };
    return { type: "document", source, title: b.file.name };
  });
}

/** The files an app was told of, in the same order. */
export function linkedFiles(content: unknown): LinkedFile[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((b: any) => b?.type === "document" && b.source?.type === "url")
    .map((b: any) => ({ ...(b.source as FileLink), name: String(b.title ?? "file") }));
}

/** "4 KB", "1.2 MB": a file's size as its card says it. Never "0 KB". */
export function sizeLabel(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

/** How many characters of a name's end always stay when it is shortened in the middle. */
const NAME_END = 8;

/** A file's name in two parts: the start gives way when there is no room, the end (with the kind of file) stays. */
export function nameParts(name: string): [start: string, end: string] {
  return name.length > NAME_END * 2 ? [name.slice(0, -NAME_END), name.slice(-NAME_END)] : [name, ""];
}
