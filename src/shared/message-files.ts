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

/** How many bytes a text is as a file (UTF-8). */
export const textBytes = (text: string) => new TextEncoder().encode(text).length;

/** What a stored file part says it is: the file's name and its size in bytes. */
export interface FileMark {
  name: string;
  bytes: number;
}

/**
 * A file as a message stores it: a text part of pi's that the model reads whole (its name, then its
 * text), marked as a file, so the apps show its card and fetch the text only when it is opened.
 */
export const filePart = (file: SentFile): { type: "text"; text: string; file: FileMark } => ({
  type: "text",
  text: `File "${file.name}":\n\`\`\`\n${file.text}\n\`\`\``,
  file: { name: file.name, bytes: textBytes(file.text) },
});

/** The file's own text, without the name and the fence the model reads around it. */
export const fileText = (part: any): string => {
  const text = String(part?.text ?? "");
  const m = text.match(/^File "[^\n]*":\n```\n([\s\S]*)\n```$/);
  return m ? (m[1] as string) : text;
};

/** Whether a part of a stored message is a text file somebody added. */
export const isStoredFile = (b: any) => b?.type === "text" && typeof b.file?.name === "string";

/** The stored files of a message (or of its parts), in order. */
export function fileBlocks(stored: unknown): any[] {
  return partsOf(stored).filter(isStoredFile);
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
