// What a notification's Allow does (the canvas's "States, permissions, notifications"): the card's own Allow.
// On a desktop approval that is Allow for this task, and the notification says so. The web app's service
// worker (src/server/assets/sw.js) runs here with stand-ins for what a browser gives it.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SW = readFileSync(join(import.meta.dir, "../src/server/assets/sw.js"), "utf8");

/** The service worker, started with a browser's parts played here: what it shows and what it sends. */
function worker() {
  const on = new Map<string, (event: any) => void>();
  const shown: { title: string; options: any }[] = [];
  const sent: { url: string; body: any }[] = [];
  const self = {
    addEventListener: (type: string, f: (event: any) => void) => on.set(type, f),
    registration: { showNotification: async (title: string, options: any) => void shown.push({ title, options }) },
    clients: { matchAll: async () => [], openWindow: async () => null, claim: async () => {} },
    skipWaiting: () => {},
  };
  const fetch = async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return { ok: true };
  };
  new Function("self", "fetch", "caches", SW)(self, fetch, {});
  const run = async (type: string, event: any) => {
    const waits: Promise<unknown>[] = [];
    on.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  return {
    shown,
    sent,
    push: (msg: object) => run("push", { data: { json: () => msg } }),
    press: (action: string, data: object) => run("notificationclick", { action, notification: { data, close: () => {} } }),
  };
}

describe("a notification's Allow is the card's own", () => {
  test("on a desktop approval it says Allow for this task, and allows the task", async () => {
    const w = worker();
    const msg = {
      title: "Writer needs your approval",
      body: "Allow: Use the desktop?",
      url: "#/bots/b",
      tag: "approval-a1",
      approvalId: "a1",
      allowsTask: true,
    };
    await w.push(msg);
    expect(w.shown[0]?.options.actions).toEqual([
      { action: "allow", title: "Allow for this task" },
      { action: "deny", title: "Deny" },
    ]);
    await w.press("allow", msg);
    expect(w.sent).toEqual([{ url: "/api/approvals/a1", body: { decision: "run" } }]);
  });

  test("on any other approval it allows this once, and Deny denies", async () => {
    const w = worker();
    const msg = { title: "Pal needs your approval", body: "Allow: shell: ls?", url: "#/bots/b", tag: "approval-a2", approvalId: "a2" };
    await w.push(msg);
    expect(w.shown[0]?.options.actions).toEqual([
      { action: "allow", title: "Allow once" },
      { action: "deny", title: "Deny" },
    ]);
    await w.press("allow", msg);
    await w.press("deny", { ...msg, allowsTask: true });
    expect(w.sent.map((s) => s.body.decision)).toEqual(["allow", "deny"]);
  });
});
