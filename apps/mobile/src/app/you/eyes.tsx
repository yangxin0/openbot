// Bots' eyes (the canvas's "You on a phone" and "Bots' eyes"): every bot looking up, or each bot its own look; a
// tick on the one chosen, and the pictures change at once. Each device keeps its own, as it keeps its theme; one
// that never chose shows Looking up.

import { Stack } from "expo-router";
import { SymbolView } from "expo-symbols";
import { BOT_EYES } from "../../../../../src/client/picture-look.ts";
import { setBotEyes, useStore } from "../../../../../src/client/store.ts";
import { Card, Hint, Page, Row } from "../../rows.tsx";
import { useColors } from "../../theme.ts";

export default function EyesScreen() {
  const c = useColors();
  const eyes = useStore((s) => s.botEyes);
  return (
    <>
      <Stack.Screen options={{ title: "Bots' eyes" }} />
      <Page>
        <Card>
          {BOT_EYES.map((e, i) => (
            <Row
              key={e.value}
              label={e.title}
              a11y={e.value === eyes ? `${e.title}, chosen` : e.title}
              end={
                e.value === eyes ? (
                  <SymbolView name={{ ios: "checkmark", android: "check" } as never} size={17} weight="semibold" tintColor={c.text} />
                ) : undefined
              }
              last={i === BOT_EYES.length - 1}
              onPress={() => setBotEyes(e.value)}
            />
          ))}
        </Card>
        <Hint>Kept on this phone.</Hint>
      </Page>
    </>
  );
}
