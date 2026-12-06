// A stand-in for Sunshine in tests (test/screen-stream.test.ts): it takes Sunshine's settings
// file and answers what OpenBot asks of the real one, and captures nothing. A pairing waits
// here until its number is confirmed through the local page, as with the real program.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [conf, flag, user, password] = process.argv.slice(2);
if (!conf) process.exit(2);
const settings = Object.fromEntries(
  (existsSync(conf) ? readFileSync(conf, "utf8") : "")
    .split("\n")
    .filter((l) => l.includes("="))
    .map((l) => l.split("=").map((s) => s.trim()) as [string, string]),
);
const dir = dirname(conf);
const credsFile = join(dir, "fake-creds.json");
if (flag === "--creds") {
  writeFileSync(credsFile, JSON.stringify({ user, password }));
  process.exit(0);
}
if (process.env.FAKE_SUNSHINE === "exit") process.exit(3);
if (process.env.FAKE_SUNSHINE === "silent") await new Promise(() => {});

const port = Number(settings.port);
const host = settings.bind_address ?? "0.0.0.0";
const creds = JSON.parse(readFileSync(credsFile, "utf8")) as { user: string; password: string };
interface Pending {
  id: string;
  name: string;
  pin: string;
  done: (ok: boolean) => void;
}
const pending: Pending[] = [];
const hex = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

// What Moonlight Web asks: is it there, and may I pair.
Bun.serve({
  port,
  hostname: host,
  fetch: async (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/serverinfo") return new Response('<root status_code="200"/>');
    if (url.pathname === "/fake/pair") {
      const ok = await new Promise<boolean>((done) =>
        pending.push({ id: hex(), name: url.searchParams.get("name") ?? "", pin: url.searchParams.get("pin") ?? "", done }),
      );
      return new Response(ok ? "paired" : "refused", { status: ok ? 200 : 403 });
    }
    return new Response("not found", { status: 404 });
  },
});

// Its local page, with a certificate it made itself, where a pairing's number is confirmed.
const tls = join(dir, "fake-tls");
const made = Bun.spawnSync(
  [
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    `${tls}.key`,
    "-out",
    `${tls}.crt`,
    "-days",
    "2",
    "-subj",
    "/CN=127.0.0.1",
  ],
  { stdout: "ignore", stderr: "ignore" },
);
if (made.exitCode !== 0) process.exit(4);
Bun.serve({
  port: port + 1,
  hostname: host,
  tls: { key: Bun.file(`${tls}.key`), cert: Bun.file(`${tls}.crt`) },
  fetch: async (req) => {
    if (req.headers.get("authorization") !== `Basic ${btoa(`${creds.user}:${creds.password}`)}`)
      return new Response("unauthorized", { status: 401 });
    if (new URL(req.url).pathname !== "/api/pin") return new Response("not found", { status: 404 });
    if (req.method === "GET") return Response.json({ pairings: pending.map((p) => ({ id: p.id, name: p.name, address: "127.0.0.1" })) });
    const body = (await req.json().catch(() => ({}))) as { pin?: string; name?: string; pairing_id?: string };
    const at = pending.findIndex((p) => p.id === body.pairing_id);
    const found = pending[at];
    if (!found)
      return Response.json({ error: "pairing_id must contain exactly 32 hexadecimal characters", status: false }, { status: 400 });
    pending.splice(at, 1);
    found.done(found.pin === body.pin);
    return Response.json({ status: found.pin === body.pin });
  },
});
// The real one takes about two seconds to end; a test can ask for some of that.
process.on("SIGTERM", () => setTimeout(() => process.exit(0), Number(process.env.FAKE_SUNSHINE_ENDS_AFTER ?? 0)));
