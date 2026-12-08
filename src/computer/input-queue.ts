// What an owner's hand does while in control, waiting for its turn on a screen that is
// slower than the hand. One set of rules, for a bot's browser and for a desktop alike:
//
// - One after another, in the order it came: a click, then typing, land in that order.
// - Pointer moves and scrolling that wait are folded together. A trackpad or a drag sends
//   dozens a second, which must not push clicks and keys out, and of a sweep of the hand
//   only where it ended matters. Only while nothing else came after them: a move after a
//   release is not a move before it.
// - What is far ahead of a slow screen is dropped. A release never is: a button must not
//   stay down.
//
// (Learned from OpenMausBot: fold moves, add up the wheel, drop movement first, never a
// release.)

import type { ViewInput } from "../shared/view-input.ts";

/** How much may wait for its turn. */
export const MAX_QUEUED_INPUTS = 30;

/**
 * `X`: what its owner needs to apply an input at its turn and not before (a desktop: the
 * size of the picture its place counts in). It travels with the input; of two that are
 * folded, the newer one's stays.
 */
export class InputQueue<X extends object = object> {
  private work: Promise<void> = Promise.resolve();
  private queued = 0;
  /** The newest input that still waits, when more of its kind can be folded into it. */
  private tail: (Extract<ViewInput, { kind: "scroll" | "move" }> & X) | null = null;

  constructor(
    private apply: (input: ViewInput & X) => Promise<void> | void,
    private failed: (err: unknown) => void,
  ) {}

  /** Done once everything that waits now had its turn. */
  add(input: ViewInput & X): Promise<void> {
    const tail = this.tail;
    if (tail && tail.kind === input.kind) {
      // Scrolling is added up; of pointer moves only the last place matters.
      const turned = tail.kind === "scroll" && input.kind === "scroll" ? { dx: tail.dx + input.dx, dy: tail.dy + input.dy } : {};
      Object.assign(tail, input, turned);
      return this.work;
    }
    if (this.queued >= MAX_QUEUED_INPUTS && input.kind !== "up") return Promise.resolve();
    const next = input.kind === "scroll" || input.kind === "move" ? { ...input } : input;
    this.tail = next.kind === "scroll" || next.kind === "move" ? next : null;
    this.queued++;
    this.work = this.work
      .then(() => {
        // Its turn: what comes from now on waits as a new one.
        if (this.tail === next) this.tail = null;
        return this.apply(next);
      })
      .catch(this.failed)
      .finally(() => {
        this.queued--;
      });
    return this.work;
  }

  /**
   * Something that is no input but must keep its place among it: done after everything that
   * waits now, and before whatever comes next (letting go of what is held when control ends,
   * a look at the screen when it is taken).
   */
  after(work: () => Promise<void> | void): Promise<void> {
    this.tail = null;
    this.work = this.work.then(work).catch(this.failed);
    return this.work;
  }
}
