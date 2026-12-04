// Bot pictures: soft shapes (one flat outline with two white eyes, its body
// slowly morphing) or the antenna character (a body, white capsule eyes and an
// antenna light), in seven moods; or a picture the owner uploaded.

import { type CSSProperties, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { TrayGlyph } from "../shared/brand.ts";
import { ANTENNA_SHAPES, luminance, PICTURE_COLORS, type PictureStyle, SOFT_SHAPES, seedOf, shapeFor } from "../shared/pictures.ts";
import { SOFT_PATHS } from "./picture-shapes.ts";

export type Mood = "idle" | "working" | "waiting" | "done" | "failed" | "asleep" | "offline";

/** What a picture needs to know about its bot. */
export interface PictureSource {
  id?: string;
  name: string;
  color: string;
  pictureStyle?: PictureStyle;
  shape?: string;
  pictureUrl?: string | null;
}

/** The antenna character's bodies in a 100x100 box, and how far its antenna moves down. */
const ANTENNA_BODIES: Record<string, { d: string; ant: number; round?: boolean }> = {
  round: { d: "M52 10C77 11 92 28 91 53C90 78 72 92 49 91C25 90 9 75 10 51C11 27 28 9 52 10Z", ant: 0 },
  wide: { d: "M26 24H74C87 24 96 35 96 52C96 69 86 80 72 80H28C14 80 4 69 4 52C4 35 13 24 26 24Z", ant: 14 },
  tile: { d: "M50 8C82 8 92 18 92 50C92 82 82 92 50 92C18 92 8 82 8 50C8 18 18 8 50 8Z", ant: -2 },
  gem: { d: "M50 10L86 30V70L50 90L14 70V30Z", ant: -6, round: true },
  dome: { d: "M12 58C12 30 29 14 50 14C71 14 88 30 88 58V76C88 85 82 90 73 90H27C18 90 12 85 12 76Z", ant: 4 },
};

// Whether the system asks for less motion; pictures follow when it changes.
const motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (cb) => {
      motionQuery?.addEventListener("change", cb);
      return () => motionQuery?.removeEventListener("change", cb);
    },
    () => motionQuery?.matches ?? false,
  );
}

// One observer for every picture: pictures off screen stop moving.
const watched = new Map<Element, (on: boolean) => void>();
let observer: IntersectionObserver | null = null;
function watch(el: Element, cb: (on: boolean) => void) {
  if (typeof IntersectionObserver === "undefined") return () => {};
  observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) watched.get(e.target)?.(e.isIntersecting);
  });
  watched.set(el, cb);
  observer.observe(el);
  return () => {
    watched.delete(el);
    observer?.unobserve(el);
  };
}

/** Whether an element is on screen (true until the first answer, so first paint moves). */
function useOnScreen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (!ref.current) return;
    return watch(ref.current, setOn);
  }, []);
  return [ref, on];
}

/** Faces a picture makes when you point at it (as in OpenBot-NC): never the same twice in a row. */
const HOVER_FACES = ["wink", "surprised", "happy", "curious", "attentive"] as const;
type HoverFace = (typeof HOVER_FACES)[number];
/** Pointing at the row, link or button around a picture counts as pointing at it. */
const HOVER_GROUP = "[data-picture-hover], a, button, label, [role='button'], [role='link'], [role='menuitem']";
/** Moods that show the bot's state keep their face. */
const REACTS: ReadonlySet<Mood> = new Set(["idle", "done", "asleep"]);

function nextFace(previous: HoverFace | null): HoverFace {
  const choices = HOVER_FACES.filter((f) => f !== previous);
  return choices[Math.floor(Math.random() * choices.length)];
}

/** The face to show while the pointer (or keyboard focus) is on the picture or its row; null otherwise. */
function useHoverFace<T extends Element>(ref: React.RefObject<T | null>, enabled: boolean): HoverFace | null {
  const [face, setFace] = useState<HoverFace | null>(null);
  const last = useRef<HoverFace | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) {
      setFace(null);
      return;
    }
    const target = el.closest<HTMLElement>(HOVER_GROUP) ?? (el as unknown as HTMLElement);
    const enter = () => {
      last.current = nextFace(last.current);
      setFace(last.current);
    };
    const leave = () => setFace(null);
    const focusIn = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.matches(":focus-visible")) enter();
    };
    const focusOut = (e: FocusEvent) => {
      if (!(e.relatedTarget instanceof Node) || !target.contains(e.relatedTarget)) leave();
    };
    target.addEventListener("pointerenter", enter);
    target.addEventListener("pointerleave", leave);
    target.addEventListener("focusin", focusIn);
    target.addEventListener("focusout", focusOut);
    return () => {
      target.removeEventListener("pointerenter", enter);
      target.removeEventListener("pointerleave", leave);
      target.removeEventListener("focusin", focusIn);
      target.removeEventListener("focusout", focusOut);
    };
  }, [ref, enabled]);
  return face;
}

/**
 * A bot's picture. Moods: idle (blinks, glances around), working (eyes scan,
 * an outline ripples out), waiting (eyes up, it leans), done (happy eyes, a hop),
 * failed (eyes droop, colour drains), asleep (eyes shut, slow breath), offline
 * (outline only). Still with reduced motion, `still`, or off screen. Pointed at
 * while idle, done or asleep, it wakes and makes a face.
 */
export function BotPicture({
  bot,
  size = 32,
  mood = "idle",
  still = false,
  decorative = false,
}: {
  bot: PictureSource;
  size?: number;
  mood?: Mood;
  still?: boolean;
  /** Hidden from screen readers (the name is written next to it). */
  decorative?: boolean;
}) {
  const [ref, onScreen] = useOnScreen<HTMLSpanElement>();
  const reduced = useReducedMotion();
  const face = useHoverFace(ref, !reduced && REACTS.has(mood));
  const seed = seedOf(bot.id ?? bot.name);
  // A picture you point at wakes up even where it would hold still.
  const moving = !reduced && (face !== null || (!still && onScreen));
  const style = { width: size, height: size, color: bot.color, "--d": `-${seed % 5000}ms` } as CSSProperties;
  const label = decorative ? { "aria-hidden": true as const } : { role: "img" as const, "aria-label": bot.name };
  const cls = `pic mood-${mood}${moving ? "" : " still"}${face ? ` has-face face-${face}` : ""}`;

  if (bot.pictureStyle === "image" && bot.pictureUrl) {
    return (
      <span ref={ref} className={`${cls} image`} style={style} {...label}>
        <img src={bot.pictureUrl} alt="" draggable={false} />
      </span>
    );
  }

  if (bot.pictureStyle === "antenna") {
    const body = ANTENNA_BODIES[shapeFor("antenna", bot.shape ?? "", bot.id ?? bot.name)] ?? ANTENNA_BODIES.round;
    const small = size <= 26;
    return (
      <span ref={ref} className={`${cls} antenna${small ? " small" : ""}`} style={style} {...label}>
        <svg viewBox={small ? "4 4 92 92" : "-8 -18 116 116"} width={size} height={size} aria-hidden="true">
          <g className="pic-all">
            {small ? null : (
              <g className="pic-ant" transform={`translate(0 ${body.ant})`}>
                <path className="pic-stem" d="M50 -2V12" />
                <circle className="pic-tip" cx="50" cy="-5" r="6.5" />
              </g>
            )}
            <g className="pic-body-g">
              <path className={body.round ? "pic-body round" : "pic-body"} d={body.d} />
            </g>
            <g className="pic-gaze">
              <g className="pic-eyes">
                <g className="pic-eye-wrap">
                  <rect className="pic-eye" x="30" y="39" width="13" height="23" rx="6.5" />
                </g>
                <g className="pic-eye-wrap">
                  <rect className="pic-eye" x="57" y="39" width="13" height="23" rx="6.5" />
                </g>
              </g>
            </g>
            <path className="pic-line pic-happy" d="M30 55Q36.5 43 43 55M57 55Q63.5 43 70 55" />
            <path className="pic-line pic-shut" d="M30 51Q36.5 58 43 51M57 51Q63.5 58 70 51" />
            {size >= 40 ? (
              <text className="pic-zz" x="78" y="2">
                z
              </text>
            ) : null}
          </g>
        </svg>
      </span>
    );
  }

  const shape = SOFT_PATHS[shapeFor("soft", bot.shape ?? "", bot.id ?? bot.name)] ?? SOFT_PATHS.circle;
  // Small pictures get bigger eyes so they still read as a face.
  const tiny = size <= 20;
  const [ew, eh] = tiny ? [9.5, 19] : [7.5, 16];
  const morph = moving && size >= 32 && mood !== "offline";
  const dur = mood === "working" ? 1.6 : mood === "asleep" || mood === "failed" ? 6 : 4.2;
  return (
    <span ref={ref} className={`${cls} soft`} style={style} {...label}>
      <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true">
        <g className="pic-all">
          {size >= 24 ? <path className="pic-ring" d={shape.a} /> : null}
          <path className="pic-body" d={shape.a}>
            {morph ? (
              <animate
                attributeName="d"
                dur={`${dur}s`}
                repeatCount="indefinite"
                values={`${shape.a};${shape.b};${shape.a}`}
                calcMode="spline"
                keyTimes="0;0.5;1"
                keySplines="0.45 0 0.55 1;0.45 0 0.55 1"
              />
            ) : null}
          </path>
          <g transform={`translate(${shape.fx} ${shape.fy})`}>
            <g className="pic-gaze">
              <g className="pic-eyes">
                <g className="pic-eye-wrap">
                  <rect
                    className="pic-eye"
                    x={-3.5 - ew}
                    y={-eh / 2}
                    width={ew}
                    height={eh}
                    rx={ew / 2}
                    transform={`rotate(-10 ${-3.5 - ew / 2} 0)`}
                  />
                </g>
                <g className="pic-eye-wrap">
                  <rect
                    className="pic-eye"
                    x="3.5"
                    y={-eh / 2}
                    width={ew}
                    height={eh}
                    rx={ew / 2}
                    transform={`rotate(-10 ${3.5 + ew / 2} 0)`}
                  />
                </g>
              </g>
            </g>
            <path className="pic-line pic-happy" d="M-11 2Q-7 -5 -3 2M3.5 2Q7.5 -5 11.5 2" />
            <path className="pic-line pic-shut" d="M-11 1Q-7 4.5 -3 1M3.5 1Q7.5 4.5 11.5 1" />
          </g>
        </g>
        {size >= 40 ? (
          <text className="pic-zz" x="82" y="18">
            z
          </text>
        ) : null}
      </svg>
    </span>
  );
}

/** Darker than this, a picture is hard to see on a dark menu bar (less than 2:1). */
const DARK = 0.1;

/**
 * A still picture as a standalone SVG document with its colours written in (no
 * stylesheet): the desktop app's tray menu and icon draw it. Uploaded pictures
 * are not covered (draw the image itself). On the `bar` (the icon itself) every
 * style has the glyph's margin and a dark one a thin light edge.
 */
export function stillPictureSvg(bot: PictureSource, size: number, bar = false): string {
  const open = (box: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="${size}" height="${size}">`;
  const edge = (d: string, width: number) =>
    bar && luminance(bot.color) < DARK
      ? `<path d="${d}" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="${width}" stroke-linejoin="round"/>`
      : "";
  if (bot.pictureStyle === "antenna") {
    const body = ANTENNA_BODIES[shapeFor("antenna", bot.shape ?? "", bot.id ?? bot.name)] ?? ANTENNA_BODIES.round;
    const round = body.round ? ` stroke="${bot.color}" stroke-width="12" stroke-linejoin="round"` : "";
    return `${open(bar ? "0 0 100 100" : "4 4 92 92")}${edge(body.d, body.round ? 17 : 5)}<path d="${body.d}" fill="${bot.color}"${round}/><rect x="30" y="39" width="13" height="23" rx="6.5" fill="#fff"/><rect x="57" y="39" width="13" height="23" rx="6.5" fill="#fff"/></svg>`;
  }
  const shape = SOFT_PATHS[shapeFor("soft", bot.shape ?? "", bot.id ?? bot.name)] ?? SOFT_PATHS.circle;
  const [ew, eh] = size <= 20 ? [9.5, 19] : [7.5, 16];
  const eye = (x: number, pivot: number) =>
    `<rect x="${x}" y="${-eh / 2}" width="${ew}" height="${eh}" rx="${ew / 2}" fill="#fff" transform="rotate(-10 ${pivot} 0)"/>`;
  return `${open("0 0 100 100")}${edge(shape.a, 5)}<path d="${shape.a}" fill="${bot.color}"/><g transform="translate(${shape.fx} ${shape.fy})">${eye(-3.5 - ew, -3.5 - ew / 2)}${eye(3.5, 3.5 + ew / 2)}</g></svg>`;
}

/**
 * A bot as the menu bar icon, in black on clear like the drop's glyph (shared/brand.ts):
 * its shape with the eyes cut out, its outline with filled eyes when `glyph` is "off", and
 * the eyes moved sideways for the working glance ("look-3" to "look3"). macOS tints it for
 * the bar; Windows and Linux make it white or black.
 */
export function botGlyphSvg(bot: PictureSource, glyph: TrayGlyph, size: number): string {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">`;
  const dx = glyph === "ready" || glyph === "off" ? 0 : Number(glyph.slice(4));
  let body: string;
  let round = false;
  let eyes: (fill: string) => string;
  if (bot.pictureStyle === "antenna") {
    const b = ANTENNA_BODIES[shapeFor("antenna", bot.shape ?? "", bot.id ?? bot.name)] ?? ANTENNA_BODIES.round;
    body = b.d;
    round = !!b.round;
    eyes = (fill) =>
      `<rect x="${30 + dx}" y="39" width="13" height="23" rx="6.5" fill="${fill}"/><rect x="${57 + dx}" y="39" width="13" height="23" rx="6.5" fill="${fill}"/>`;
  } else {
    const shape = SOFT_PATHS[shapeFor("soft", bot.shape ?? "", bot.id ?? bot.name)] ?? SOFT_PATHS.circle;
    body = shape.a;
    const [ew, eh] = [9.5, 19];
    const eye = (x: number, pivot: number, fill: string) =>
      `<rect x="${x}" y="${-eh / 2}" width="${ew}" height="${eh}" rx="${ew / 2}" fill="${fill}" transform="rotate(-10 ${pivot} 0)"/>`;
    eyes = (fill) =>
      `<g transform="translate(${shape.fx + dx} ${shape.fy})">${eye(-3.5 - ew, -3.5 - ew / 2, fill)}${eye(3.5, 3.5 + ew / 2, fill)}</g>`;
  }
  if (glyph === "off") {
    return `${open}<path d="${body}" fill="none" stroke="#000" stroke-width="7" stroke-linejoin="round"/>${eyes("#000")}</svg>`;
  }
  const edge = round ? ' stroke="#000" stroke-width="12" stroke-linejoin="round"' : "";
  return `${open}<defs><mask id="m"><rect width="100" height="100" fill="#fff"/>${eyes("#000")}</mask></defs><path d="${body}" fill="#000"${edge} mask="url(#m)"/></svg>`;
}

export interface PictureChoice {
  pictureStyle: PictureStyle;
  shape: string;
  color: string;
}

/**
 * Choosing a bot's picture: the style (soft shapes or the antenna character),
 * a shape and a colour; Upload for a picture of your own (once the bot exists);
 * Reset back to the one picked from the bot's id.
 */
export function PicturePicker({
  id,
  name,
  value,
  pictureUrl,
  onChange,
  onUpload,
  onRemoveUpload,
  onReset,
  preview = true,
}: {
  /** The bot's id; absent while it is being created. */
  id?: string;
  name: string;
  /** Show the big picture above the picker (off where the page shows it already). */
  preview?: boolean;
  value: PictureChoice;
  pictureUrl?: string | null;
  onChange: (p: Partial<PictureChoice>) => void;
  onUpload?: (file: File) => void;
  onRemoveUpload?: () => void;
  onReset: () => void;
}) {
  const [tab, setTab] = useState<"shapes" | "upload">(value.pictureStyle === "image" ? "upload" : "shapes");
  const drawn: "soft" | "antenna" = value.pictureStyle === "antenna" ? "antenna" : "soft";
  const shapes: readonly string[] = drawn === "antenna" ? ANTENNA_SHAPES : SOFT_SHAPES;
  const current = shapeFor(drawn, value.shape, id ?? name);
  const file = useRef<HTMLInputElement>(null);
  return (
    <div className="picture-picker">
      {preview ? (
        <div className="picker-preview">
          <BotPicture bot={{ id, name, ...value, pictureUrl }} size={112} />
        </div>
      ) : null}
      <div className="picker-card">
        <div className="picker-tabs" role="tablist" aria-label="Picture">
          <button type="button" role="tab" aria-selected={tab === "shapes"} onClick={() => setTab("shapes")}>
            Shapes
          </button>
          <button type="button" role="tab" aria-selected={tab === "upload"} onClick={() => setTab("upload")}>
            Upload
          </button>
          <span className="spacer" />
          <button type="button" className="picker-reset" onClick={onReset}>
            Reset
          </button>
        </div>
        {tab === "shapes" ? (
          <div className="picker-body">
            <fieldset className="segmented wide">
              <legend className="sr-only">Style</legend>
              <button
                type="button"
                aria-pressed={drawn === "soft" && value.pictureStyle !== "image"}
                onClick={() => onChange({ pictureStyle: "soft" })}
              >
                Soft shapes
              </button>
              <button type="button" aria-pressed={drawn === "antenna"} onClick={() => onChange({ pictureStyle: "antenna" })}>
                Antenna
              </button>
            </fieldset>
            <fieldset className={`shape-grid n${shapes.length}`}>
              <legend className="sr-only">Shape</legend>
              {shapes.map((s) => (
                <label key={s} className={s === current && value.pictureStyle !== "image" ? "shape on" : "shape"} title={s}>
                  <input
                    type="radio"
                    name="picture-shape"
                    className="sr-only"
                    aria-label={s}
                    checked={s === current && value.pictureStyle !== "image"}
                    onChange={() => onChange({ pictureStyle: drawn, shape: s })}
                  />
                  <BotPicture bot={{ id: s, name: s, color: value.color, pictureStyle: drawn, shape: s }} size={44} still decorative />
                </label>
              ))}
            </fieldset>
            <fieldset className="color-grid">
              <legend className="sr-only">Colour</legend>
              {PICTURE_COLORS.map((c) => (
                <label
                  key={c.hex}
                  className={value.color.toLowerCase() === c.hex ? "swatch on" : "swatch"}
                  style={{ background: c.hex }}
                  title={c.name}
                >
                  <input
                    type="radio"
                    name="picture-color"
                    className="sr-only"
                    aria-label={c.name}
                    checked={value.color.toLowerCase() === c.hex}
                    onChange={() => onChange({ color: c.hex, ...(value.pictureStyle === "image" ? { pictureStyle: drawn } : {}) })}
                  />
                </label>
              ))}
            </fieldset>
          </div>
        ) : (
          <div className="picker-body">
            {onUpload ? (
              <div className="drop-zone">
                <span>A square picture works best</span>
                <button type="button" onClick={() => file.current?.click()}>
                  Choose a file
                </button>
                <span className="field-hint">PNG, JPEG or WebP, up to 1 MB. Shown in a circle, without moods.</span>
                <input
                  ref={file}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onUpload(f);
                    e.target.value = "";
                  }}
                />
                {pictureUrl && onRemoveUpload ? (
                  <button type="button" className="danger-outline small" onClick={onRemoveUpload}>
                    Remove this picture
                  </button>
                ) : null}
              </div>
            ) : (
              <p className="note">You can add a picture of your own once the bot exists.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
