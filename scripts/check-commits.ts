// Checks commit messages: a subject of at most 72 characters, a blank line
// after it, and body lines of at most 72 characters (a line that is only a
// URL may be longer). No AI attribution markers.
//
//   bun scripts/check-commits.ts <git range>     for example origin/main..HEAD
//   bun scripts/check-commits.ts --file <path>   one message (commit-msg hook)

export const MAX_LINE = 72;

export function checkMessage(message: string): string[] {
  const lines = message.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  const problems: string[] = [];
  const subject = lines[0] ?? "";
  if (!subject.trim()) problems.push("the subject is empty");
  if (subject.length > MAX_LINE) problems.push(`the subject has ${subject.length} characters (at most ${MAX_LINE})`);
  if (lines.length > 1 && lines[1] !== "") problems.push("the subject must be followed by a blank line");
  lines.slice(2).forEach((line, i) => {
    if (line.length > MAX_LINE && !/^\s*\S+:\/\/\S+$/.test(line)) {
      problems.push(`line ${i + 3} has ${line.length} characters (at most ${MAX_LINE})`);
    }
  });
  if (/co-authored-by:\s*claude|generated with \[?claude code/i.test(message)) problems.push("it contains an AI attribution marker");
  return problems;
}

async function git(args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "inherit" });
  const out = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) throw new Error(`git ${args.join(" ")} failed`);
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let failed = false;
  if (args[0] === "--file") {
    const problems = checkMessage(await Bun.file(args[1]).text());
    for (const p of problems) console.error(`commit message: ${p}`);
    failed = problems.length > 0;
  } else {
    const range = args[0] ?? "HEAD~1..HEAD";
    const shas = (await git(["rev-list", "--no-merges", range])).split("\n").filter(Boolean);
    for (const sha of shas) {
      const problems = checkMessage(await git(["log", "-1", "--format=%B", sha]));
      for (const p of problems) console.error(`${sha.slice(0, 7)}: ${p}`);
      failed ||= problems.length > 0;
    }
    if (!failed) console.log(`${shas.length} commit message(s) OK`);
  }
  process.exit(failed ? 1 : 0);
}
