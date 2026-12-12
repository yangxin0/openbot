// Markdown drawn as React elements (src/client/markdown.ts parses it, never as raw HTML).

import type { ReactNode } from "react";
import { parseBlocks, type Span, spans } from "../client/markdown.ts";

function draw(parts: Span[], keyBase: string): ReactNode[] {
  return parts.map((p, n) => {
    const key = `${keyBase}-${n}`;
    switch (p.kind) {
      case "text":
        return p.text;
      case "code":
        return <code key={key}>{p.text}</code>;
      case "strong":
        return <strong key={key}>{draw(p.spans, key)}</strong>;
      case "em":
        return <em key={key}>{draw(p.spans, key)}</em>;
      case "link":
        return (
          <a key={key} href={p.href} target="_blank" rel="noreferrer noopener">
            {p.text}
          </a>
        );
      default:
        return null;
    }
  });
}

const inline = (text: string, keyBase: string): ReactNode[] => draw(spans(text), keyBase);

function withBreaks(text: string, key: string): ReactNode[] {
  return text
    .split("\n")
    .flatMap((line, i) => (i === 0 ? inline(line, `${key}-${i}`) : [<br key={`${key}-br${i}`} />, ...inline(line, `${key}-${i}`)]));
}

export function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className="md">
      {blocks.map((b, i) => {
        const key = String(i);
        switch (b.kind) {
          case "p":
            return <p key={key}>{withBreaks(b.text, key)}</p>;
          case "h": {
            const Tag = `h${Math.min(6, b.level + 2)}` as "h3";
            return <Tag key={key}>{inline(b.text, key)}</Tag>;
          }
          case "code":
            return (
              <pre key={key} className={b.lang === "table" ? "table" : undefined}>
                <code>{b.text}</code>
              </pre>
            );
          case "ul":
            return (
              <ul key={key}>
                {b.items.map((it, j) => (
                  <li key={`${key}-${j}`}>{inline(it, `${key}-${j}`)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={key}>
                {b.items.map((it, j) => (
                  <li key={`${key}-${j}`}>{inline(it, `${key}-${j}`)}</li>
                ))}
              </ol>
            );
          case "quote":
            return <blockquote key={key}>{withBreaks(b.text, key)}</blockquote>;
          case "table":
            return (
              <div key={key} className="md-table">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((h, j) => (
                        <th key={`${key}-h${j}`} style={b.align[j] ? { textAlign: b.align[j] ?? undefined } : undefined}>
                          {inline(h, `${key}-h${j}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={`${key}-r${r}`}>
                        {row.map((c, j) => (
                          <td key={`${key}-${r}-${j}`} style={b.align[j] ? { textAlign: b.align[j] ?? undefined } : undefined}>
                            {inline(c, `${key}-${r}-${j}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "hr":
            return <hr key={key} />;
          default:
            return null;
        }
      })}
    </div>
  );
}
