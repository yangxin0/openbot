// Files a bot's browser takes from sites and gives to them. What sites send lands in the
// bot's downloads folder; what it may send comes from its uploads folder only, and the two
// are never the same: a page must not be able to make the bot pass on a file it chose.

import { existsSync } from "node:fs";
import { mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, resolve, sep } from "node:path";

export const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
/** Downloads of one browser at the same time, and in all until it is started again. */
export const MAX_DOWNLOADS_AT_ONCE = 10;
export const MAX_DOWNLOADS = 100;
export const MAX_UPLOAD_FILES = 10;
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** A file name a site suggests, made safe: no folders, no control or reserved characters, bounded. */
export function safeName(suggested: string): string {
  let name = "";
  for (const ch of suggested.split(/[\\/]/).pop() ?? "") {
    const c = ch.codePointAt(0) ?? 0;
    name += c < 32 || c === 127 || '<>:"|?*'.includes(ch) ? "_" : ch;
  }
  name = name.replace(/^[.\s]+|[.\s]+$/g, "") || "download";
  if (RESERVED.test(name)) name = `_${name}`;
  // 200 bytes leave room for a number; the ending stays.
  const end = extname(name).slice(0, 20);
  let stem = name.slice(0, name.length - extname(name).length);
  while (Buffer.byteLength(stem + end) > 200) stem = [...stem].slice(0, -1).join("");
  return stem + end || "download";
}

/** A path in `folder` nobody uses yet: "report.pdf", then "report (2).pdf". */
export function freePath(folder: string, name: string): string {
  const end = extname(name);
  const stem = name.slice(0, name.length - end.length);
  for (let n = 1; ; n++) {
    const path = join(folder, n === 1 ? name : `${stem} (${n})${end}`);
    if (!existsSync(path)) return path;
  }
}

/** Where a download came from, without what may be a token in its address. */
export function reportedUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return `${url.protocol}…`;
    return `${url.origin}${url.pathname}`;
  } catch {
    return "";
  }
}

/** The files to upload: each must really be (links followed) in the uploads folder. */
export async function uploadPaths(workspace: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) throw new Error("file_upload needs paths.");
  if (paths.length > MAX_UPLOAD_FILES) throw new Error(`At most ${MAX_UPLOAD_FILES} files at a time.`);
  const folder = join(workspace, "uploads");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const root = await realpath(folder);
  return Promise.all(
    paths.map(async (path) => {
      const full = path.startsWith("~/") ? join(homedir(), path.slice(2)) : isAbsolute(path) ? path : resolve(workspace, path);
      const refuse = new Error(`${JSON.stringify(path)} is not a file in your uploads folder (${folder}). Copy it there first.`);
      const real = await realpath(full).catch(() => {
        throw refuse;
      });
      if (!real.startsWith(root + sep)) throw refuse;
      const info = await stat(real);
      if (!info.isFile()) throw refuse;
      if (info.size > MAX_UPLOAD_BYTES) throw new Error(`${JSON.stringify(path)} is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
      return real;
    }),
  );
}
