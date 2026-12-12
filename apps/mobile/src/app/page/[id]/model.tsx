// A bot's model (the canvas's "A bot's page on a phone", Model): each under its provider, in the words of
// a chat's ⋯; a tap chooses it at once. Effort for Claude's models, as the web app's settings show it.

import { Stack, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Fragment } from "react";
import { EFFORTS, modelWords } from "../../../../../../src/client/models.ts";
import { patchBot, useStore } from "../../../../../../src/client/store.ts";
import type { ModelOption } from "../../../../../../src/shared/api.ts";
import { Card, Hint, Label, Page, Row } from "../../../rows.tsx";
import { useColors } from "../../../theme.ts";

const NO_MODELS: ModelOption[] = [];

export default function Model() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const models = useStore((s) => s.config?.models ?? NO_MODELS);
  if (!bot) return null;
  const tick = <SymbolView name={{ ios: "checkmark", android: "check" } as never} size={16} weight="semibold" tintColor={c.text} />;
  const providers = [...new Set(models.map((m) => m.provider))];
  return (
    <>
      <Stack.Screen options={{ title: "Model" }} />
      <Page>
        {providers.map((p) => {
          const list = models.filter((m) => m.provider === p);
          return (
            <Fragment key={p}>
              <Label>{p}</Label>
              <Card>
                {list.map((m, i) => {
                  const w = modelWords(m);
                  const on = m.id === bot.model;
                  return (
                    <Row
                      key={m.id}
                      label={w.name}
                      sub={w.note ?? undefined}
                      end={on ? tick : null}
                      a11y={`${w.name}${w.note ? `, ${w.note}` : ""}${on ? ", chosen" : ""}`}
                      onPress={() => !on && void patchBot(bot, { model: m.id })}
                      last={i === list.length - 1}
                    />
                  );
                })}
              </Card>
            </Fragment>
          );
        })}
        {bot.model.includes("claude") ? (
          <>
            <Label>Effort</Label>
            <Card>
              {EFFORTS.map(([value, name], i) => (
                <Row
                  key={value}
                  label={name}
                  end={bot.effort === value ? tick : null}
                  a11y={`${name}${bot.effort === value ? ", chosen" : ""}`}
                  onPress={() => bot.effort !== value && void patchBot(bot, { effort: value })}
                  last={i === EFFORTS.length - 1}
                />
              ))}
            </Card>
            <Hint>Higher effort thinks longer and costs more.</Hint>
          </>
        ) : null}
      </Page>
    </>
  );
}
