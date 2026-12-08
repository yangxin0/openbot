// The Windows app's window has no title bar (the canvas's "The Windows app's window" board):
// Windows draws the window's three buttons itself, over the page's top right corner. They
// are of a piece with what lies under them only if the app is told what that is: the page's
// own ground, dark or light, or a view that covers the window. So the page looks at that
// place now and then and says its colour, and the colour the buttons are drawn in on it.

/** The room every top row keeps free at its right end, and how tall the buttons are (styles.css: `--win-buttons`). */
export const BUTTONS = { width: 138, height: 58 };

/** The page's text, on a light ground and on a dark one: what the buttons are drawn in. */
const ON_LIGHT = "#161616";
const ON_DARK = "#f2f2f2";

type Rgba = [number, number, number, number];

interface Bridge {
  setWindowButtons?(colors: { color: string; symbol: string }): void;
}

let pixel: CanvasRenderingContext2D | null = null;
const known = new Map<string, Rgba>();

/** Any colour CSS can write, as red, green, blue (0 to 255) and how solid it is (0 to 1): the browser itself is asked. */
function rgba(css: string): Rgba {
  const had = known.get(css);
  if (had) return had;
  pixel ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  if (!pixel) return [0, 0, 0, 0];
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = "#000";
  pixel.fillStyle = css;
  pixel.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = pixel.getImageData(0, 0, 1, 1).data;
  const c: Rgba = [r, g, b, a / 255];
  if (known.size < 200) known.set(css, c);
  return c;
}

/** One colour laid over another that is solid. */
const over = (top: Rgba, under: Rgba): Rgba => [
  top[0] * top[3] + under[0] * (1 - top[3]),
  top[1] * top[3] + under[1] * (1 - top[3]),
  top[2] * top[3] + under[2] * (1 - top[3]),
  1,
];

const hex = (c: Rgba) =>
  `#${c
    .slice(0, 3)
    .map((v) => Math.round(v).toString(16).padStart(2, "0"))
    .join("")}`;

const modal = (el: Element): el is HTMLDialogElement => el instanceof HTMLDialogElement && el.matches(":modal");

/** What lies under the middle of the window's buttons: every ground there, from the page's up to whatever covers it. */
export function underButtons(): { color: string; symbol: string } {
  const x = innerWidth - BUTTONS.width / 2;
  const y = BUTTONS.height / 2;
  const here = (el: Element) => {
    const r = el.getBoundingClientRect();
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  };
  const ground = (c: Rgba, el: Element) => (here(el) ? over(rgba(getComputedStyle(el).backgroundColor), c) : c);
  // What can be pointed at there, from the bottom up.
  const pointed = document.elementsFromPoint(x, y).reverse();
  // A page that paints nothing is white.
  let c: Rgba = [255, 255, 255, 1];
  // Under an open dialog the page cannot be pointed at, so it is not among them: it is gone through by itself.
  if (pointed.some(modal)) for (const el of document.querySelectorAll("body, body *:not(dialog, dialog *)")) c = ground(c, el);
  for (const el of pointed) {
    // A dialog dims everything around it, also where it does not reach.
    if (modal(el)) c = over(rgba(getComputedStyle(el, "::backdrop").backgroundColor), c);
    c = ground(c, el);
  }
  // Drawn in the page's text for a ground of that lightness (how light the eye takes a colour to be).
  const light = (c[0] * 299 + c[1] * 587 + c[2] * 114) / 1000 > 140;
  return { color: hex(c), symbol: light ? ON_LIGHT : ON_DARK };
}

/** Tells the app what lies under the window's buttons, now and whenever that changes. */
export function watchWindowButtons() {
  const bridge = (window as unknown as { openbotDesktop?: Bridge }).openbotDesktop;
  if (!bridge?.setWindowButtons) return;
  let said = "";
  const look = () => {
    if (document.visibilityState !== "visible") return;
    const now = underButtons();
    const key = `${now.color} ${now.symbol}`;
    if (key === said) return;
    said = key;
    bridge.setWindowButtons?.(now);
  };
  // Looked at, not listened for: what lies there changes with the theme, with a view that opens over the window,
  // with a dialog's dimming, and no one event says all of them.
  setInterval(look, 300);
  addEventListener("resize", look);
  look();
}
