// Dictating into a message (src/client/dictation.ts), on a stand-in for the system's speech recognition: what you
// say comes in after what was there, live, interim words replaced by final ones; it says what was said when it ends.

import { expect, test } from "bun:test";
import { listenInto, notAllowed, type Recognition } from "../src/client/dictation.ts";

function standIn() {
  const r = {
    lang: "",
    continuous: false,
    interimResults: false,
    started: 0,
    start() {
      r.started++;
    },
    stop() {
      r.onend?.();
    },
    onresult: null,
    onerror: null,
    onend: null,
  } as Recognition & { started: number };
  return r;
}
const result = (...parts: [string, boolean][]) => ({ results: parts.map(([t, isFinal]) => ({ isFinal, 0: { transcript: t } })) });

test("what you say comes after what was there, live, and is said at the end", () => {
  const rec = standIn();
  const shown: string[] = [];
  const ended: string[] = [];
  listenInto(rec, {
    lang: "en-GB",
    continuous: true,
    before: " Make it ",
    show: (t) => shown.push(t),
    ended: (s) => ended.push(s),
    failed: () => {},
  });
  expect([rec.lang, rec.continuous, rec.interimResults, rec.started]).toEqual(["en-GB", true, true, 1]);
  rec.onresult?.(result(["shorter", false]));
  rec.onresult?.(result(["shorter and", true], [" simpler", false]));
  expect(shown).toEqual(["Make it shorter", "Make it shorter and simpler"]);
  rec.stop();
  expect(ended).toEqual(["shorter and simpler"]);
});

test("nothing there before: only what you say; errors are passed on", () => {
  const rec = standIn();
  const shown: string[] = [];
  const failed: string[] = [];
  listenInto(rec, {
    lang: "en-US",
    continuous: false,
    before: "",
    show: (t) => shown.push(t),
    ended: () => {},
    failed: (e) => failed.push(e),
  });
  rec.onresult?.(result(["Hello", true]));
  rec.onerror?.({ error: "not-allowed" });
  expect(shown).toEqual(["Hello"]);
  expect(failed).toEqual(["not-allowed"]);
  expect(notAllowed("not-allowed") && notAllowed("service-not-allowed") && !notAllowed("network")).toBe(true);
});

test("a phone's recognizer, one result an event: Android's parts are kept, an iPhone's running words are not doubled", () => {
  // Android: each part since the last final one.
  const android = standIn();
  const a: string[] = [];
  listenInto(android, { lang: "en", continuous: true, before: "", show: (t) => a.push(t), ended: () => {}, failed: () => {} });
  android.onresult?.(result(["make it", false]));
  android.onresult?.(result(["make it shorter", true]));
  android.onresult?.(result(["and", false]));
  android.onresult?.(result(["and simpler", true]));
  expect(a.at(-1)).toBe("make it shorter and simpler");
  // iPhone: the whole session's words so far, even after a final one.
  const iphone = standIn();
  const b: string[] = [];
  listenInto(iphone, { lang: "en", continuous: true, before: "Note:", show: (t) => b.push(t), ended: () => {}, failed: () => {} });
  iphone.onresult?.(result(["make it shorter", true]));
  iphone.onresult?.(result(["make it shorter and simpler", false]));
  expect(b.at(-1)).toBe("Note: make it shorter and simpler");
});
