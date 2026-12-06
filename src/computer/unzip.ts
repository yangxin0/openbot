// Unpacks a zip archive with nothing but what the agent carries: a computer may have no
// `unzip` (a Linux server often has none), and nothing else may have to be installed for
// OpenBot (own-browser.ts unpacks the browser it fetched with this).
//
// Only what such an archive holds: folders, files stored or deflated, links, and the modes
// that make a program runnable. An archive that names a place outside its folder, or uses a
// form this does not read (the 64-bit one, encryption), is refused whole.

import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, symlink } from "node:fs/promises";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";

const END = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
/** The end record is at most this far from the end (its own 22 bytes and a comment). */
const END_SEARCH = 22 + 65_535;

interface Entry {
  name: string;
  method: number;
  packed: number;
  /** Where its local header starts. */
  at: number;
  /** Unix mode from the archive, 0 when it has none. */
  mode: number;
}

/** Unpacks `zip` into `dir` (made if missing); returns how many files, links and folders it wrote. */
export async function unzip(zip: string, dir: string): Promise<number> {
  const file = await open(zip, "r");
  try {
    const { size } = await file.stat();
    const tail = Buffer.alloc(Math.min(size, END_SEARCH));
    await file.read(tail, 0, tail.length, size - tail.length);
    let end = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === END) {
        end = i;
        break;
      }
    }
    if (end < 0) throw new Error("not a zip archive");
    const count = tail.readUInt16LE(end + 10);
    const listSize = tail.readUInt32LE(end + 12);
    const listAt = tail.readUInt32LE(end + 16);
    if (count === 0xffff || listSize === 0xffffffff || listAt === 0xffffffff)
      throw new Error("a zip archive of the 64-bit form is not read");
    const list = Buffer.alloc(listSize);
    await file.read(list, 0, listSize, listAt);

    const entries: Entry[] = [];
    for (let at = 0, n = 0; n < count; n++) {
      if (at + 46 > list.length || list.readUInt32LE(at) !== ENTRY) throw new Error("the archive's list is broken");
      const flags = list.readUInt16LE(at + 8);
      if (flags & 1) throw new Error("an encrypted archive is not read");
      const nameSize = list.readUInt16LE(at + 28);
      const more = list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
      entries.push({
        name: list.subarray(at + 46, at + 46 + nameSize).toString("utf8"),
        method: list.readUInt16LE(at + 10),
        packed: list.readUInt32LE(at + 20),
        at: list.readUInt32LE(at + 42),
        // Written on a Unix system: the upper half of its outer attributes is the file's mode.
        mode: list[at + 5] === 3 ? list.readUInt32LE(at + 38) >>> 16 : 0,
      });
      at += 46 + nameSize + more;
    }

    await mkdir(dir, { recursive: true });
    const root = normalize(dir) + sep;
    const head = Buffer.alloc(30);
    for (const e of entries) {
      const to = normalize(join(dir, e.name));
      // Never outside the folder it is unpacked into.
      if (!(to + sep).startsWith(root) || e.name.includes("\0")) throw new Error(`the archive names a place outside its folder: ${e.name}`);
      if (e.name.endsWith("/")) {
        await mkdir(to, { recursive: true });
        continue;
      }
      if (e.method !== 0 && e.method !== 8) throw new Error(`the archive is packed in a way that is not read (${e.method})`);
      await file.read(head, 0, 30, e.at);
      if (head.readUInt32LE(0) !== LOCAL) throw new Error("the archive is broken");
      const start = e.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      await mkdir(dirname(to), { recursive: true });
      if ((e.mode & 0o170000) === 0o120000) {
        // A link: what it points at is its content. It may only point inside the folder.
        const bytes = Buffer.alloc(e.packed);
        await file.read(bytes, 0, e.packed, start);
        const target = bytes.toString("utf8");
        // (Resolved, not joined: a target that starts at the top of the disk is one, and is outside.)
        if (e.method !== 0 || !(resolve(dirname(to), target) + sep).startsWith(resolve(dir) + sep))
          throw new Error(`the archive links outside its folder: ${e.name}`);
        await symlink(target, to);
        continue;
      }
      const out = createWriteStream(to, { mode: e.mode & 0o111 ? 0o755 : 0o644 });
      if (e.packed === 0) await new Promise<void>((done, fail) => out.end(() => done()).on("error", fail));
      else {
        const packed = createReadStream(zip, { start, end: start + e.packed - 1 });
        if (e.method === 8) await pipeline(packed, createInflateRaw(), out);
        else await pipeline(packed, out);
      }
    }
    return entries.length;
  } finally {
    await file.close();
  }
}
