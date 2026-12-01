// The chat's Markdown: tables become tables, and nothing becomes raw HTML.

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../src/web/markdown.tsx";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe("markdown", () => {
  test("a table with a separator row becomes a table, with alignment and inline formatting", () => {
    const out = html("Accounts:\n\n| ID | Status | Used |\n|---|:---:|---:|\n| #23 | **Paused** | 65% |\n| #45 | Active | 60% |\n\nDone.");
    expect(out).toContain('<div class="md-table"><table>');
    expect(out).toContain("<th>ID</th>");
    expect(out).toContain('<td style="text-align:center"><strong>Paused</strong></td>');
    expect(out).toContain('<td style="text-align:right">65%</td>');
    expect(out).toContain("<p>Done.</p>");
    expect(out).not.toContain("**");
  });

  test("a table right after a line of text still starts a table; escaped pipes stay in the cell", () => {
    const out = html("Here:\n| a | b |\n| --- | --- |\n| x \\| y | z |");
    expect(out).toContain("<p>Here:</p>");
    expect(out).toContain("<td>x | y</td>");
  });

  test("pipes without a separator row stay preformatted, and HTML is shown as text", () => {
    expect(html("| a | b |\n| c | d |")).toContain("<pre");
    expect(html("<script>alert(1)</script>")).toContain("&lt;script&gt;");
  });
});
