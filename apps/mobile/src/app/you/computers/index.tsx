// Your computers (the canvas's "You on a phone", Computers): each with whether it is online, its system and the
// bots that use it, and how many things need you there; each opens its details. Add a computer pairs one.

import { router, Stack } from "expo-router";
import { Text } from "react-native";
import { computerSummary, needsCount, needsWords } from "../../../../../../src/client/computer-parts.ts";
import { useStore } from "../../../../../../src/client/store.ts";
import { Card, Hint, Page, Row } from "../../../rows.tsx";
import { FONT, useColors } from "../../../theme.ts";

export default function Computers() {
  const c = useColors();
  const computers = useStore((s) => s.computers);
  const bots = useStore((s) => s.bots);
  return (
    <>
      <Stack.Screen options={{ title: "Computers" }} />
      <Page>
        <Hint>
          Your bots work on these computers; each bot's page says which one. The OpenBot desktop app makes the computer it runs on one of
          them.
        </Hint>
        <Card>
          {computers.length ? (
            computers.map((x, i) => {
              const needs = x.online ? needsCount(x) : 0;
              const summary = computerSummary(
                x,
                bots.filter((b) => b.computerId === x.id),
              );
              return (
                <Row
                  key={x.id}
                  icon={{ ios: "desktopcomputer", android: "computer" }}
                  iconColor={x.online ? c.on : undefined}
                  label={x.name}
                  sub={summary}
                  end={
                    needs ? (
                      <Text style={{ fontFamily: FONT.regular, fontSize: 13.5, color: c.amber }}>{needsWords(needs)}</Text>
                    ) : undefined
                  }
                  a11y={[x.name, summary, needs ? needsWords(needs) : ""].filter(Boolean).join(", ")}
                  chevron
                  last={i === computers.length - 1}
                  onPress={() => router.push({ pathname: "/you/computers/[cid]" as never, params: { cid: x.id } })}
                />
              );
            })
          ) : (
            <Row label="No computers yet. Until you add one, bots can chat but not run commands." last />
          )}
        </Card>
        <Card>
          <Row
            icon={{ ios: "plus", android: "add" }}
            label="Add a computer"
            chevron
            last
            onPress={() => router.push("/you/add-computer" as never)}
          />
        </Card>
      </Page>
    </>
  );
}
