// How the system draws the top of every screen (the canvas's Phone boards): no bar of its own, its controls
// floating over the page (a blur material behind them was a grey band across the top), a back button without
// words, the app's colours and type.

import { FONT, useColors } from "./theme.ts";

export function useChrome() {
  const c = useColors();
  return {
    contentStyle: { backgroundColor: c.main },
    headerTransparent: true,
    headerShadowVisible: false,
    headerBackButtonDisplayMode: "minimal" as const,
    headerTintColor: c.text,
    headerTitleStyle: { fontFamily: FONT.semibold, fontSize: 17, color: c.text },
  };
}

/** A form's one action at its top (Save, Create, Send): its words as the boards have them. */
export const ACTION = { fontFamily: FONT.semibold, fontSize: 15.5 } as const;
