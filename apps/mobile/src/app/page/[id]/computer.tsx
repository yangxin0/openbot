// A bot's computer (the canvas's "A bot's page on a phone", Computer), as the web app's card shows it: online or
// when it was last seen, Change (the system's menu: your computers, none, or Add a computer), and its desktop,
// browser and agents in the same words, with Fix and Add, which open the computer's details. Then its working
// folder. Watching a part comes with the live view (PLAN 160g).

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  agentStates,
  agentsState,
  backOnline,
  browserState,
  desktopState,
  siteMark,
  tabNeed,
  tabTitle,
} from "../../../../../../src/client/computer-parts.ts";
import { loadAgentRuns, loadTabs, patchBot, useStore } from "../../../../../../src/client/store.ts";
import { timeAgo } from "../../../../../../src/client/transcript.ts";
import type { AgentRunDTO, BotDTO, ComputerDTO } from "../../../../../../src/shared/api.ts";
import { MoreMenu } from "../../../more-menu";
import { Card, Hint, Label, Line, Page, PageField, Pill, Row } from "../../../rows.tsx";
import { FONT, MONO, useColors } from "../../../theme.ts";

const NO_RUNS: AgentRunDTO[] = [];

export default function Computer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const bot = useStore((s) => s.bots.find((b) => b.id === id));
  const computer = useStore((s) => s.computers.find((x) => x.id === bot?.computerId));
  const [workspace, setWorkspace] = useState(bot?.workspace ?? "");
  if (!bot) return null;

  const save = () => {
    if (workspace.trim() && workspace !== bot.workspace) void patchBot(bot, { workspace });
  };
  return (
    <>
      <Stack.Screen options={{ title: "Computer" }} />
      <Page>
        <Card>
          <Row
            icon={{ ios: "desktopcomputer", android: "computer" }}
            iconColor={computer?.online ? c.on : undefined}
            label={computer ? computer.name : "No computer"}
            sub={
              computer
                ? computer.online
                  ? "Online"
                  : `Offline, last seen ${timeAgo(computer.lastSeen)}`
                : "It can chat but not run commands"
            }
            end={<ChangeComputer bot={bot} label={computer ? "Change" : "Choose"} />}
            last={!computer}
          />
          {computer?.online ? <Parts bot={bot} computer={computer} /> : null}
          {computer && !computer.online ? <Row label={backOnline(computer)} last /> : null}
        </Card>
        <Label>Working folder</Label>
        <PageField
          accessibilityLabel="Working folder"
          value={workspace}
          onChangeText={setWorkspace}
          onEndEditing={save}
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          style={{ fontFamily: MONO, fontSize: 14.5 }}
        />
        <Hint>Relative paths start here. Created when first used.</Hint>
      </Page>
    </>
  );
}

/** Its desktop, its browser (with its tabs) and its coding agents, in the web app's words. */
function Parts({ bot, computer: pc }: { bot: BotDTO; computer: ComputerDTO }) {
  const c = useColors();
  const tabs = useStore((s) => s.tabs[bot.id]);
  const runs = useStore((s) => s.agentRuns[pc.id] ?? NO_RUNS);
  const approvals = useStore((s) => s.approvals);
  useEffect(() => {
    loadTabs(bot.id).catch(() => {});
  }, [bot.id]);
  useEffect(() => {
    loadAgentRuns(pc.id).catch(() => {});
  }, [pc.id]);

  const desktop = desktopState(pc);
  const browser = browserState(pc, tabs);
  const states = agentStates(pc, bot, runs, approvals);
  const agents = agentsState(pc, states);
  const agentsNeed = !pc.off.includes("agents") && states.some((s) => s.kind === "needs" || s.kind === "asks");
  const handed = approvals.some((a) => a.group === "handoff" && a.botId === bot.id && a.input.screen !== "desktop");
  const list = tabs && !browser.action && !browser.need && !pc.off.includes("browser") ? tabs : null;
  const need = (on?: boolean) => (on ? c.amber : undefined);
  // Fix and Add open the computer's details (as in You), where the command to run there is.
  const details = (action: "fix" | "add", part: string) => (
    <Pill
      label={action === "fix" ? "Fix" : "Add"}
      a11y={`${action === "fix" ? "Fix" : "Add"}: ${part}`}
      onPress={() => router.push({ pathname: "/page/[id]/computer-details" as never, params: { id: bot.id, cid: pc.id } })}
    />
  );
  return (
    <>
      <Row
        icon={{ ios: "cursorarrow", android: "mouse" }}
        label="Desktop"
        sub={desktop.text}
        subColor={need(desktop.need)}
        end={desktop.action === "fix" || desktop.action === "add" ? details(desktop.action, "Desktop") : undefined}
      />
      <Row
        icon={{ ios: "globe", android: "language" }}
        label="Browser"
        sub={browser.text || " "}
        subColor={need(browser.need)}
        end={browser.action === "fix" ? details("fix", "Browser") : undefined}
        last={!!list?.length}
      />
      {list?.length ? (
        <>
          <View style={styles.tabs}>
            {list.map((t) => {
              const mark = siteMark(t.url);
              const asks = tabNeed(t) || (handed && t.active ? "Asks you" : "");
              return (
                <View
                  key={t.id}
                  style={styles.tab}
                  accessible
                  accessibilityLabel={[tabTitle(t), t.active ? "Here" : "", asks].filter(Boolean).join(", ")}
                >
                  <View style={[styles.mark, { backgroundColor: mark.color }]}>
                    <Text style={styles.letter}>{mark.letter}</Text>
                  </View>
                  <Text style={[styles.tabTitle, { color: c.text }]} numberOfLines={1}>
                    {tabTitle(t)}
                  </Text>
                  {t.active ? <Text style={[styles.note, { color: c.muted }]}>Here</Text> : null}
                  {asks ? <Text style={[styles.note, { color: c.amber }]}>{asks}</Text> : null}
                </View>
              );
            })}
          </View>
          <Line />
        </>
      ) : null}
      <Row
        icon={{ ios: "terminal", android: "terminal" }}
        label="Agents"
        sub={agents.text}
        subColor={need(agentsNeed)}
        end={agents.action === "add" ? details("add", "Agents") : undefined}
        last
      />
    </>
  );
}

/** Which computer the bot works on: the system's menu under Change. */
function ChangeComputer({ bot, label }: { bot: BotDTO; label: string }) {
  const c = useColors();
  const computers = useStore((s) => s.computers);
  const pick = (to: string | null) => {
    if (to !== bot.computerId) void patchBot(bot, { computerId: to });
  };
  return (
    <View style={[styles.pill, { borderColor: c.line }]}>
      <MoreMenu
        label={`${label} the computer`}
        text={label}
        items={[
          ...computers.map((x) => ({
            title: x.online ? x.name : `${x.name} (offline)`,
            on: x.id === bot.computerId,
            onPress: () => pick(x.id),
          })),
          { title: "No computer (chat only)", on: bot.computerId === null, onPress: () => pick(null) },
          {
            title: "Add a computer",
            apart: true,
            onPress: () => router.push({ pathname: "/page/[id]/add-computer" as never, params: { id: bot.id } }),
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { paddingLeft: 52, paddingRight: 16, paddingBottom: 8 },
  tab: { height: 36, flexDirection: "row", alignItems: "center", gap: 10 },
  mark: { width: 20, height: 20, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  letter: { color: "#ffffff", fontFamily: FONT.semibold, fontSize: 11 },
  tabTitle: { flex: 1, fontFamily: FONT.regular, fontSize: 14.5 },
  note: { fontFamily: FONT.regular, fontSize: 13.5 },
  pill: { borderRadius: 16, borderWidth: 1, overflow: "hidden" },
});
