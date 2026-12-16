// Writes src/client/picture-shapes.ts: the outlines of the soft bot pictures.
// Each shape is a radial function r(t). A second outline with a phase-shifted
// wobble has the same number of points, so SVG can morph between the two.
// It also measures how much room each shape has for a bot's own look (src/client/picture-look.ts): how far
// its eyes may grow and move and still keep clear of its outline, at rest and in every mood.
// Run: bun scripts/picture-shapes.ts

import { eyeSize, LOOKS } from "../src/client/picture-look.ts";

type Radius = (t: number, wobble: number) => number;

const N = 32;
const TAU = Math.PI * 2;
/** A superellipse's radius (p = 2 is a circle, larger is squarer). */
const squircle = (t: number, p: number) => 1 / (Math.abs(Math.cos(t)) ** p + Math.abs(Math.sin(t)) ** p) ** (1 / p);

const SHAPES: Record<string, { r: Radius; rot?: number }> = {
  circle: { r: (t, w) => 40 * (1 + 0.025 * Math.cos(2 * t + w) + 0.015 * Math.cos(3 * t - w)) },
  pebble: { r: (t, w) => 39 * (1 + 0.09 * Math.cos(2 * (t - 0.7) + w * 0.6) + 0.05 * Math.cos(3 * t + 1 + w)) },
  squircle: { r: (t, w) => 34 * squircle(t, 4.2) * (1 + 0.02 * Math.cos(2 * t + w)), rot: 0.2 },
  diamond: { r: (t, w) => 31 * squircle(t, 2.8) * (1 + 0.025 * Math.cos(3 * t + w)), rot: Math.PI / 4 + 0.12 },
  cloud: {
    r: (t, w) => 36 * (1 + 0.1 * Math.abs(Math.cos(2 * t + 0.3)) ** 0.7 - 0.06 + 0.05 * Math.cos(3 * t + 1.2) + 0.02 * Math.cos(5 * t + w)),
  },
  star: { r: (t, w) => 27 * (1 + 0.42 * ((1 + Math.cos(4 * t)) / 2) ** 2 + 0.02 * Math.cos(2 * t + w)), rot: 0.26 },
  drop: { r: (t, w) => 31 + 24 * ((1 + Math.cos(t + 2.2)) / 2) ** 6 + 1.2 * Math.cos(2 * t + w) },
  bean: {
    r: (t, w) => {
      const [a, b] = [44, 30];
      return ((a * b) / Math.hypot(b * Math.cos(t), a * Math.sin(t))) * (1 - 0.05 * Math.cos(2 * t - 1.6) + 0.02 * Math.cos(3 * t + w));
    },
    rot: -0.3,
  },
  triangle: { r: (t, w) => 33 * (1 + 0.2 * Math.cos(3 * t) + 0.02 * Math.cos(2 * t + w)), rot: -Math.PI / 2 + 0.15 },
  flower: { r: (t, w) => 34 * (1 + 0.12 * Math.cos(5 * t) + 0.02 * Math.cos(2 * t + w)), rot: -Math.PI / 2 },
  sun: { r: (t, w) => 34 * (1 + 0.11 * Math.cos(8 * t) + 0.02 * Math.cos(2 * t + w)), rot: 0.1 },
  blob: { r: (t, w) => 37 * (1 + 0.1 * Math.cos(2 * t + 1 + w * 0.5) + 0.07 * Math.cos(3 * t + 2) + 0.03 * Math.cos(5 * t + w)) },
};

type Point = [number, number];

function points(r: Radius, rot: number, wobble: number): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < N; i++) {
    const t = (i / N) * TAU;
    const rr = r(t, wobble);
    pts.push([rr * Math.cos(t + rot), rr * Math.sin(t + rot)]);
  }
  return pts;
}

/** A closed Catmull-Rom curve through the points, as cubic Béziers. */
function path(pts: Point[], dx: number, dy: number, s: number): string {
  const p = pts.map(([x, y]) => [x * s + dx, y * s + dy]);
  const f = (n: number) => (Math.round(n * 10) / 10).toString();
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 0; i < N; i++) {
    const [p0, p1, p2, p3] = [p[(i - 1 + N) % N], p[i], p[(i + 1) % N], p[(i + 2) % N]];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])}`;
  }
  return `${d}Z`;
}

/**
 * What the web app's styles add to where the eyes are (src/web/styles.css). A glance while idle moves them
 * from where they rest. A mood or a face starts from the face's own place: a move, the pair made larger,
 * each eye made wider or taller.
 */
export const GLANCES: readonly { dx: number; dy: number }[] = [
  { dx: -4, dy: 1 },
  { dx: 3, dy: -3 },
  { dx: 4, dy: 2 },
];
export const MOODS: readonly { name: string; dx: number; dy: number; pair?: number; wider?: number; taller?: number }[] = [
  { name: "waiting", dx: 2, dy: -5, pair: 1.12 },
  { name: "working, to the left", dx: -4, dy: 2 },
  { name: "working, to the right", dx: 4, dy: 2 },
  // Its eyes also shrink then: measured at their full size.
  { name: "failed", dx: -2, dy: 5 },
  // One eye grows taller: measured as if both did.
  { name: "curious", dx: 4, dy: -4, taller: 1.2 },
  { name: "surprised", dx: 0, dy: 0, wider: 1.35, taller: 0.82 },
  { name: "attentive", dx: 0, dy: 0, wider: 1.15, taller: 1.15 },
];
/** The least room, in a box of 100, between an eye and the outline: at rest, in a glance, in a mood or a face. */
export const FLOOR = { rest: 6, glance: 4, mood: 4 };

/** An outline as a polygon: each of its curves in eight straight pieces. */
function polygon(d: string): Point[] {
  const n = d.replace(/[MCZ]/g, " ").trim().split(/\s+/).map(Number);
  const pts: Point[] = [[n[0], n[1]]];
  for (let i = 2; i + 5 < n.length; i += 6) {
    const p0 = pts[pts.length - 1];
    for (let k = 1; k <= 8; k++) {
      const t = k / 8;
      const u = 1 - t;
      const at = (j: number) => u ** 3 * p0[j] + 3 * u * u * t * n[i + j] + 3 * u * t * t * n[i + 2 + j] + t ** 3 * n[i + 4 + j];
      pts.push([at(0), at(1)]);
    }
  }
  return pts;
}

function inside(poly: Point[], [x, y]: Point): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [poly[i], poly[j]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function distance(poly: Point[], [x, y]: Point): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [[x1, y1], [x2, y2]] = [poly[j], poly[i]];
    const l2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    const t = l2 ? Math.max(0, Math.min(1, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - (x1 + t * (x2 - x1)), y - (y1 + t * (y2 - y1))));
  }
  return best;
}

/**
 * The room two eyes have in a shape: the least distance from their outlines to the shape's, at rest and at
 * its morph target (below zero: an eye is outside). The eyes are capsules of `w` by `h`, `gap` from the
 * middle, leaning `lean` degrees, moved by (dx, dy) from the face's place; `pair` makes the two larger about
 * their middle, `wider` and `taller` each eye about its own.
 */
export function room(
  shape: { a: string; b: string; fx: number; fy: number },
  eyes: { w: number; h: number; gap: number; lean: number },
  at: { dx: number; dy: number; pair?: number; wider?: number; taller?: number },
): number {
  const { dx, dy, pair = 1, wider = 1, taller = 1 } = at;
  const lean = (eyes.lean * Math.PI) / 180;
  const pts: Point[] = [];
  for (const cx of [-eyes.gap - eyes.w / 2, eyes.gap + eyes.w / 2]) {
    for (let k = 0; k < 24; k++) {
      const t = (k / 24) * TAU;
      const px = (eyes.w / 2) * Math.cos(t);
      const py = (eyes.w / 2) * Math.sin(t) + (Math.sin(t) >= 0 ? 1 : -1) * ((eyes.h - eyes.w) / 2);
      pts.push([
        shape.fx + dx + (cx + (px * Math.cos(lean) - py * Math.sin(lean)) * wider) * pair,
        shape.fy + dy + (px * Math.sin(lean) + py * Math.cos(lean)) * taller * pair,
      ]);
    }
  }
  let least = Number.POSITIVE_INFINITY;
  for (const poly of [polygon(shape.a), polygon(shape.b)]) {
    for (const p of pts) least = Math.min(least, inside(poly, p) ? distance(poly, p) : -distance(poly, p));
  }
  return least;
}

/**
 * How far a shape lets its eyes grow (limited by the moods, which start from the face's place) and then move
 * (limited by a look at rest and in a glance): each the most, in steps of a twentieth, that keeps every look
 * clear of the outline by the floors above.
 */
export function roomFor(shape: { a: string; b: string; fx: number; fy: number }): { grow: number; move: number } {
  const steps = Array.from({ length: 21 }, (_, i) => (20 - i) / 20);
  const grow =
    steps.find((g) => LOOKS.every((l) => MOODS.every((m) => room(shape, { ...eyeSize(g), lean: l.lean }, m) >= FLOOR.mood))) ?? 0;
  const eyes = eyeSize(grow);
  const move =
    steps.find((m) =>
      LOOKS.every((l) => {
        const rest = { dx: l.dx * m, dy: l.dy * m };
        const leaning = { ...eyes, lean: l.lean };
        return (
          room(shape, leaning, rest) >= FLOOR.rest &&
          GLANCES.every((g) => room(shape, leaning, { dx: rest.dx + g.dx, dy: rest.dy + g.dy }) >= FLOOR.glance)
        );
      }),
    ) ?? 0;
  return { grow, move };
}

/** The text of src/client/picture-shapes.ts. */
export function shapesSource(): string {
  let out = `// Generated by scripts/picture-shapes.ts; do not edit by hand.
// The soft pictures' outlines in a 100x100 box: a (at rest), b (the morph
// target, same points), where the face sits (fx, fy), and how far the eyes
// may grow and move for a bot's own look (grow, move: 0 to 1).

export const SOFT_PATHS: Record<string, { a: string; b: string; fx: number; fy: number; grow: number; move: number }> = {
`;
  for (const [name, { r, rot = 0 }] of Object.entries(SHAPES)) {
    const a = points(r, rot, 0);
    const b = points(r, rot, 1.4);
    const xs = a.map((p) => p[0]);
    const ys = a.map((p) => p[1]);
    const s = 82 / Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const dx = 50 - ((Math.max(...xs) + Math.min(...xs)) / 2) * s;
    const dy = 52 - ((Math.max(...ys) + Math.min(...ys)) / 2) * s;
    // The face sits a little up and to the right of the centroid.
    let [ax, ay, area] = [0, 0, 0];
    for (let i = 0; i < N; i++) {
      const [[x1, y1], [x2, y2]] = [a[i], a[(i + 1) % N]];
      const c = x1 * y2 - x2 * y1;
      area += c;
      ax += (x1 + x2) * c;
      ay += (y1 + y2) * c;
    }
    const fx = Math.round((ax / (3 * area)) * s + dx + 4);
    const fy = Math.round((ay / (3 * area)) * s + dy - 5);
    const drawn = { a: path(a, dx, dy, s), b: path(b, dx, dy, s), fx, fy };
    const { grow, move } = roomFor(drawn);
    out += `  ${name}: {\n    a: "${drawn.a}",\n    b: "${drawn.b}",\n    fx: ${fx},\n    fy: ${fy},\n    grow: ${grow},\n    move: ${move},\n  },\n`;
  }
  return `${out}};\n`;
}

if (import.meta.main) {
  await Bun.write(new URL("../src/client/picture-shapes.ts", import.meta.url), shapesSource());
  console.log("wrote src/client/picture-shapes.ts");
}
