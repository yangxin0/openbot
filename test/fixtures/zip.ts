// A zip archive made in a test, as the usual tools write one on a Unix system: for the agent's
// own unpacking (src/computer/unzip.ts) and for a stand-in of the browser OpenBot fetches.

import { deflateRawSync } from "node:zlib";

export interface Item {
  name: string;
  data?: string | Buffer;
  /** Unix mode; a link has 0o120000 and its target as data. */
  mode?: number;
  /** Stored as it is, not packed. */
  stored?: boolean;
  /** Flags of the entry (1: encrypted). */
  flags?: number;
  method?: number;
}

/** The archive's bytes; `edit` may change its end record (to make one of a form that is not read). */
export function zip(items: Item[], edit?: (end: Buffer) => void): Buffer {
  const locals: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const it of items) {
    const name = Buffer.from(it.name);
    const raw = Buffer.from(it.data ?? "");
    const link = ((it.mode ?? 0) & 0o170000) === 0o120000;
    const method = it.method ?? (it.stored || link || raw.length === 0 ? 0 : 8);
    const packed = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(it.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE((3 << 8) | 20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(it.flags ?? 0, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(((it.mode ?? (it.name.endsWith("/") ? 0o40755 : 0o100644)) << 16) >>> 0, 38);
    entry.writeUInt32LE(at, 42);
    locals.push(local, name, packed);
    list.push(entry, name);
    at += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  edit?.(end);
  return Buffer.concat([...locals, dir, end]);
}
