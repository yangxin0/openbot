// What an owner's hand does while in control, waiting for a screen that is slower than the
// hand (src/computer/input-queue.ts): the rules a bot's browser and a desktop share. Each is
// also tried through the real thing: test/computer-view.test.ts, test/screen-video.test.ts.

import { describe, expect, test } from "bun:test";
import { InputQueue, MAX_QUEUED_INPUTS } from "../src/computer/input-queue.ts";
import type { ViewInput } from "../src/shared/view-input.ts";

/** A screen that takes its time for each thing, and writes down what it was given. */
function slowScreen<X extends object = object>(ms = 20) {
  const done: (ViewInput & X)[] = [];
  const failed: unknown[] = [];
  let busy = 0;
  let together = 0;
  const queue = new InputQueue<X>(
    async (input) => {
      together = Math.max(together, ++busy);
      await Bun.sleep(ms);
      busy--;
      if (input.kind === "type" && input.text === "boom") throw new Error("the screen refused");
      done.push({ ...input });
    },
    (err) => failed.push(err),
  );
  return { queue, done, failed, atOnce: () => together };
}
const key = (k: string): ViewInput => ({ kind: "key", key: k });
const said = (l: ViewInput[]) => l.map((i) => (i.kind === "key" ? i.key : "x" in i ? `${i.kind} ${i.x},${i.y}` : i.kind));

describe("input that waits for a screen", () => {
  test("has its turn one after another, in the order it came", async () => {
    const s = slowScreen();
    for (const k of ["a", "b", "c", "d"]) void s.queue.add(key(k));
    await s.queue.add({ kind: "type", text: "last" });
    expect(said(s.done)).toEqual(["a", "b", "c", "d", "type"]);
    expect(s.atOnce()).toBe(1);
  });

  test("of a sweep of the hand only where it ended is kept; a move after a release is not a move before it", async () => {
    const s = slowScreen();
    void s.queue.add(key("first"));
    for (let x = 10; x <= 500; x += 10) void s.queue.add({ kind: "move", x, y: 7 });
    void s.queue.add({ kind: "down", x: 500, y: 7 });
    void s.queue.add({ kind: "move", x: 600, y: 7 });
    void s.queue.add({ kind: "move", x: 700, y: 9 });
    void s.queue.add({ kind: "up", x: 700, y: 9 });
    await s.queue.add({ kind: "move", x: 20, y: 20 });
    expect(said(s.done)).toEqual(["first", "move 500,7", "down 500,7", "move 700,9", "up 700,9", "move 20,20"]);
  });

  test("a move whose turn has begun is done as it was: the next one waits as a new one", async () => {
    const s = slowScreen();
    void s.queue.add({ kind: "move", x: 1, y: 1 });
    await Bun.sleep(5);
    await s.queue.add({ kind: "move", x: 2, y: 2 });
    expect(said(s.done)).toEqual(["move 1,1", "move 2,2"]);
  });

  test("scrolling that waits is added up, at the newest place", async () => {
    const s = slowScreen();
    void s.queue.add(key("first"));
    void s.queue.add({ kind: "scroll", x: 1, y: 1, dx: 0, dy: 30 });
    void s.queue.add({ kind: "scroll", x: 2, y: 2, dx: 5, dy: 40 });
    await s.queue.add({ kind: "scroll", x: 3, y: 4, dx: -1, dy: -10 });
    expect(s.done.at(-1)).toEqual({ kind: "scroll", x: 3, y: 4, dx: 4, dy: 60 });
    expect(s.done.length).toBe(2);
  });

  test("what is far ahead of the screen is dropped, a release never", async () => {
    const s = slowScreen(5);
    void s.queue.add({ kind: "down", x: 1, y: 1 });
    for (let i = 0; i < MAX_QUEUED_INPUTS * 3; i++) void s.queue.add(key(`k${i}`));
    await s.queue.add({ kind: "up", x: 1, y: 1 });
    expect(s.done[0]?.kind).toBe("down");
    expect(s.done.at(-1)?.kind).toBe("up");
    // The press and as many keys as may wait with it; the release came on top.
    expect(s.done.length).toBe(MAX_QUEUED_INPUTS + 1);
    // And once it has caught up, it takes input again.
    await s.queue.add(key("later"));
    expect(said(s.done).at(-1)).toBe("later");
  });

  test("what is no input keeps its place among it, and nothing is folded across it", async () => {
    const s = slowScreen();
    const order: string[] = [];
    void s.queue.add({ kind: "move", x: 1, y: 1 }).then(() => order.push("moved"));
    void s.queue.after(async () => {
      await Bun.sleep(30);
      order.push(`let go after ${said(s.done).join(" | ")}`);
    });
    await s.queue.add({ kind: "move", x: 2, y: 2 });
    expect(order).toEqual(["moved", "let go after move 1,1"]);
    expect(said(s.done)).toEqual(["move 1,1", "move 2,2"]);
  });

  test("one that the screen refuses is said, and the next has its turn", async () => {
    const s = slowScreen();
    void s.queue.add({ kind: "type", text: "boom" });
    await s.queue.add(key("next"));
    expect(s.failed.map(String)).toEqual(["Error: the screen refused"]);
    expect(said(s.done)).toEqual(["next"]);
    // What is no input and fails is said the same way.
    await s.queue.after(() => {
      throw new Error("could not let go");
    });
    await s.queue.add(key("after"));
    expect(s.failed.map(String)).toEqual(["Error: the screen refused", "Error: could not let go"]);
    expect(said(s.done)).toEqual(["next", "after"]);
  });

  test("what an input needs at its turn travels with it; of two that are folded, the newer one's stays", async () => {
    const s = slowScreen<{ of: string }>();
    void s.queue.add({ ...key("first"), of: "none" });
    void s.queue.add({ kind: "move", x: 1, y: 1, of: "a small picture" });
    await s.queue.add({ kind: "move", x: 2, y: 2, of: "a big picture" });
    expect(s.done).toEqual([
      { kind: "key", key: "first", of: "none" },
      { kind: "move", x: 2, y: 2, of: "a big picture" },
    ]);
  });
});
