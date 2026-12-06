// A stand-in for Moonlight Web in tests (test/screen-stream.test.ts): it writes and reads the
// same settings file and answers the same requests as the real one, and writes down what it
// was asked (`fake-asked.json` beside its data) so a test can read it. It sends no video.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const config = args[args.indexOf("-c") + 1] as string;
if (args.includes("generate")) {
  writeFileSync(
    config,
    JSON.stringify({
      data_storage: { type: "json", path: "server/data.json" },
      webrtc: {
        ice_servers: [{ urls: ["stun:stun.example.invalid:19302"], username: "", credential: "" }],
        ice_server_script: null,
        port_range: null,
        nat_1to1: null,
        include_loopback_candidates: true,
      },
      web_server: { bind_address: "0.0.0.0:8080", certificate: null, url_path_prefix: "", first_login_create_admin: true },
      moonlight: { default_http_port: 47989, pair_device_name: "roth" },
      log: { level_filter: "INFO" },
    }),
  );
  process.exit(0);
}
if (process.env.FAKE_MOONLIGHT === "exit") process.exit(5);

const c = JSON.parse(readFileSync(config, "utf8"));
const asked = join(dirname(c.data_storage.path), "fake-asked.json");
const note = (what: object) => appendFileSync(asked, `${JSON.stringify(what)}\n`);
note({ started: true, config: c });
const [hostname, port] = (c.web_server.bind_address as string).split(":");
let account: { name: string; password: string } | null = null;
let session = "";
let paired = false;
let sunshine = "";
let streams = 0;
const signedIn = (req: Request) => session !== "" && (req.headers.get("cookie") ?? "").includes(`mlSession=${session}`);

Bun.serve({
  port: Number(port),
  hostname,
  fetch: async (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path === "/api/login" && req.method === "POST") {
      const body = (await req.json()) as { name: string; password: string };
      account ??= body;
      if (account.name !== body.name || account.password !== body.password) return new Response("", { status: 401 });
      session = crypto.randomUUID();
      return new Response("", { headers: { "set-cookie": `mlSession=${session}; HttpOnly; Path=/` } });
    }
    if (!signedIn(req)) return new Response("", { status: 401 });
    if (path === "/api/authenticate") return new Response("");
    if (path === "/api/host" && req.method === "POST") {
      const body = (await req.json()) as { address: string; http_port: number };
      sunshine = `http://${body.address}:${body.http_port}`;
      if (
        !(await fetch(`${sunshine}/serverinfo`).then(
          (r) => r.ok,
          () => false,
        ))
      )
        return new Response("", { status: 404 });
      return Response.json({ host: { host_id: 4242, paired: "NotPaired", address: body.address, http_port: body.http_port } });
    }
    if (path === "/api/pair" && req.method === "POST") {
      const pin = "1234";
      const stream = new ReadableStream({
        async start(out) {
          out.enqueue(new TextEncoder().encode(`${JSON.stringify({ Pin: pin })}\n`));
          const ok = await fetch(`${sunshine}/fake/pair?name=${c.moonlight.pair_device_name}&pin=${pin}`).then(
            (r) => r.ok,
            () => false,
          );
          paired = ok;
          out.enqueue(new TextEncoder().encode(JSON.stringify(ok ? { Paired: { host_id: 4242, paired: "Paired" } } : { PairError: true })));
          out.close();
        },
      });
      return new Response(stream);
    }
    if (path === "/api/apps")
      return paired
        ? Response.json({ apps: [{ app_id: 77, title: "Desktop", is_hdr_supported: false }] })
        : new Response("", { status: 403 });
    if (path === "/api/host/stream/webrtc" && req.method === "POST") {
      const sdp = await req.text();
      if (process.env.FAKE_MOONLIGHT === "refuse") return new Response("no stream today", { status: 500 });
      if (req.headers.get("content-type") !== "application/sdp") return new Response("", { status: 415 });
      const options = Object.fromEntries([...sdp.matchAll(/^a=x-moonlight-([a-z-]+):(.*)$/gm)].map((m) => [m[1], (m[2] ?? "").trim()]));
      // The real one asks its script for the relay's names when a stream is asked for.
      const script = c.webrtc.ice_server_script ? Bun.spawnSync([c.webrtc.ice_server_script]) : null;
      const n = ++streams;
      note({
        stream: n,
        options,
        optionsBeforeMedia: sdp.indexOf("a=x-moonlight") < sdp.search(/^m=/m),
        ice: script ? JSON.parse(script.stdout.toString()) : null,
      });
      return new Response(`answer to stream ${n}`, {
        status: 201,
        headers: { "content-type": "application/sdp", location: `/api/host/stream/webrtc/${n}` },
      });
    }
    const one = /^\/api\/host\/stream\/webrtc\/(\d+)$/.exec(path);
    if (one && req.method === "DELETE") {
      note({ ended: Number(one[1]) });
      return new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  },
});
process.on("SIGTERM", () => process.exit(0));
