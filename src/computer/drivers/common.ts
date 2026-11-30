import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Runs a program and fails with its error output. */
export async function run(cmd: string[], opts: { stdin?: string; timeoutMs?: number } = {}): Promise<string> {
  const proc = Bun.spawn(cmd, {
    stdin: opts.stdin === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeoutMs ?? 30_000,
  });
  if (opts.stdin !== undefined && proc.stdin) {
    proc.stdin.write(opts.stdin);
    proc.stdin.end();
  }
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${cmd[0]} failed: ${err.trim() || out.trim() || `exit code ${code}`}`);
  return out;
}

export function tempPng(tag: string): string {
  return join(tmpdir(), `openbot-${tag}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`);
}

export async function readAndRemove(path: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } finally {
    await rm(path, { force: true });
  }
}

export async function remove(path: string) {
  await rm(path, { force: true });
}
