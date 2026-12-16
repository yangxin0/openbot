// The phone app's colours and type, as the canvas's Phone boards draw them (dark and light).

import { Platform, useColorScheme } from "react-native";

const DARK = {
  main: "#121212",
  raised: "#1f1f1f",
  /** A bot's bubble, and the circle behind an initial. */
  bubble: "#1d1d1d",
  /** What floats over the page (a name's pill, Watch). */
  float: "rgba(38,38,38,0.88)",
  line: "#2f2f2f",
  text: "#f2f2f2",
  muted: "#a3a3a3",
  /** A second level in a list and a chat: a bot's line, a section, a time between messages. */
  soft: "#949494",
  /** A third: the time in the list, a placeholder. With soft, the phone's own second and third label levels. */
  faint: "#5c5c5c",
  /** The ground of + and Dictate in the composer. */
  sunk: "#333333",
  /**
   * The thin dark edge the system's bar draws around its own glass buttons, two device pixels wide: strong at
   * a button's sides (the outer pixel, the inner one), nearly none at its top and foot (measured on an iPhone 17
   * simulator, iOS 27, Dec 2026). A pill of glass beside them has it too.
   */
  glassEdge: "rgba(0,0,0,0.44)",
  glassEdgeInner: "rgba(0,0,0,0.8)",
  glassEdgeTop: "rgba(0,0,0,0)",
  glassEdgeInnerTop: "rgba(0,0,0,0)",
  danger: "#ff8a80",
  focus: "#7aa7ff",
  /** A bot that needs you. */
  amber: "#f2a93b",
  amberBg: "rgba(242,169,59,0.15)",
  /** Replies you have not read. */
  unread: "#2f6fe4",
  /** A card of rows (a bot's page, its parts), and its edge. */
  card: "#1f1f1f",
  cardEdge: "transparent",
  /** A switch or a part that is on. */
  on: "#3ccf7a",
};

const LIGHT: typeof DARK = {
  main: "#ffffff",
  raised: "#f6f6f6",
  bubble: "#f1f1f1",
  float: "rgba(255,255,255,0.92)",
  line: "#e5e5e5",
  text: "#161616",
  muted: "#626262",
  soft: "#8a8a8a",
  faint: "#c4c4c4",
  sunk: "#ececec",
  glassEdge: "rgba(0,0,0,0.16)",
  // The glass darkens its own rim a little there already: 0.2 over it makes the buttons' 0.3.
  glassEdgeInner: "rgba(0,0,0,0.2)",
  glassEdgeTop: "rgba(0,0,0,0.04)",
  glassEdgeInnerTop: "rgba(0,0,0,0.04)",
  danger: "#c62828",
  focus: "#7aa7ff",
  amber: "#8a5300",
  amberBg: "#fcefd6",
  unread: "#1f63d8",
  card: "#ffffff",
  cardEdge: "#e5e5e5",
  on: "#16a34a",
};

export type Colors = typeof DARK;

/** The colours of the system's light or dark. */
export function useColors(): Colors {
  return useColorScheme() === "light" ? LIGHT : DARK;
}

/** Inter, OpenBot's typeface, in the weights the boards use (loaded in the root layout). */
export const FONT = {
  regular: "Inter_400Regular",
  medium: "Inter_500Medium",
  semibold: "Inter_600SemiBold",
};

/**
 * The same faces by their own names, for what SwiftUI draws (@expo/ui): the names above are React Native's, and
 * SwiftUI, not knowing them, drew the system's regular face (Change on a bot's computer was not semibold).
 */
export const SWIFT_FONT = {
  regular: "Inter-Regular",
  medium: "Inter-Medium",
  semibold: "Inter-SemiBold",
};

/** Code, commands and one-time codes: the system's monospaced face. */
export const MONO = Platform.select({ ios: "Menlo", default: "monospace" });
