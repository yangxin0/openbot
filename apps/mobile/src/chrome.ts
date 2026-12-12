// How the system draws the top of every screen (the canvas's Phone boards): transparent, what scrolls under it
// blurred in the system's own material, a back button without words, the app's colours and type.

import { useColorScheme } from "react-native";
import { FONT, useColors } from "./theme.ts";

export function useChrome() {
  const c = useColors();
  const scheme = useColorScheme();
  return {
    contentStyle: { backgroundColor: c.main },
    headerTransparent: true,
    headerBlurEffect: scheme === "light" ? ("systemChromeMaterialLight" as const) : ("systemChromeMaterialDark" as const),
    headerShadowVisible: false,
    headerBackButtonDisplayMode: "minimal" as const,
    headerTintColor: c.text,
    headerTitleStyle: { fontFamily: FONT.semibold, fontSize: 17, color: c.text },
  };
}
