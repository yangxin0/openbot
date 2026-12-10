// A stand-in for Cua Driver (src/computer/cua.ts) in tests: `serve` holds a socket and a pid file
// until it is ended; `mcp` answers MCP on stdin and stdout as Cua's relay does, with a few tools
// (some the agent must not offer) and a window of Calculator. Each start and each message it gets
// is written, as a line of JSON, to the file FAKE_CUA_LOG names. FAKE_CUA_AX=0: no Accessibility.
// FAKE_CUA_SERVE_DELAY: milliseconds before the daemon listens. As Cua's relay does, `mcp` ends when no
// daemon listens; it ends its output first and exits only a while later (GAP_MS), as a relay whose exit is
// seen late. A call of `scroll` with amount 666 ends the relay the same way, without an answer.

import { appendFileSync, closeSync, existsSync, unlinkSync, writeFileSync, writeSync } from "node:fs";

const GAP_MS = 1500;
/** Ends as a relay does: its output first, its exit a while later. */
const endRelay = (why: string) => {
  log({ ended: why });
  console.error(why);
  // The descriptor itself (the relay writes to it alone): Bun's process.stdout keeps it open until the exit.
  closeSync(1);
  setTimeout(() => process.exit(1), GAP_MS);
};

const log = (entry: unknown) => {
  if (process.env.FAKE_CUA_LOG) appendFileSync(process.env.FAKE_CUA_LOG, `${JSON.stringify(entry)}\n`);
};
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const cuaEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("CUA_")));
log({ start: argv[0], argv, env: cuaEnv, pid: process.pid });

if (argv[0] === "--version") {
  console.log("cua-driver 0.0.0-fake");
  process.exit(0);
}

if (argv[0] === "serve") {
  // One that dies by a signal as it starts.
  if (process.env.FAKE_CUA_SERVE_DIES === "1") process.kill(process.pid, "SIGKILL");
  const socket = flag("--socket") as string;
  const pidFile = flag("--pid-file");
  if (pidFile) writeFileSync(pidFile, String(process.pid));
  await Bun.sleep(Number(process.env.FAKE_CUA_SERVE_DELAY ?? 0));
  const server = Bun.listen({ unix: socket, socket: { data() {} } });
  const end = () => {
    server.stop(true);
    try {
      unlinkSync(socket);
    } catch {}
    process.exit(0);
  };
  process.on("SIGTERM", end);
  process.on("SIGINT", end);
  // As Cua does: with this flag it ends when its stdin closes (whoever started it ended).
  if (argv.includes("--parent-liveness-stdio")) {
    process.stdin.on("end", end);
    process.stdin.resume();
  }
  setInterval(() => {}, 1 << 30);
}

const target = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["window", "desktop"] },
    pid: { type: "integer" },
    window_id: { type: "integer" },
    display_id: { type: "string" },
  },
};
const TOOLS = [
  {
    name: "get_window_state",
    description: "Snapshot a window.",
    inputSchema: {
      type: "object",
      properties: {
        pid: { type: "integer" },
        window_id: { type: "integer" },
        query: { type: "string" },
        session: { type: "string" },
        screenshot_out_file: { type: "string" },
      },
      required: ["pid", "session"],
    },
    outputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
  },
  {
    name: "click",
    description: "Click a target pid.",
    inputSchema: {
      type: "object",
      properties: {
        element_token: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        target,
        scope: { type: "string" },
        debug_image_out: { type: "string" },
        session: { type: "string" },
      },
    },
  },
  {
    // As on Windows: paths to any program, beside the app's name.
    name: "launch_app",
    description: "Launch an app.",
    inputSchema: {
      type: "object",
      properties: {
        bundle_id: { type: "string" },
        name: { type: "string" },
        path: { type: "string" },
        launch_path: { type: "string" },
        urls: { type: "array" },
        additional_arguments: { type: "array" },
      },
    },
  },
  {
    name: "scroll",
    description: "Scroll.",
    inputSchema: { type: "object", properties: { amount: { type: "integer" }, pid: { type: "integer" } } },
  },
  {
    name: "run_steps",
    description: "Run steps.",
    inputSchema: { type: "object", properties: { steps: { type: "array" }, foreground_fallback: { type: "boolean" } } },
  },
  { name: "clipboard_read", description: "Read the clipboard.", inputSchema: { type: "object", properties: {} } },
  { name: "kill_app", description: "Kill an app.", inputSchema: { type: "object", properties: { pid: { type: "integer" } } } },
];

const TREE =
  '- [0] AXWindow "Calculator" [id=main actions=[raise]]\n    - AXStaticText = "0" (Edit field)\n    - [5] AXButton (7) [id=Seven actions=[press]]\n    - [8] AXButton (Multiply) [id=Multiply actions=[press]]\n    - [21] AXToolbar\n';
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

function answer(name: string, args: Record<string, any>) {
  if (name === "check_permissions")
    return { content: [{ type: "text", text: "ok" }], structuredContent: { accessibility: process.env.FAKE_CUA_AX !== "0" } };
  if (name === "get_window_state") {
    return {
      content: [
        { type: "image", mimeType: "image/png", data: PNG },
        { type: "text", text: `window_id=1 pid=42 snapshot_id=s00000001\n\n${TREE}` },
      ],
      structuredContent: { app_name: "Calculator", pid: 42, window_id: 1, snapshot_id: "s00000001", tree_markdown: TREE },
    };
  }
  if (name === "click") return { content: [{ type: "text", text: "Performed AXPress." }], structuredContent: { pid: 42 } };
  if (name === "run_steps") return { content: [{ type: "text", text: `Ran ${args.steps?.length ?? 0} steps.` }], structuredContent: {} };
  return { content: [{ type: "text", text: `${name} done` }], isError: false };
}

if (argv[0] === "mcp" && !existsSync(flag("--socket") as string)) {
  endRelay(`cua-driver-rs: no Cua Driver daemon listening on ${flag("--socket")}.`);
} else if (argv[0] === "mcp") {
  const send = (msg: unknown) => writeSync(1, `${JSON.stringify(msg)}\n`);
  let buf = "";
  process.stdin.on("data", (chunk: Buffer) => {
    buf += chunk.toString();
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      log({ heard: msg });
      if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { instructions: "Call verify_state and run_script." } });
      else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } });
      else if (msg.method === "tools/call") {
        const { name, arguments: args } = msg.params;
        // A call that never answers: for the time limit.
        if (name === "scroll" && args?.amount === 999) continue;
        // The relay dies during a call.
        if (name === "scroll" && args?.amount === 666) {
          endRelay("the relay died");
          return;
        }
        // The relay's own request first, with the same id: it is not the answer.
        if (name === "scroll" && args?.amount === 7) send({ jsonrpc: "2.0", id: msg.id, method: "sampling/createMessage", params: {} });
        send({ jsonrpc: "2.0", id: msg.id, result: answer(name, args ?? {}) });
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
