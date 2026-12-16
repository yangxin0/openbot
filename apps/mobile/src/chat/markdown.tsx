// Markdown in a chat on the phone: the blocks and spans the client parses (src/client/markdown.ts) drawn as
// native text. Tables and code scroll sideways in their bubble; links open in the system's browser.

import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { parseBlocks, type Span, spans } from "../../../../src/client/markdown.ts";
import { FONT, MONO, useColors } from "../theme.ts";

function Spans({ parts, link }: { parts: Span[]; link: string }) {
  return (
    <>
      {parts.map((p, i) => {
        const key = String(i);
        switch (p.kind) {
          case "text":
            return p.text;
          case "code":
            return (
              <Text key={key} style={styles.code}>
                {p.text}
              </Text>
            );
          case "strong":
            return (
              <Text key={key} style={styles.strong}>
                <Spans parts={p.spans} link={link} />
              </Text>
            );
          case "em":
            return (
              <Text key={key} style={styles.em}>
                <Spans parts={p.spans} link={link} />
              </Text>
            );
          case "link":
            return (
              <Text key={key} style={[styles.link, { color: link }]} accessibilityRole="link" onPress={() => void Linking.openURL(p.href)}>
                {p.text}
              </Text>
            );
          default:
            return null;
        }
      })}
    </>
  );
}

/** A line's text with its bold, italics, code and links. */
const Line = ({ text, link }: { text: string; link: string }) => <Spans parts={spans(text)} link={link} />;

export function Markdown({ text, color }: { text: string; color: string }) {
  const c = useColors();
  const base = [styles.text, { color }];
  return (
    <View style={styles.blocks}>
      {parseBlocks(text).map((b, i) => {
        const key = String(i);
        switch (b.kind) {
          case "p":
            return (
              <Text key={key} style={base}>
                {b.text.split("\n").map((line, j) => (
                  <Text key={String(j)}>
                    {j ? "\n" : ""}
                    <Line text={line} link={c.focus} />
                  </Text>
                ))}
              </Text>
            );
          case "h":
            return (
              <Text
                key={key}
                style={[base, styles.heading, { fontSize: b.level <= 1 ? 19 : b.level === 2 ? 18 : 17 }]}
                accessibilityRole="header"
              >
                <Line text={b.text} link={c.focus} />
              </Text>
            );
          case "code":
            return (
              <ScrollView
                key={key}
                horizontal
                style={[styles.codeBlock, { backgroundColor: c.main }]}
                showsHorizontalScrollIndicator={false}
              >
                <Text style={[styles.codeText, { color }]}>{b.text}</Text>
              </ScrollView>
            );
          case "ul":
          case "ol":
            return (
              <View key={key} style={styles.list}>
                {b.items.map((item, j) => (
                  <View key={String(j)} style={styles.listRow}>
                    <Text style={[base, styles.mark]}>{b.kind === "ul" ? "•" : `${j + 1}.`}</Text>
                    <Text style={[base, styles.listText]}>
                      <Line text={item} link={c.focus} />
                    </Text>
                  </View>
                ))}
              </View>
            );
          case "quote":
            return (
              <View key={key} style={[styles.quote, { borderLeftColor: c.line }]}>
                <Text style={[base, { color: c.muted }]}>
                  <Line text={b.text} link={c.focus} />
                </Text>
              </View>
            );
          case "table":
            return (
              <ScrollView key={key} horizontal showsHorizontalScrollIndicator={false} style={styles.table}>
                <View>
                  {[b.head, ...b.rows].map((row, r) => (
                    <View key={String(r)} style={[styles.tableRow, { borderBottomColor: c.line }]}>
                      {row.map((cell, j) => (
                        <Text
                          key={String(j)}
                          style={[
                            base,
                            styles.cell,
                            r === 0 && { color: c.muted, fontFamily: FONT.medium },
                            { textAlign: b.align[j] ?? "left" },
                          ]}
                        >
                          <Line text={cell} link={c.focus} />
                        </Text>
                      ))}
                    </View>
                  ))}
                </View>
              </ScrollView>
            );
          case "hr":
            return <View key={key} style={[styles.rule, { backgroundColor: c.line }]} />;
          default:
            return null;
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: 8 },
  // A message at 16 on a line of 24, as what you type in the composer.
  text: { fontFamily: FONT.regular, fontSize: 16, lineHeight: 24 },
  heading: { fontFamily: FONT.semibold },
  strong: { fontFamily: FONT.semibold },
  em: { fontStyle: "italic" },
  code: { fontFamily: MONO, fontSize: 14.5 },
  link: { textDecorationLine: "underline" },
  codeBlock: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  codeText: { fontFamily: MONO, fontSize: 13, lineHeight: 19 },
  list: { gap: 4 },
  listRow: { flexDirection: "row", gap: 8 },
  mark: { minWidth: 14 },
  // Its own width, shrinking when the bubble is full: with `flex: 1` it had none, a bubble took the width of its
  // other lines, and the list's height was measured at the full width but drawn in the narrow one (it ran out).
  listText: { flexShrink: 1 },
  quote: { borderLeftWidth: 3, paddingLeft: 10 },
  table: { marginTop: 2 },
  tableRow: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { minWidth: 72, maxWidth: 240, paddingVertical: 7, paddingRight: 16, fontSize: 15, lineHeight: 21 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
});
