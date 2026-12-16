// Where a soft picture's eyes rest: each bot has its own look, taken from its id so it never changes (PLAN 183,
// the canvas's "Each bot its own look"). A look moves the eyes from the face's own place and leans them; a
// shape lets them grow and move only as far as it has room for (picture-shapes.ts: grow and move, made by
// scripts/picture-shapes.ts).

import { seedOf } from "../shared/pictures.ts";

/**
 * The looks: how far the eyes rest from the face's place, in a picture's box of 100, and how they lean, in
 * degrees. Up or sideways, never down (a bot looking down reads as sad). The last is where every bot's eyes
 * once were.
 */
export const LOOKS = [
  { name: "up to the right", dx: 5, dy: -5, lean: -14 },
  { name: "up to the left", dx: -5, dy: -4, lean: 10 },
  { name: "to the right", dx: 6, dy: -1, lean: -16 },
  { name: "up", dx: 0, dy: -6, lean: -5 },
  { name: "to the left", dx: -6, dy: -1, lean: 12 },
  { name: "ahead", dx: 0, dy: 0, lean: -10 },
] as const;

const AHEAD = LOOKS.length - 1;

/** A picture's two eyes: their size, half the room between them, where they rest and how they lean. */
export interface Eyes {
  w: number;
  h: number;
  gap: number;
  dx: number;
  dy: number;
  lean: number;
}

/** Eyes as large as a shape lets them grow: 7.5 by 16 with no room, 9 by 19 with all of it. */
export function eyeSize(grow: number): { w: number; h: number; gap: number } {
  return { w: 7.5 + 1.5 * grow, h: 16 + 3 * grow, gap: 3.5 + 0.5 * grow };
}

/** The look of a bot: from its id; a bot that has none yet (it is being made) looks ahead. */
export function lookOf(id: string | undefined): (typeof LOOKS)[number] {
  return LOOKS[id ? (seedOf(id) >>> 8) % LOOKS.length : AHEAD];
}

/**
 * The eyes to draw. At 20 points and below a picture keeps large eyes in the middle of its face, so it still
 * reads as a face (a menu bar, a marker in a line of text).
 */
export function eyesFor(shape: { grow: number; move: number }, id: string | undefined, size: number): Eyes {
  if (size <= 20) return { w: 9.5, h: 19, gap: 3.5, dx: 0, dy: 0, lean: -10 };
  const look = lookOf(id);
  return { ...eyeSize(shape.grow), dx: look.dx * shape.move, dy: look.dy * shape.move, lean: look.lean };
}
