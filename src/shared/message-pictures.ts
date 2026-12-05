// Pictures of a message. A stored message holds its pictures (screenshots, pictures people
// sent) as base64, because the model reads them. What goes to the apps says only where each
// one is, so a page of messages and a live event stay small: measured on 4 Dec 2026, 95% and
// more of a chat's newest page was pictures (3 MB, six minutes on a slow link), and one
// screenshot held the live socket, with "Stopped." waiting behind it.

/** Where a picture is, in place of the picture: the `source` of an image block sent to an app. */
export interface PictureLink {
  type: "url";
  /** On this server; only its owner gets it. */
  url: string;
  media_type: string;
  bytes: number;
  /** In pixels, when the picture's first bytes say so: its place can have its shape at once. */
  width?: number;
  height?: number;
}

/** Where an app gets a picture of a message (`n` counted through the message, as `imageBlocks` does). */
export const messagePictureUrl = (botId: string, messageId: number, n: number) => `/api/bots/${botId}/messages/${messageId}/pictures/${n}`;

const isPicture = (b: any) => b?.type === "image" && b.source?.type === "base64" && typeof b.source.data === "string";

/** The stored pictures of a message's content, in order: its own, and those inside tool results. */
export function imageBlocks(content: unknown): any[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((b: any) =>
    isPicture(b) ? [b] : b?.type === "tool_result" && Array.isArray(b.content) ? b.content.filter(isPicture) : [],
  );
}

/** The pictures an app was told of (their links), in the same order. */
export function pictureLinks(content: unknown): PictureLink[] {
  if (!Array.isArray(content)) return [];
  const linked = (b: any) => b?.type === "image" && b.source?.type === "url";
  return content
    .flatMap((b: any) => (linked(b) ? [b] : b?.type === "tool_result" && Array.isArray(b.content) ? b.content.filter(linked) : []))
    .map((b: any) => b.source as PictureLink);
}

/** How many bytes base64 text stands for. */
export function base64Bytes(data: string): number {
  const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - pad);
}

function firstBytes(data: string, bytes: number): Uint8Array {
  const text = atob(data.slice(0, Math.ceil(bytes / 3) * 4));
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/** A picture's size in pixels, read from its first bytes (PNG, JPEG, GIF, WebP); null when they do not say. */
export function pictureSize(b: Uint8Array): { width: number; height: number } | null {
  const be16 = (i: number) => (b[i] << 8) | b[i + 1];
  const le16 = (i: number) => b[i] | (b[i + 1] << 8);
  const le24 = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const is = (at: number, text: string) => [...text].every((c, i) => b[at + i] === c.charCodeAt(0));
  const ok = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (b.length >= 24 && b[0] === 0x89 && is(1, "PNG")) return ok(be16(16) * 65_536 + be16(18), be16(20) * 65_536 + be16(22));
  if (b.length >= 10 && is(0, "GIF8")) return ok(le16(6), le16(8));
  if (b.length >= 30 && is(0, "RIFF") && is(8, "WEBP")) {
    if (is(12, "VP8X")) return ok(1 + le24(24), 1 + le24(27));
    if (is(12, "VP8 ")) return ok(le16(26) & 0x3fff, le16(28) & 0x3fff);
    if (is(12, "VP8L")) return ok(1 + (((b[22] & 0x3f) << 8) | b[21]), 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | (b[22] >> 6)));
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // Parts follow each other, each with its length, until the one that describes the frame.
    let i = 2;
    while (i + 9 <= b.length) {
      if (b[i] !== 0xff) return null;
      const kind = b[i + 1];
      if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return ok(be16(i + 7), be16(i + 5));
      i += kind === 0xff ? 1 : kind === 0x01 || (kind >= 0xd0 && kind <= 0xd8) ? 2 : 2 + be16(i + 2);
    }
  }
  return null;
}

/** Enough of a JPEG to pass what cameras and editors write before the frame header. */
const JPEG_HEAD = 65_536;

function sizeOf(data: string): { width: number; height: number } | null {
  try {
    const head = firstBytes(data, 64);
    return pictureSize(head) ?? (head[0] === 0xff && head[1] === 0xd8 ? pictureSize(firstBytes(data, JPEG_HEAD)) : null);
  } catch {
    return null;
  }
}

/**
 * A message's content as the apps get it: each stored picture replaced by where it is
 * (`urlOf(n)`, counted through the message as `imageBlocks` does). The stored content is not
 * changed.
 */
export function linkPictures(content: unknown, urlOf: (n: number) => string): unknown {
  if (!Array.isArray(content)) return content;
  let n = 0;
  const link = (b: any) => {
    if (!isPicture(b)) return b;
    const source: PictureLink = {
      type: "url",
      url: urlOf(n++),
      media_type: String(b.source.media_type ?? "image/png"),
      bytes: base64Bytes(b.source.data),
      ...sizeOf(b.source.data),
    };
    return { ...b, source };
  };
  return content.map((b: any) =>
    b?.type === "tool_result" && Array.isArray(b.content) ? { ...b, content: b.content.map(link) } : link(b),
  );
}
