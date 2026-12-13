// A computer's details (the canvas's "You on a phone", A computer): its name, then its desktop, browser and
// agents, each with its switch and what is missing, in the web app's words (computer-parts.ts); then its agent
// and Remove computer. Seen from this phone, what would install or sign in there shows the command to run on it
// (`onCommand`). Shown in You and, from Fix or Add, on a bot's page.

import { useEffect, useState } from "react";
import { Alert, StyleSheet, Switch, Text } from "react-native";
import { api, errorText } from "../../../src/client/api.ts";
import { AGENT_STANDS, agentHint, browserName, COMMANDS, type ComputerCommand } from "../../../src/client/computer-parts.ts";
import { loadTabs, toast, useStore } from "../../../src/client/store.ts";
import type { BotDTO, ComputerDTO } from "../../../src/shared/api.ts";
import type { Part } from "../../../src/shared/protocol.ts";
import { Card, Hint, Label, PageField, Pill, Row, type SymbolName } from "./rows.tsx";
import { FONT, useColors } from "./theme.ts";

const NO_BOTS: BotDTO[] = [];
const lookAgain = (c: ComputerDTO) => void api.post(`/api/computers/${c.id}/checks`, {}).catch(() => {});

export function ComputerDetails({
  computerId,
  onCommand,
  onRemoved,
}: {
  computerId: string;
  onCommand: (c: ComputerCommand) => void;
  onRemoved: () => void;
}) {
  const computer = useStore((s) => s.computers.find((x) => x.id === computerId));
  const allBots = useStore((s) => s.bots);
  const bots = computer ? allBots.filter((b) => b.computerId === computer.id) : NO_BOTS;
  const [name, setName] = useState(computer?.name ?? "");
  // What it can do is looked at again when someone comes to see.
  const online = !!computer?.online;
  useEffect(() => {
    if (online) void api.post(`/api/computers/${computerId}/checks`, {}).catch(() => {});
  }, [computerId, online]);
  if (!computer) return null;
  const c = computer;

  const rename = () => {
    const named = name.trim();
    if (!named || named === c.name) return setName(c.name);
    void api.patch(`/api/computers/${c.id}`, { name: named }).catch((err) => toast(errorText(err)));
  };
  const remove = () => {
    const note = bots.length ? ` ${bots.length} bot(s) bound to it will have no computer.` : "";
    Alert.alert(`Remove ${c.name}?`, `Its agent is disconnected and must join again to come back.${note}`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () =>
          void api
            .del(`/api/computers/${c.id}`)
            .then(onRemoved)
            .catch((err) => toast(errorText(err))),
      },
    ]);
  };

  return (
    <>
      <Label>Name</Label>
      <PageField
        accessibilityLabel="Computer name"
        value={name}
        onChangeText={setName}
        onEndEditing={rename}
        maxLength={64}
        returnKeyType="done"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <DesktopPart computer={c} onCommand={onCommand} />
      <BrowserPart computer={c} bots={bots} onCommand={onCommand} />
      <AgentsPart computer={c} onCommand={onCommand} />
      <Hint>
        {c.agentVersion ? `OpenBot agent ${c.agentVersion}` : "Its agent has not connected yet"}
        {c.hostname ? `, as ${c.username ?? "?"} on ${c.hostname}` : ""}
      </Hint>
      <Card>
        <Row label="Remove computer" danger center last onPress={remove} />
      </Card>
    </>
  );
}

/** A part's card: its switch, then its rows while it is on. */
function PartCard({
  computer: c,
  part,
  icon,
  name,
  about,
  children,
}: {
  computer: ComputerDTO;
  part: Part;
  icon: SymbolName;
  name: string;
  about: string;
  children: React.ReactNode;
}) {
  const colors = useColors();
  const on = !c.off.includes(part);
  // The switch stays where it was put while the server saves it, until the computer changes.
  const [turned, setTurned] = useState<{ on: boolean; from: boolean } | null>(null);
  const shown = turned && turned.from === on ? turned.on : on;
  const turn = (to: boolean) => {
    setTurned({ on: to, from: on });
    void api.patch(`/api/computers/${c.id}`, { parts: { [part]: to } }).catch((err) => {
      setTurned(null);
      toast(errorText(err));
    });
  };
  return (
    <Card>
      <Row
        icon={icon}
        label={name}
        sub={about}
        last={!on}
        end={
          <Switch
            accessibilityLabel={name}
            value={shown}
            onValueChange={turn}
            trackColor={{ true: colors.on, false: colors.line }}
            style={styles.switch}
          />
        }
      />
      {on ? children : null}
    </Card>
  );
}

/** Words at a row's end ("Allowed", "Ready"). */
function Note({ children }: { children: string }) {
  const c = useColors();
  return <Text style={[styles.note, { color: c.muted }]}>{children}</Text>;
}

function DesktopPart({ computer: c, onCommand }: { computer: ComputerDTO; onCommand: (x: ComputerCommand) => void }) {
  const colors = useColors();
  const d = c.capabilities.desktop;
  /** Without a screen: a Linux server gets one of OpenBot's own, which is not there or did not start. */
  const own = c.capabilities.ownScreen;
  const mac = c.platform === "darwin";
  const allowedRow = (name: string, which: "screen" | "input", allowed: boolean, about?: string, last?: boolean) => (
    <Row
      label={name}
      sub={
        allowed
          ? about
          : mac
            ? "Turn it on for OpenBot in System Settings"
            : which === "screen"
              ? "It does not let OpenBot see it"
              : "It does not let OpenBot use them"
      }
      subColor={allowed ? undefined : colors.amber}
      end={allowed ? <Note>Allowed</Note> : undefined}
      last={last}
    />
  );
  return (
    <PartCard
      computer={c}
      part="desktop"
      icon={{ ios: "cursorarrow", android: "mouse" }}
      name="Desktop"
      about="Bots use its apps; you watch and take over"
    >
      {d ? (
        <>
          {allowedRow("Mouse and keyboard", "input", d.input)}
          {allowedRow(
            mac ? "Screen recording" : "Screen",
            "screen",
            d.screen,
            d.own ? `OpenBot's own, ${d.width} × ${d.height}, kept in memory` : undefined,
            true,
          )}
        </>
      ) : own?.state === "failed" ? (
        <Row
          label="Its screen did not start"
          sub={own.reason}
          subColor={colors.amber}
          end={<Pill label="Try again" onPress={() => lookAgain(c)} />}
          last
        />
      ) : own?.state === "missing" ? (
        <Row
          label="This computer has no screen"
          sub={
            own.known
              ? "OpenBot can give it one of its own, kept in memory"
              : `Install ${own.lacks.join(" and ")} there; the screen then starts by itself`
          }
          end={own.known ? <Pill label="Add a screen" onPress={() => onCommand(COMMANDS.screen(c, own.lacks))} /> : undefined}
          last
        />
      ) : (
        <Row label={c.platform ? "This computer has no screen" : "Not known yet"} last />
      )}
    </PartCard>
  );
}

function BrowserPart({ computer: c, bots, onCommand }: { computer: ComputerDTO; bots: BotDTO[]; onCommand: (x: ComputerCommand) => void }) {
  const colors = useColors();
  const tabs = useStore((s) => s.tabs);
  const ids = bots.map((b) => b.id).join();
  useEffect(() => {
    for (const id of ids.split(",").filter(Boolean)) loadTabs(id).catch(() => {});
  }, [ids]);
  const b = c.capabilities.browser;
  /** Without a browser of its own: OpenBot's is on its way, could not be fetched, or cannot start. */
  const own = c.capabilities.ownBrowser;
  const open = c.capabilities.tabs
    ? bots
        .filter((x) => tabs[x.id] !== undefined)
        .map((x) => {
          const n = tabs[x.id]?.length;
          return `${x.name} ${n === undefined ? "not open" : n === 1 ? "1 tab" : `${n} tabs`}`;
        })
        .join(", ")
    : "";
  return (
    <PartCard
      computer={c}
      part="browser"
      icon={{ ios: "globe", android: "language" }}
      name="Browser"
      about="Each bot has a Chrome of its own, without a window"
    >
      {b ? (
        <Row label={browserName(b)} value={open} last />
      ) : own?.state === "getting" ? (
        <Row
          label={`Getting a browser for bots… ${own.percent}%`}
          sub="Chrome for Testing, fetched once and kept in OpenBot's folder"
          last
        />
      ) : own?.state === "failed" ? (
        <Row
          label="Could not get a browser"
          sub={own.reason}
          subColor={colors.amber}
          end={<Pill label="Try again" onPress={() => lookAgain(c)} />}
          last
        />
      ) : own?.state === "lacks" ? (
        <Row
          label="Chrome cannot start here"
          sub={
            own.known
              ? "This system lacks libraries it needs"
              : "This system lacks libraries it needs. Install them there; the browser is then found by itself"
          }
          subColor={colors.amber}
          end={own.known ? <Pill label="Install" onPress={() => onCommand(COMMANDS.libraries(c))} /> : undefined}
          last
        />
      ) : (
        <Row label="No Chrome, Edge or Chromium found" sub="Install one there; it is found by itself" subColor={colors.amber} last />
      )}
    </PartCard>
  );
}

function AgentsPart({ computer: c, onCommand }: { computer: ComputerDTO; onCommand: (x: ComputerCommand) => void }) {
  const colors = useColors();
  const check = (id: string) => void api.post(`/api/computers/${c.id}/checks`, { agent: id }).catch((err) => toast(errorText(err)));
  return (
    <PartCard
      computer={c}
      part="agents"
      icon={{ ios: "terminal", android: "terminal" }}
      name="Agents"
      about="Coding agents on this computer that bots may give work to"
    >
      {c.capabilities.acp.map((a) => {
        const s = AGENT_STANDS[a.status];
        return (
          <Row
            key={a.id}
            label={a.name}
            sub={agentHint(a)}
            subColor={a.status === "failed" ? colors.amber : undefined}
            end={
              a.status === "sign-in" ? (
                <Pill label="Sign in" a11y={`Sign in to ${a.name}`} onPress={() => onCommand(COMMANDS.signIn(c, a))} />
              ) : a.status === "missing" ? (
                <Pill label="Install" a11y={`Install ${a.name}`} onPress={() => onCommand(COMMANDS.install(c, a))} />
              ) : a.status === "failed" || a.status === "new" || a.status === "unchecked" ? (
                <Pill label="Check" a11y={`Check ${a.name}`} disabled={!c.online} onPress={() => check(a.id)} />
              ) : s.note ? (
                <Note>{s.note}</Note>
              ) : undefined
            }
          />
        );
      })}
      <Row
        label="Any other agent that speaks ACP"
        quiet
        end={<Pill label="Add an agent" onPress={() => onCommand(COMMANDS.addAgent(c))} />}
        last
      />
    </PartCard>
  );
}

const styles = StyleSheet.create({
  // React Native puts an iPhone's switch at the top of its row (alignSelf: flex-start in its Switch.js).
  switch: { alignSelf: "center" },
  note: { fontFamily: FONT.regular, fontSize: 13.5 },
});
