// The top of the app's window on each system (the canvas's "The Mac app's first window" and
// "The Windows app's window" boards). On a Mac and on Windows the page fills the window from
// its top edge: no title bar of the system's and, on Windows, no row of menus. The system
// still draws the window's own buttons, over the page: the traffic lights at the left on a
// Mac, the three buttons at the right on Windows, where they keep what every window there
// has (the layouts of the middle one, the red of the right one). The page leaves them room
// and makes its top rows move the window. Linux keeps the system's title bar.

import type { BrowserWindowConstructorOptions } from "electron";

/** How tall the page's top rows are, and so the window's buttons on Windows. */
export const BUTTONS_HEIGHT = 58;

/** Who draws the top of the window, as the page is told: the Mac's lights at the left, Windows's buttons at the right, or the system's whole title bar. */
export type TitleBar = "hidden" | "buttons" | "native";

export function titleBarOf(platform: NodeJS.Platform): TitleBar {
  return platform === "darwin" ? "hidden" : platform === "win32" ? "buttons" : "native";
}

/** What lies under the window's buttons, and the colour they are drawn in on it. */
export interface ButtonColors {
  color: string;
  symbol: string;
}

/** Before the page has said what is there: its own ground, dark or light. */
export function firstColors(dark: boolean): ButtonColors {
  return dark ? { color: "#1e1e1e", symbol: "#f2f2f2" } : { color: "#ffffff", symbol: "#161616" };
}

/** The part of a window's options that makes its top. */
export function windowChrome(platform: NodeJS.Platform, under: ButtonColors): BrowserWindowConstructorOptions {
  if (platform === "darwin") return { titleBarStyle: "hidden", trafficLightPosition: { x: 18, y: 23 } };
  if (platform === "win32")
    return { titleBarStyle: "hidden", titleBarOverlay: { color: under.color, symbolColor: under.symbol, height: BUTTONS_HEIGHT } };
  return {};
}

const HEX = /^#[0-9a-f]{6}$/;

/** What the page says of the place under the window's buttons, checked: two colours, each "#rrggbb". */
export function buttonColors(raw: unknown): ButtonColors | null {
  if (!raw || typeof raw !== "object") return null;
  const { color, symbol } = raw as Record<string, unknown>;
  return typeof color === "string" && typeof symbol === "string" && HEX.test(color) && HEX.test(symbol) ? { color, symbol } : null;
}
