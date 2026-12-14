// The computer's one persistent WebSocket to the server: heartbeat, tool
// calls, and reconnect with backoff.

import { mapNote } from "../shared/desktop.ts";
import { resultPictureTypeOf } from "../shared/pictures.ts";
import {
  type ComputerCapabilities,
  type ComputerInfo,
  type ComputerToServer,
  HEARTBEAT_INTERVAL_SECONDS,
  HEARTBEAT_TIMEOUT_SECONDS,
  mapBrowserState,
  PICTURE_UPLOAD_MAX_BYTES,
  PROTOCOL_VERSION,
  parseJson,
  type SentResultContent,
  type ServerToComputer,
  type StreamOfferMessage,
  type ToolResultContent,
} from "../shared/protocol.ts";
import { Redactor } from "../shared/redact.ts";
import { relayIce } from "../shared/relay-ice.ts";
import type { AcpManager } from "./acp.ts";
import type { BrowserManager } from "./browser.ts";
import type { ComputerConfig } from "./config.ts";
import type { CuaDriver } from "./cua.ts";
import { NOT_STARTED, NoVideo, type ScreenVideo } from "./screen-video.ts";
import { runTool, type ToolOutcome } from "./tools.ts";
import { ViewManager } from "./view.ts";
import { WayChecks } from "./way-check.ts";

export type Log = (line: string) => void;

/** Close codes after which reconnecting cannot help. */
const FATAL_CLOSE: Record<number, string> = {
  4001: "This computer was removed from OpenBot. Run join again with a new pairing code.",
  4002: "The server speaks a different protocol version. Update the OpenBot computer agent.",
};

export class Connection {
  private ws: WebSocket | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private lastHeard = 0;
  private attempt = 0;
  private stopped = false;
  private running = new Map<string, AbortController>();
  private approvals = new Map<string, (r: { allow: boolean; scope: "once" | "run" | "always" }) => void>();
  private approvalSeq = 0;
  acp: AcpManager | undefined;
  private browserNow: BrowserManager | undefined;
  /** Apps on this desktop for bots (Cua Driver); none while it is not running here. */
  cua: CuaDriver | null = null;
  /** Live views of bots' browsers, while the server asks for them. */
  readonly views = new ViewManager(
    (msg) => this.send(msg),
    () => this.browser,
    (line) => this.log(line),
  );
  /** This desktop as video for its owner's views; missing where the programs that make it are not. */
  screen: ScreenVideo | undefined;
  /** Checks whether a device of the owner's has a direct way here. */
  readonly ways = new WayChecks({ log: (line) => this.log(line) });
  /** The server asks to look again at what this computer can do (one agent, when named). */
  onCheck: ((agent?: string) => Promise<void>) | null = null;
  private onFatal: (reason: string) => void;

  constructor(
    private config: ComputerConfig,
    private info: ComputerInfo,
    private capabilities: ComputerCapabilities,
    private log: Log,
    onFatal: (reason: string) => void,
  ) {
    this.onFatal = onFatal;
  }

  get browser(): BrowserManager | undefined {
    return this.browserNow;
  }

  /** The browsers of this computer's bots; the server hears which tabs they have open. */
  set browser(b: BrowserManager | undefined) {
    if (this.browserNow) this.browserNow.onTabs = null;
    this.browserNow = b;
    if (b) b.onTabs = (botId, tabs) => this.send({ t: "browser.tabs", botId, tabs });
  }

  /** Tells the server when what this computer can do has changed. */
  updateCapabilities(capabilities: ComputerCapabilities) {
    if (JSON.stringify(capabilities) === JSON.stringify(this.capabilities)) return;
    this.capabilities = capabilities;
    this.send({ t: "capabilities", capabilities });
    this.log("Capabilities changed; told the server.");
  }

  start() {
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.views.stopAll();
    this.ways.stopAll();
    void this.screen?.stopAll();
    for (const c of this.running.values()) c.abort();
    this.clearHeartbeat();
    this.ws?.close(1000, "agent stopping");
  }

  private connect() {
    if (this.stopped) return;
    const url = `${this.config.server.replace(/^http/, "ws")}/api/computer/ws`;
    // Bun's WebSocket accepts headers, which keeps the token out of URLs and logs.
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${this.config.token}` } } as unknown as string[]);
    this.ws = ws;

    ws.onopen = () => {
      this.lastHeard = Date.now();
      this.send({ t: "hello", protocol: PROTOCOL_VERSION, info: this.info, capabilities: this.capabilities });
      this.clearHeartbeat();
      this.heartbeat = setInterval(() => {
        if (Date.now() - this.lastHeard > HEARTBEAT_TIMEOUT_SECONDS * 1000) {
          this.log("No reply from the server; reconnecting.");
          ws.close(4003, "heartbeat timeout");
          return;
        }
        this.send({ t: "ping" });
      }, HEARTBEAT_INTERVAL_SECONDS * 1000);
    };

    ws.onmessage = (ev) => {
      this.lastHeard = Date.now();
      const msg = parseJson<ServerToComputer>(typeof ev.data === "string" ? ev.data : new Uint8Array(ev.data as ArrayBuffer));
      if (msg) this.handle(msg);
    };

    ws.onclose = (ev) => {
      // Nobody can watch without the server, or be in control.
      this.views.stopAll();
      void this.screen?.stopAll();
      for (const b of this.browser?.allTabs() ?? []) this.browser?.control(b.botId, false);
      if (this.ws !== ws) return;
      this.clearHeartbeat();
      // Running tools keep going only while their result can be delivered.
      for (const c of this.running.values()) c.abort();
      this.running.clear();
      if (this.stopped) return;
      const fatal = FATAL_CLOSE[ev.code];
      if (fatal) {
        this.stopped = true;
        this.onFatal(fatal);
        return;
      }
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt, 5)) * (0.7 + Math.random() * 0.6);
      this.attempt++;
      this.log(`Disconnected (${ev.code}${ev.reason ? `: ${ev.reason}` : ""}); retrying in ${Math.round(delay / 1000)} s.`);
      setTimeout(() => this.connect(), delay);
    };

    ws.onerror = () => {
      // onclose follows and handles the retry.
    };
  }

  /** The video of this desktop stopped by itself: the server hears which views lost it. */
  streamsEnded(ids: string[], reason: string) {
    for (const id of ids) this.send({ t: "stream.ended", id, reason, again: true });
  }

  /** A view asks for video: of a bot's browser (made in that browser), or of this desktop. The answer, or why there is none. */
  private async streamOffer(msg: StreamOfferMessage) {
    const id = String(msg.id);
    // The relay is on the host this computer reaches the server at.
    if (msg.view !== undefined) return this.views.offer(msg, relayIce(new URL(this.config.server).hostname, msg.relay ?? null));
    const desktop = this.capabilities.desktop;
    try {
      if (!this.screen || !desktop?.screen) throw new NoVideo("This computer cannot show its desktop as video.", false);
      if (typeof msg.sdp !== "string" || msg.sdp.length > 100_000)
        throw new NoVideo("The view asked in a way this computer does not understand.", false);
      // The relay is on the host this computer reaches the server at.
      const ice = relayIce(new URL(this.config.server).hostname, msg.relay ?? null);
      const sdp = await this.screen.offer(id, msg.sdp, ice);
      this.send({ t: "stream.answer", id, sdp });
    } catch (err) {
      // A view is told words for people and whether asking again helps (`NoVideo`), never a fault's own words: those
      // are for this log. One that stopped by itself starts again when asked: the view hears that, and asks.
      const no = err instanceof NoVideo ? err : new NoVideo(NOT_STARTED, true);
      if (no !== err) this.log(`desktop video: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      this.log(`desktop video: ${no.message}`);
      this.send({ t: "stream.ended", id, reason: no.message, ...(no.again ? { again: true } : {}) });
    }
  }

  private handle(msg: ServerToComputer) {
    switch (msg.t) {
      case "welcome":
        this.attempt = 0;
        this.log(`Connected to ${this.config.server} as "${msg.name}".`);
        // The server knows nothing of the browsers that are open (it, or the connection, is new).
        for (const b of this.browser?.allTabs() ?? []) this.send({ t: "browser.tabs", botId: b.botId, tabs: b.tabs });
        return;
      case "pong":
        return;
      case "tool.cancel":
        this.running.get(msg.id)?.abort();
        return;
      case "check":
        void this.onCheck?.(typeof msg.agent === "string" ? msg.agent : undefined).catch((err) => this.log(`check: ${err}`));
        return;
      case "stream.offer":
        void this.streamOffer(msg);
        return;
      case "stream.end":
        this.views.endVideo(String(msg.id));
        void this.screen?.end(String(msg.id));
        return;
      case "way.check":
        void this.ways
          .answer(
            String(msg.id),
            String(msg.sdp),
            msg.seenBy ? { host: new URL(this.config.server).hostname, port: Number(msg.seenBy.port) } : null,
          )
          .then(
            (sdp) => this.send({ t: "way.answer", id: msg.id, sdp }),
            (err) => this.send({ t: "way.failed", id: msg.id, reason: (err instanceof Error ? err.message : String(err)).slice(0, 300) }),
          );
        return;
      case "stream.view":
        this.views.point(String(msg.id), String(msg.view));
        return;
      case "stream.control":
        // A bot's browser or this desktop: each knows its own viewers.
        this.views.control(String(msg.id), msg.on === true);
        this.screen?.control(String(msg.id), msg.on === true);
        return;
      case "view.start":
        this.views.start(msg);
        return;
      case "view.stop":
        this.views.stop(msg.id);
        return;
      case "view.tab":
        void this.views.tab(msg);
        return;
      case "browser.control":
        this.browser?.control(msg.botId, msg.on === true);
        return;
      case "view.dialog":
        this.views.dialog(msg);
        return;
      case "approval.response": {
        const resolve = this.approvals.get(msg.id);
        this.approvals.delete(msg.id);
        resolve?.({ allow: Boolean(msg.allow), scope: msg.scope ?? "once" });
        return;
      }
      case "tool.call": {
        const abort = new AbortController();
        this.running.set(msg.id, abort);
        const redactor = new Redactor(Array.isArray(msg.redact) ? msg.redact : []);
        this.log(redactor.text(`[${msg.context.botName}] ${msg.tool}${describe(msg.input)}`));
        void runTool({
          tool: msg.tool,
          input: msg.input,
          context: msg.context,
          timeoutSeconds: msg.timeoutSeconds,
          site: typeof msg.site === "string" ? msg.site : undefined,
          signal: abort.signal,
          onOutput: (chunk) => {
            const text = redactor.push(chunk);
            if (text) this.send({ t: "tool.output", id: msg.id, chunk: text });
          },
          onSteps: (steps, reply) => {
            const hide = (t: string) => redactor.text(t);
            const clean = steps.map((st) => ({ ...st, title: hide(st.title) }));
            this.send({ t: "agent.steps", id: msg.id, steps: clean, reply: hide(reply) });
          },
          requestApproval: (req) => this.requestApproval(msg.id, req, abort.signal),
          acp: this.acp,
          browser: this.browser,
          cua: this.cua,
          upload: (file, signal) => this.uploadFile(msg.id, file, signal),
        }).then(async (result) => {
          const rest = redactor.flush();
          if (rest) this.send({ t: "tool.output", id: msg.id, chunk: rest });
          const clean = redactResult(redactor, result);
          // Still running while its pictures go: a cancel, or the end of the connection, ends their uploads too.
          const content = await this.sendPictures(clean.content, abort.signal);
          this.running.delete(msg.id);
          this.send({ t: "tool.result", id: msg.id, isError: clean.isError, content, meta: clean.meta });
        });
        return;
      }
    }
  }

  /**
   * A file a bot sends its user (send_files), by its own upload for the call that sends it: never inside this
   * socket, as a picture goes. The server's id for it, which the result names.
   */
  private async uploadFile(callId: string, file: { name: string; bytes: Uint8Array }, signal: AbortSignal): Promise<string> {
    const res = await fetch(`${this.config.server}/api/computer/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.config.token}`,
        "content-type": "application/octet-stream",
        "x-call-id": callId,
        "x-file-name": encodeURIComponent(file.name),
      },
      body: new Uint8Array(file.bytes),
      signal,
      proxy: false as never,
    });
    const answer = (await res.json().catch(() => null)) as { id?: unknown; error?: unknown } | null;
    if (!res.ok || typeof answer?.id !== "string") {
      throw new Error(typeof answer?.error === "string" ? answer.error : `the server answered ${res.status}`);
    }
    return answer.id;
  }

  /**
   * Sends each picture of a result by its own upload, and the result names it: inside this socket a big
   * one held the heartbeats behind it, and the server dropped the computer (PLAN 158: a 1.1 MB screenshot
   * on a link of 36 KB a second). Direct, as the socket goes (Bun's fetch would take a proxy from the
   * environment, its WebSocket does not).
   */
  private async sendPictures(content: ToolResultContent[], signal: AbortSignal): Promise<SentResultContent[]> {
    const out: SentResultContent[] = [];
    for (const c of content) {
      if (c.type !== "image") {
        out.push(c);
        continue;
      }
      const bytes = Buffer.from(c.data, "base64");
      // Its bytes say what it is: a JPEG named .png is a JPEG.
      const type = resultPictureTypeOf(bytes);
      if (!type || bytes.length > PICTURE_UPLOAD_MAX_BYTES) {
        const why = type ? `${bytes.length} bytes, more than one upload takes` : "it is not a PNG, JPEG, GIF or WebP picture";
        out.push({ type: "text", text: `(A picture could not be sent to the server: ${why}.)` });
        continue;
      }
      try {
        const res = await fetch(`${this.config.server}/api/computer/pictures`, {
          method: "POST",
          headers: { authorization: `Bearer ${this.config.token}`, "content-type": type },
          body: bytes,
          signal,
          proxy: false as never,
        });
        const answer = (await res.json().catch(() => null)) as { id?: unknown; error?: unknown } | null;
        if (!res.ok || typeof answer?.id !== "string") {
          throw new Error(typeof answer?.error === "string" ? answer.error : `the server answered ${res.status}`);
        }
        out.push({ type: "image", mediaType: type, picture: answer.id });
      } catch (err) {
        const why = err instanceof Error ? err.message.replace(/\.$/, "") : String(err);
        out.push({ type: "text", text: `(A picture could not be sent to the server: ${why}.)` });
      }
    }
    return out;
  }

  /** Asks the server to show an approval card for a running tool call; denies if the call ends first. */
  private requestApproval(
    callId: string,
    req: { group: import("../shared/protocol.ts").ApprovalGroup; title: string; detail?: string; site?: string },
    signal: AbortSignal,
  ): Promise<{ allow: boolean; scope: "once" | "run" | "always" }> {
    const id = `apr${++this.approvalSeq}`;
    return new Promise((resolve) => {
      if (signal.aborted) return resolve({ allow: false, scope: "once" });
      this.approvals.set(id, resolve);
      signal.addEventListener(
        "abort",
        () => {
          if (this.approvals.delete(id)) resolve({ allow: false, scope: "once" });
        },
        { once: true },
      );
      this.send({ t: "approval.request", id, callId, ...req });
    });
  }

  private send(msg: ComputerToServer) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private clearHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }
}

/** The text parts of a result with vault values hidden. */
export function redactResult(redactor: Redactor, result: ToolOutcome): ToolOutcome {
  if (!redactor.active) return result;
  return {
    ...result,
    content: result.content.map((c) =>
      c.type === "text"
        ? { ...c, text: redactor.text(c.text) }
        : c.type === "browser_state"
          ? mapBrowserState(c, (s) => redactor.text(s))
          : c,
    ),
    meta: result.meta
      ? {
          ...result.meta,
          url: result.meta.url && redactor.text(result.meta.url),
          title: result.meta.title && redactor.text(result.meta.title),
          desktop: result.meta.desktop && mapNote(result.meta.desktop, (s) => redactor.text(s)),
        }
      : result.meta,
  };
}

function describe(input: Record<string, unknown>): string {
  const main = input.command ?? input.path;
  if (typeof main !== "string") return "";
  return `: ${main.length > 200 ? `${main.slice(0, 200)}…` : main}`;
}
