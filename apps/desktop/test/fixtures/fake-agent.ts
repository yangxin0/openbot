// A stand-in for openbot-computer: "join" saves settings, "run" says it
// connected and then stays, crashes once, or exits as removed (FAKE_AGENT).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const home = args[args.indexOf("--home") + 1];
const mode = process.env.FAKE_AGENT ?? "stay";

if (args[0] === "join") {
  if (args[2] === "bad-code") {
    console.error("The server refused to join: That pairing code is not valid.");
    process.exit(1);
  }
  writeFileSync(join(home, "computer.json"), JSON.stringify({ server: args[1], name: args[args.indexOf("--name") + 1] }));
  console.log("Joined.");
  process.exit(0);
}

if (args[0] === "run") {
  const { server, name } = JSON.parse(readFileSync(join(home, "computer.json"), "utf8"));
  const runs = join(home, "runs");
  const n = existsSync(runs) ? Number(readFileSync(runs, "utf8")) + 1 : 1;
  writeFileSync(runs, String(n));
  console.log(`2026-11-30T00:00:00.000Z Connected to ${server} as "${name}".`);
  if (mode === "crash" && n === 1) setTimeout(() => process.exit(1), 100);
  else if (mode === "removed") setTimeout(() => process.exit(3), 100);
  else {
    process.on("SIGTERM", () => process.exit(0));
    setInterval(() => {}, 1000);
  }
}
