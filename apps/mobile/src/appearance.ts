// The theme (the canvas's "You on a phone", Theme): the web app's three, kept on this phone as the web app
// keeps it on each device. The system's own chrome (sheets, menus, the keyboard) follows it too.

import Storage from "expo-sqlite/kv-store";
import { Appearance } from "react-native";

export const THEMES = [
  { value: "system", title: "Follow system" },
  { value: "light", title: "Light" },
  { value: "dark", title: "Dark" },
] as const;
export type Theme = (typeof THEMES)[number]["value"];

const KEY = "openbot.theme";

export function savedTheme(): Theme {
  const t = Storage.getItemSync(KEY);
  return t === "light" || t === "dark" ? t : "system";
}

export function chooseTheme(theme: Theme) {
  Storage.setItemSync(KEY, theme);
  Appearance.setColorScheme(theme === "system" ? "auto" : theme);
}

/** At the app's start, before anything is drawn. */
export const applySavedTheme = () => chooseTheme(savedTheme());
