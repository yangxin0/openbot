// Bots' eyes (PLAN 183 and 184, the canvas's "Bots' eyes"): where a soft picture's eyes rest. Looking up, every
// bot takes the first look; each its own, the look comes from the bot's id. No look is down, and every look
// keeps clear of every shape's outline at rest, in a glance and in every mood and face the web app's styles know.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FLOOR, GLANCES, MOODS, room, shapesSource } from "../scripts/picture-shapes.ts";
import { BOT_EYES, eyeSize, eyesFor, LOOKS, lookOf } from "../src/client/picture-look.ts";
import { SOFT_PATHS } from "../src/client/picture-shapes.ts";
import { stillPictureSvg } from "../src/client/picture-svg.ts";
import { SOFT_SHAPES } from "../src/shared/pictures.ts";

const ids = Array.from({ length: 400 }, (_, i) => `bot-${i}-${(i * 2654435761) % 9973}`);

describe("each its own look", () => {
  test("it comes from its id and stays: the same id, the same look; many ids, every look", () => {
    for (const id of ids.slice(0, 20)) expect(lookOf(id, "own")).toBe(lookOf(id, "own"));
    const seen = new Set(ids.map((id) => lookOf(id, "own").name));
    expect([...seen].sort()).toEqual(LOOKS.map((l) => l.name).sort());
  });

  test("no look is down, and none is the same as another", () => {
    for (const l of LOOKS) expect(l.dy).toBeLessThanOrEqual(0);
    expect(new Set(LOOKS.map((l) => `${l.dx},${l.dy},${l.lean}`)).size).toBe(LOOKS.length);
  });

  test("a bot that has no id yet looks ahead, as every bot once did", () => {
    for (const id of [undefined, ""]) expect(lookOf(id, "own")).toMatchObject({ name: "ahead", dx: 0, dy: 0, lean: -10 });
  });

  test("a still picture draws the look: two bots that look differently are drawn differently", () => {
    const right = ids.find((id) => lookOf(id, "own").name === "to the right") ?? "";
    const left = ids.find((id) => lookOf(id, "own").name === "to the left") ?? "";
    const draw = (id: string) => stillPictureSvg({ id, name: "x", color: "#8b5cf6", shape: "circle" }, 52, false, "own");
    expect(draw(right)).not.toBe(draw(left));
    // In a circle, with all its room: 6 to the right of the face's place (53, 47), 1 up, leaning 16 degrees.
    expect(draw(right)).toContain('<g transform="translate(59 46)">');
    expect(draw(right)).toContain('width="9" height="19"');
    expect(draw(right)).toContain("rotate(-16 ");
    expect(draw(left)).toContain('<g transform="translate(47 46)">');
  });
});

describe("looking up", () => {
  test("every bot takes the first look, whatever its id, and one that has none too", () => {
    expect(LOOKS[0]).toMatchObject({ name: "up to the right", dx: 5, dy: -5, lean: -14 });
    for (const id of [...ids.slice(0, 50), undefined, ""]) expect(lookOf(id, "up")).toBe(LOOKS[0]);
    const drawn = new Set(
      ids.slice(0, 50).map((id) => stillPictureSvg({ id, name: "x", color: "#8b5cf6", shape: "circle" }, 52, false, "up")),
    );
    expect(drawn.size).toBe(1);
    // In a circle: 5 to the right of the face's place (53, 47), 5 up, the larger eyes, leaning 14 degrees.
    expect([...drawn][0]).toContain('<g transform="translate(58 42)">');
    expect([...drawn][0]).toContain('width="9" height="19"');
    expect([...drawn][0]).toContain("rotate(-14 ");
  });

  test("it is what a device shows until someone chooses: the first choice, and what is drawn when none is given", () => {
    expect(BOT_EYES.map((e) => e.value)).toEqual(["up", "own"]);
    const id = ids.find((x) => lookOf(x, "own").name === "to the left") ?? "";
    expect(lookOf(id)).toBe(LOOKS[0]);
    expect(eyesFor(SOFT_PATHS.circle, id, 52)).toEqual(eyesFor(SOFT_PATHS.circle, id, 52, "up"));
    const bot = { id, name: "x", color: "#8b5cf6", shape: "circle" };
    expect(stillPictureSvg(bot, 52)).toBe(stillPictureSvg(bot, 52, false, "up"));
    expect(stillPictureSvg(bot, 52)).not.toBe(stillPictureSvg(bot, 52, false, "own"));
  });

  test("a narrow shape looks up less far: the drop moves 65% of the way", () => {
    expect(eyesFor(SOFT_PATHS.drop, "any", 52, "up")).toMatchObject({ dx: 5 * 0.65, dy: -5 * 0.65, lean: -14 });
  });
});

describe("small pictures", () => {
  test("at 20 points and below the eyes stay large, in the middle of the face, whatever the id and the choice", () => {
    for (const eyes of ["up", "own"] as const) {
      for (const size of [16, 18, 20]) {
        for (const id of ids.slice(0, 30)) {
          expect(eyesFor(SOFT_PATHS.circle, id, size, eyes)).toEqual({ w: 9.5, h: 19, gap: 3.5, dx: 0, dy: 0, lean: -10 });
        }
      }
    }
    const two = ids.filter((id) => lookOf(id, "own").name !== "ahead").slice(0, 2);
    const small = two.map((id) => stillPictureSvg({ id, name: "x", color: "#8b5cf6", shape: "circle" }, 20, false, "own"));
    expect(small[0]).toBe(small[1]);
    expect(small[0]).toBe(stillPictureSvg({ id: two[0], name: "x", color: "#8b5cf6", shape: "circle" }, 20, false, "up"));
  });
});

describe("the room a shape gives its eyes", () => {
  test("every shape has its room written down, and the file is what the script writes", () => {
    expect(Object.keys(SOFT_PATHS).sort()).toEqual([...SOFT_SHAPES].sort());
    expect(readFileSync(new URL("../src/client/picture-shapes.ts", import.meta.url), "utf8")).toBe(shapesSource());
  });

  test("in every shape and every look the eyes keep clear of the outline: at rest, in a glance, in a mood or a face", () => {
    let checked = 0;
    for (const [name, shape] of Object.entries(SOFT_PATHS)) {
      for (const look of LOOKS) {
        const eyes = { ...eyeSize(shape.grow), lean: look.lean };
        const rest = { dx: look.dx * shape.move, dy: look.dy * shape.move };
        const where = `${name}, looking ${look.name}`;
        expect({ where, rest: room(shape, eyes, rest) >= FLOOR.rest }).toEqual({ where, rest: true });
        for (const g of GLANCES) {
          const glance = room(shape, eyes, { dx: rest.dx + g.dx, dy: rest.dy + g.dy }) >= FLOOR.glance;
          expect({ where, glance }).toEqual({ where, glance: true });
        }
        for (const m of MOODS)
          expect({ where, mood: m.name, clear: room(shape, eyes, m) >= FLOOR.mood }).toEqual({ where, mood: m.name, clear: true });
        checked += 1 + GLANCES.length + MOODS.length;
      }
    }
    expect(checked).toBe(SOFT_SHAPES.length * LOOKS.length * (1 + GLANCES.length + MOODS.length));
  });

  test("an eye pushed out of a shape is seen: the measure is below zero there", () => {
    const eyes = { ...eyeSize(1), lean: -10 };
    expect(room(SOFT_PATHS.star, eyes, { dx: 0, dy: 0 })).toBeGreaterThan(0);
    expect(room(SOFT_PATHS.star, eyes, { dx: 30, dy: -30 })).toBeLessThan(0);
  });

  test("a narrow shape moves its eyes less than a roomy one, and no shape more than a whole look", () => {
    expect(SOFT_PATHS.star.move).toBeLessThan(SOFT_PATHS.circle.move);
    for (const s of Object.values(SOFT_PATHS)) {
      for (const v of [s.grow, s.move]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("the web app's styles", () => {
  const css = readFileSync(new URL("../src/web/styles.css", import.meta.url), "utf8");
  /** The numbers of every `translate(x, y)` in the rules or keyframes that match. */
  const moves = (blocks: RegExp): string[] =>
    [...css.matchAll(blocks)].flatMap((b) =>
      [...b[0].matchAll(/translate\((-?[\d.]+)(?:px)?, (-?[\d.]+)(?:px)?\)/g)].map((m) => `${Number(m[1])},${Number(m[2])}`),
    );

  test("an idle bot glances only where the room was measured", () => {
    const glances = moves(/@keyframes pic-gaze \{[\s\S]*?\n\}/g).filter((m) => m !== "0,0");
    expect(glances.length).toBeGreaterThan(0);
    expect([...new Set(glances)].sort()).toEqual(GLANCES.map((g) => `${g.dx},${g.dy}`).sort());
  });

  test("a mood or a face moves the eyes only where the room was measured", () => {
    const moods = [...moves(/@keyframes pic-scan \{[\s\S]*?\n\}/g), ...moves(/\.pic[^{}]*\.pic-gaze \{[^}]*\}/g)];
    expect(moods.length).toBeGreaterThan(3);
    const measured = new Set(MOODS.map((m) => `${m.dx},${m.dy}`));
    for (const m of moods) expect({ move: m, measured: measured.has(m) }).toEqual({ move: m, measured: true });
  });

  test("moods and faces start from the face's own place: the look is let go for them", () => {
    expect(css).toContain(".pic:is(.mood-working, .mood-waiting, .mood-failed, .mood-offline, .has-face) .pic-look {\n  transform: none;");
    expect(css).toContain("transform: translate(var(--look-x, 0), var(--look-y, 0));");
  });
});
