// The theme (the canvas's "You on a phone", Theme): the web app's three, a tick on the one chosen; the app
// changes at once. Each device keeps its own, as the web app does.

import { Stack } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { chooseTheme, savedTheme, THEMES } from "../../appearance.ts";
import { Card, Hint, Page, Row } from "../../rows.tsx";
import { useColors } from "../../theme.ts";

export default function ThemeScreen() {
  const c = useColors();
  const [theme, setTheme] = useState(savedTheme);
  return (
    <>
      <Stack.Screen options={{ title: "Theme" }} />
      <Page>
        <Card>
          {THEMES.map((t, i) => (
            <Row
              key={t.value}
              label={t.title}
              a11y={t.value === theme ? `${t.title}, chosen` : t.title}
              end={
                t.value === theme ? (
                  <SymbolView name={{ ios: "checkmark", android: "check" } as never} size={17} weight="semibold" tintColor={c.text} />
                ) : undefined
              }
              last={i === THEMES.length - 1}
              onPress={() => {
                chooseTheme(t.value);
                setTheme(t.value);
              }}
            />
          ))}
        </Card>
        <Hint>Kept on this phone.</Hint>
      </Page>
    </>
  );
}
