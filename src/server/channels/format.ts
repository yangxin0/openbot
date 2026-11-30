// Turns the model's Markdown into what each service shows: Telegram HTML and
// Slack mrkdwn, escaping everything else, and plain text for email.

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Inline Markdown (code, bold, italic, links) in text that has no code blocks. */
function inlineHtml(text: string): string {
  const out: string[] = [];
  // Split out inline code first: nothing inside it is formatted.
  for (const [i, part] of text.split(/(`[^`\n]+`)/).entries()) {
    if (i % 2 === 1) {
      out.push(`<code>${escapeHtml(part.slice(1, -1))}</code>`);
      continue;
    }
    let s = escapeHtml(part);
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => `<a href="${url.replace(/"/g, "&quot;")}">${label}</a>`);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<i>$2</i>");
    s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, "$1<i>$2</i>");
    s = s.replace(/^#{1,6} +(.+)$/gm, "<b>$1</b>");
    out.push(s);
  }
  return out.join("");
}

/** Markdown to the HTML subset Telegram accepts (b, i, code, pre, a). */
export function telegramHtml(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```)/)
    .map((part, i) => {
      if (i % 2 === 1) {
        const body = part.slice(3, -3).replace(/^[\w+-]*\n/, "");
        return `<pre>${escapeHtml(body.replace(/\n$/, ""))}</pre>`;
      }
      return inlineHtml(part);
    })
    .join("");
}

const escapeSlack = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Markdown to Slack mrkdwn (*bold*, _italic_, `code`, ```blocks```, <url|label>). */
export function slackMrkdwn(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```)/)
    .map((part, i) => {
      if (i % 2 === 1) return `\`\`\`${escapeSlack(part.slice(3, -3).replace(/^[\w+-]*\n/, ""))}\`\`\``;
      return part
        .split(/(`[^`\n]+`)/)
        .map((p, j) => {
          if (j % 2 === 1) return escapeSlack(p);
          let s = escapeSlack(p);
          s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "<$2|$1>");
          s = s.replace(/\*\*([^*\n]+)\*\*/g, "*$1*");
          s = s.replace(/^#{1,6} +(.+)$/gm, "*$1*");
          return s;
        })
        .join("");
    })
    .join("");
}

/** Markdown to readable plain text (email): links keep their address, markers go. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\w+-]*\n?([\s\S]*?)```/g, "$1")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/^#{1,6} +/gm, "");
}
