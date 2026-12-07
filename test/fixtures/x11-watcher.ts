// A window on a real X screen that writes down the mouse and keyboard it gets, the way any
// program on that screen would get them: what the tests of the Linux driver and of a
// desktop's video read back (test/desktop-x11.test.ts, test/screen-video.test.ts).

import { X11, type XEvent, xRequest } from "../../src/computer/x11.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NAMES: Record<number, string> = { 65505: "<shift>", 65507: "<ctrl>", 65293: "<return>", 65535: "<delete>" };
/** What a key means, as a program reads it: the character, or a name for a key that makes none. */
const meaning = (sym: number) => NAMES[sym] ?? String.fromCodePoint(sym > 0x01000000 ? sym - 0x01000000 : sym);

/**
 * A window on the screen that writes down the mouse and keyboard it gets. `keeps`: as a program
 * that keeps what the keys make and reads it anew a moment after it is told of a change (so
 * Chrome does it: a key pressed right after it was given a character makes what it made before).
 */
export async function watcher(opts: { keeps?: boolean } = {}) {
  const x = await X11.open();
  const id = x.newId();
  const body = Buffer.alloc(40);
  body.writeUInt32LE(id, 0);
  body.writeUInt32LE(x.screen.root, 4);
  body.writeInt16LE(100, 8);
  body.writeInt16LE(100, 10);
  body.writeUInt16LE(600, 12);
  body.writeUInt16LE(400, 14);
  body.writeUInt16LE(1, 18); // a window that is drawn and takes input
  body.writeUInt32LE(0x0002 | 0x0200 | 0x0800, 24); // its colour, no window manager needed, what it wants to hear of
  body.writeUInt32LE(0x3366cc, 28);
  body.writeUInt32LE(1, 32);
  body.writeUInt32LE(0x01 | 0x02 | 0x04 | 0x08 | 0x40 | 0x2000, 36); // keys and buttons down and up, the pointer
  x.send(xRequest(1, 0, body));
  const map = Buffer.alloc(4);
  map.writeUInt32LE(id, 0);
  x.send(xRequest(8, 0, map));
  await x.sync();
  const seen: (XEvent & { means?: string })[] = [];
  const reading: Promise<void>[] = [];
  let kept = opts.keeps ? await x.keyboard() : null;
  x.onEvent = (e) => {
    if (e.type === 34) {
      // What the keys make has changed: a program that keeps it reads it anew, a moment later.
      if (kept)
        reading.push(
          sleep(10)
            .then(() => x.keyboard())
            .then((now) => {
              kept = now;
            }),
        );
      return;
    }
    const entry: XEvent & { means?: string } = { ...e };
    seen.push(entry);
    if (kept && (e.type === 2 || e.type === 3)) {
      // By what it knows at this moment, right or not.
      const at = (e.detail - x.minKeycode) * kept.per;
      entry.means = meaning((e.state & 1 && kept.syms[at + 1] ? kept.syms[at + 1] : kept.syms[at]) as number);
    } else if (e.type === 2 || e.type === 3) {
      // Looked up now, as a program does when the key arrives: a key may make another character a moment later.
      reading.push(
        // (Not at once: a program has other things to do first. The driver has to leave it the time.)
        sleep(12)
          .then(() => x.keyboard())
          .then(({ per, syms }) => {
            const at = (e.detail - x.minKeycode) * per;
            entry.means = meaning((e.state & 1 && syms[at + 1] ? syms[at + 1] : syms[at]) as number);
          }),
      );
    }
  };
  return {
    x,
    seen,
    /** What came since the last look, once everything on its way has arrived. */
    async take() {
      await sleep(120);
      await Promise.all(reading.splice(0));
      return seen.splice(0);
    },
  };
}
