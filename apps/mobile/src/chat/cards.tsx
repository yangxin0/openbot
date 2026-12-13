// The cards that wait for you in a phone chat (PLAN 160d2, the canvas's "Cards in a phone chat"): an
// approval, a secret the bot asks for, a step handed over to you. The web app's words (approvalWords), the
// phone's width; buttons in a row under each card, the other ways to allow in the system's menu.

import { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { api, errorText } from "../../../../src/client/api.ts";
import type { DesktopIndex } from "../../../../src/client/desktop-words.ts";
import { answerCard, toast, useStore } from "../../../../src/client/store.ts";
import { approvalWords, GROUP_LABEL } from "../../../../src/client/tool-words.ts";
import type { ApprovalDTO, BotDTO, ComputerDTO, Decision, VaultRequestDTO } from "../../../../src/shared/api.ts";
import { MoreMenu } from "../more-menu";
import { type Colors, FONT, MONO, useColors } from "../theme.ts";

function Card({ label, title, sub, chip, children }: { label: string; title: string; sub?: string; chip: string; children?: ReactNode }) {
  const c = useColors();
  return (
    <View style={[styles.card, { backgroundColor: c.card, borderColor: c.cardEdge }]} accessibilityLabel={label}>
      <View style={styles.top}>
        <View style={styles.words}>
          <Text style={[styles.title, { color: c.text }]}>{title}</Text>
          {sub ? <Text style={[styles.sub, { color: c.muted }]}>{sub}</Text> : null}
        </View>
        <View style={[styles.chip, { backgroundColor: c.amberBg }]}>
          <Text style={[styles.chipText, { color: c.amber }]}>{chip}</Text>
        </View>
      </View>
      {children}
    </View>
  );
}

function Btn({
  label,
  hint,
  main,
  dim,
  disabled,
  onPress,
  after,
  c,
}: {
  label: string;
  /** What it does, for VoiceOver (the web app's tooltip). */
  hint?: string;
  main?: boolean;
  dim?: boolean;
  disabled?: boolean;
  onPress: () => void;
  /** A small control of its own inside the button, after its word (Allow's ⌄). */
  after?: ReactNode;
  c: Colors;
}) {
  const word = (
    <Text style={[styles.btnText, { color: main ? c.main : c.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
      {label}
    </Text>
  );
  const ground = main ? { backgroundColor: c.text } : { borderColor: c.line, borderWidth: 1 };
  const said = {
    accessibilityRole: "button" as const,
    accessibilityLabel: label,
    accessibilityHint: hint,
    accessibilityState: { disabled: !!disabled },
  };
  if (!after) {
    return (
      <Pressable
        {...said}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [styles.btn, ground, (dim || pressed) && { opacity: 0.5 }]}
      >
        {word}
      </Pressable>
    );
  }
  // The word takes the press for the button; the control after it its own.
  return (
    <View style={[styles.btn, styles.split, ground, dim && { opacity: 0.5 }]}>
      <Pressable {...said} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.splitWord, pressed && { opacity: 0.5 }]}>
        {word}
      </Pressable>
      {after}
      {/* As much room right of the word and its control as left of them: the two sit in the middle together. */}
      <Pressable accessible={false} disabled={disabled} onPress={onPress} style={styles.splitRest} />
    </View>
  );
}

/** An approval: what the bot wants, where, the code; Deny, Always allow, Allow and its other ways. */
export function ApprovalCard({
  approval,
  block,
  bot,
  computer,
  desktop,
}: {
  approval: ApprovalDTO;
  block?: any;
  bot: BotDTO;
  computer: ComputerDTO | null;
  desktop: DesktopIndex;
}) {
  const c = useColors();
  const w = approvalWords(approval, block, bot, computer, desktop);
  const input = (block?.arguments ?? approval.input) as Record<string, any>;
  // Your answer is taken the moment you press: your button holds, the others dim, until the server has it.
  const answer = useStore((s) => s.answering[approval.id]);
  const busy = answer !== undefined;
  const decide = (d: Decision) => answerCard(approval.id, d);
  const desktopTask = approval.group === "desktop";
  const more = [
    ...(desktopTask ? [] : [{ title: "Allow for this task", onPress: () => decide("run") }]),
    ...(approval.group === "browser" && approval.site ? [{ title: `Always on ${approval.site}`, onPress: () => decide("site") }] : []),
  ];
  return (
    <Card label={`Approval for ${bot.name}`} title={w.title} sub={w.sub ?? undefined} chip="Waiting for you">
      {w.code ? (
        <View style={[styles.code, { backgroundColor: c.main }]}>
          {w.where ? <Text style={[styles.codeText, { color: c.muted }]}>{w.where}</Text> : null}
          <Text style={[styles.codeText, { color: c.text }]} numberOfLines={12}>
            {w.code}
          </Text>
        </View>
      ) : null}
      {approval.tool === "edit_file" ? (
        <View style={[styles.code, { backgroundColor: c.main }]}>
          <Text style={[styles.codeText, { color: c.danger }]} numberOfLines={10}>
            {String(input.old_text ?? "")}
          </Text>
          <Text style={[styles.codeText, { color: "#3ccf7a" }]} numberOfLines={10}>
            {String(input.new_text ?? "")}
          </Text>
        </View>
      ) : null}
      {approval.tool === "write_file" ? (
        <Text style={[styles.codeText, styles.code, { backgroundColor: c.main, color: c.text }]} numberOfLines={14}>
          {String(input.content ?? "").slice(0, 4000)}
        </Text>
      ) : null}
      <View style={styles.row}>
        <Btn label="Deny" c={c} disabled={busy} dim={busy && answer !== "deny"} onPress={() => decide("deny")} />
        {approval.group === "vault" ? null : (
          <Btn
            label="Always allow"
            hint={`Always allow ${GROUP_LABEL[approval.group]} for this bot`}
            c={c}
            disabled={busy}
            dim={busy && answer !== "always"}
            onPress={() => decide("always")}
          />
        )}
        <Btn
          label={desktopTask ? "Allow for this task" : "Allow"}
          main
          c={c}
          disabled={busy}
          dim={busy && (answer === "deny" || answer === "always")}
          onPress={() => decide(desktopTask ? "run" : "allow")}
          // The other ways to allow, behind the small ⌄ in the button itself (the board's "Allow ⌄").
          after={more.length ? <MoreMenu label="More ways to allow" items={more} disabled={busy} inside={c.main} /> : null}
        />
      </View>
    </Card>
  );
}

/** A secret the bot asks for: it goes straight to your vault; the bot only ever sees its name. */
export function VaultRequestCard({ request: r }: { request: VaultRequestDTO }) {
  const c = useColors();
  const bot = useStore((s) => s.bots.find((b) => b.id === r.botId));
  const [value, setValue] = useState("");
  const [username, setUsername] = useState(r.username ?? "");
  const [busy, setBusy] = useState(false);
  const who = bot?.name ?? "The bot";
  const answer = async (status: "fulfilled" | "declined") => {
    setBusy(true);
    try {
      await api.patch(
        `/api/vault-requests/${r.id}`,
        status === "fulfilled" ? { status, value, ...(r.kind === "login" ? { username } : {}) } : { status },
      );
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  const label = r.kind === "login" ? "Password" : r.kind === "note" ? "Note" : "Value";
  const field = [styles.field, { borderColor: c.line, backgroundColor: c.main, color: c.text }];
  return (
    <Card
      label={`${who} asks for ${r.name}`}
      title={`${who} asks for ${r.name}`}
      sub={`${r.reason}${r.url ? ` (${r.url})` : ""}`}
      chip="Waiting for you"
    >
      {r.kind === "login" ? (
        <>
          <Text style={[styles.label, { color: c.muted }]}>Username</Text>
          <TextInput
            accessibilityLabel="Username"
            value={username}
            onChangeText={setUsername}
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="username"
            style={field}
          />
        </>
      ) : null}
      <Text style={[styles.label, { color: c.muted }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={setValue}
        secureTextEntry={r.kind !== "note"}
        multiline={r.kind === "note"}
        autoCapitalize="none"
        autoCorrect={false}
        textContentType={r.kind === "login" ? "password" : "none"}
        style={[field, r.kind === "note" && styles.note]}
      />
      <Text style={[styles.hint, { color: c.muted }]}>Saved straight to your vault. {who} only ever sees its name.</Text>
      <View style={styles.row}>
        <Btn label="Decline" c={c} disabled={busy} onPress={() => void answer("declined")} />
        <Btn label="Save to vault" main c={c} disabled={busy || !value} onPress={() => void answer("fulfilled")} />
      </View>
    </Card>
  );
}

/** A step only a person may do: Can't do it, or Take over its screen (the live view, PLAN 160g2). */
export function HandoverCard({ approval, bot, onTakeOver }: { approval: ApprovalDTO; bot: BotDTO; onTakeOver?: (a: ApprovalDTO) => void }) {
  const c = useColors();
  const [busy, setBusy] = useState(false);
  const screen =
    approval.input.screen === "desktop" ? "on its computer's desktop" : `in its browser${approval.site ? ` on ${approval.site}` : ""}`;
  const cannot = async () => {
    setBusy(true);
    try {
      await api.patch(`/api/approvals/${approval.id}`, { decision: "deny" });
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Card
      label={`${bot.name} hands over to you`}
      title={approval.title ?? ""}
      sub={`${bot.name} needs a person for this, ${screen}`}
      chip="Your turn"
    >
      <View style={styles.row}>
        <Btn label="Can't do it" c={c} disabled={busy} onPress={() => void cannot()} />
        <Btn label="Take over" main c={c} disabled={busy || !onTakeOver} onPress={() => onTakeOver?.(approval)} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  // In the light theme a card is white with an edge, as the boards' are.
  card: { alignSelf: "stretch", borderRadius: 18, borderWidth: 1, padding: 13, gap: 10 },
  top: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  words: { flex: 1, gap: 3 },
  title: { fontFamily: FONT.semibold, fontSize: 15, lineHeight: 20 },
  sub: { fontFamily: FONT.regular, fontSize: 13.5, lineHeight: 19 },
  chip: { height: 22, paddingHorizontal: 8, borderRadius: 11, justifyContent: "center" },
  chipText: { fontFamily: FONT.semibold, fontSize: 12 },
  code: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, gap: 4, overflow: "hidden" },
  codeText: { fontFamily: MONO, fontSize: 13, lineHeight: 19 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  btn: { flex: 1, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  btnText: { fontFamily: FONT.semibold, fontSize: 14.5 },
  // Its side padding stays: equal shares count from inside it, and a button without it was 12 narrower.
  split: { flexDirection: "row" },
  splitWord: { flexGrow: 1, height: 40, alignItems: "flex-end", justifyContent: "center" },
  splitRest: { flexGrow: 1, flexBasis: 0, height: 40 },
  label: { fontFamily: FONT.regular, fontSize: 13.5 },
  field: { minHeight: 44, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, fontFamily: FONT.regular, fontSize: 15 },
  note: { minHeight: 80, paddingTop: 10, textAlignVertical: "top" },
  hint: { fontFamily: FONT.regular, fontSize: 12.5, lineHeight: 17 },
});
