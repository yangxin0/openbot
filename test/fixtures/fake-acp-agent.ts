// A small ACP agent for tests. Each prompt: report a tool call, ask permission
// to write hello.txt, write it through the client, and answer. "slow" waits
// for a cancel; "crash" exits. Its argument says how it stands: "signed-out" or "signed-in" (it
// answers auth/status), "refuses" (it cannot say, and refuses a session), "broken" (it exits).

import * as acp from "@agentclientprotocol/sdk";

const sessions = new Map<string, { cwd: string; turns: number; cancel?: () => void }>();

const mode = process.argv[2] ?? "";
if (mode === "broken") {
  console.error("cannot find the fake model");
  process.exit(1);
}
const tells = mode === "signed-in" || mode === "signed-out";
let asked = 0;

const app = acp
  .agent({ name: "fake" })
  .onRequest("initialize", async () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentInfo: { name: "fake-agent", version: "1.0" },
    agentCapabilities: (tells ? { auth: { status: {} } } : {}) as never,
    authMethods: [
      { id: "web", name: "Web sign-in" },
      { id: "key", name: "API key", type: "env_var" } as never,
      { id: "term", name: "Terminal", type: "terminal", args: ["--login"] } as never,
    ],
  }))
  // Like the real agents: "unknown" while it still looks.
  .onRequest(
    "auth/status",
    (params: unknown) => params,
    async () => ({ state: asked++ === 0 ? "unknown" : mode === "signed-in" ? "authenticated" : "unauthenticated" }),
  )
  .onRequest("session/new", async ({ params }) => {
    if (mode === "refuses") throw new acp.RequestError(-32000, "Authentication required");
    const sessionId = `s${sessions.size + 1}`;
    sessions.set(sessionId, { cwd: params.cwd, turns: 0 });
    return { sessionId };
  })
  .onRequest("session/prompt", async ({ params, client }) => {
    const { sessionId } = params;
    const s = sessions.get(sessionId)!;
    s.turns++;
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
    const say = (t: string) =>
      client.notify("session/update", { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } } });
    await say(`Turn ${s.turns}: ${text}. `);
    if (text.includes("slow")) {
      await new Promise<void>((resolve) => {
        s.cancel = resolve;
      });
      return { stopReason: "cancelled" };
    }
    if (text.includes("crash")) process.exit(1);
    if (text.includes("escape")) {
      try {
        await client.request("fs/write_text_file", { sessionId, path: "/tmp/../etc/openbot-escape", content: "x" });
        await say("Escaped!");
      } catch {
        await say("Refused outside the folder.");
      }
      return { stopReason: "end_turn" };
    }
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Write hello.txt", kind: "edit", status: "pending" },
    });
    const perm = await client.request("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "t1", title: "Write hello.txt", kind: "edit", rawInput: { path: "hello.txt" } },
      options: [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "always", name: "Always allow", kind: "allow_always" },
        { optionId: "no", name: "Reject", kind: "reject_once" },
      ],
    });
    const chosen = perm.outcome.outcome === "selected" ? perm.outcome.optionId : "cancelled";
    const allowed = chosen === "yes" || chosen === "always";
    if (allowed)
      await client.request("fs/write_text_file", { sessionId, path: `${s.cwd}/hello.txt`, content: `hello from turn ${s.turns}` });
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: allowed ? "completed" : "failed" },
    });
    if (text.includes("diff")) {
      await client.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "t2",
          title: "Edit login.ts",
          kind: "edit",
          status: "completed",
          locations: [{ path: `${s.cwd}/src/login.ts` }],
          content: [{ type: "diff", path: `${s.cwd}/src/login.ts`, oldText: "a\nb\nc\n", newText: "a\nB\nc\nd\n" }],
        },
      });
      await client.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "tool_call", toolCallId: "t3", title: "Thinking", kind: "think", status: "completed" },
      });
    }
    await say(allowed ? `Wrote hello.txt (${chosen}).` : `Not allowed (${chosen}).`);
    return { stopReason: "end_turn" };
  })
  .onNotification("session/cancel", ({ params }) => sessions.get(params.sessionId)?.cancel?.());

const output = new WritableStream<Uint8Array>({
  write(chunk) {
    process.stdout.write(chunk);
  },
});
app.connect(acp.ndJsonStream(output, Bun.stdin.stream()));
