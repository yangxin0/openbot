// Tries the desktop's video with the real programs, on this computer, by hand:
//
//   bun scripts/stream-runtime.ts            (once: fetches the two programs)
//   bun scripts/try-screen-stream.ts         (free to choose its way)
//   bun scripts/try-screen-stream.ts --relay (through the server's relay only)
//   bun scripts/try-screen-stream.ts --view-tcp (the view reaches the relay over TCP only, as on a network without UDP)
//   bun scripts/try-screen-stream.ts --tcp   (both sides over TCP only: Moonlight Web v3.0.2 cannot, so no picture comes)
//
// It starts OpenBot's own starter (src/computer/screen-stream.ts) with Sunshine and Moonlight
// Web, a relay of its own, and a plain page in a hidden Chrome as the view, and prints
// numbers: how long until the first picture, pictures a second, the way taken. It takes no
// picture of the screen and sends no mouse or key. The tests use stand-ins for the two
// programs (test/screen-stream.test.ts); this is the check that the real ones still fit.

import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { findStreamPrograms, ScreenStream, streamMode } from "../src/computer/screen-stream.ts";
import { Relay } from "../src/server/relay.ts";
import { relayIce } from "../src/shared/relay-ice.ts";

const tcpOnly = process.argv.includes("--tcp");
const viewTcp = process.argv.includes("--view-tcp");
const relayOnly = tcpOnly || viewTcp || process.argv.includes("--relay");
const size = /^(\d+)x(\d+)$/.exec(process.argv.find((a) => /^\d+x\d+$/.test(a)) ?? "");
const runtime =
  process.env.OPENBOT_STREAM_RUNTIME ?? join(import.meta.dir, "..", "dist", "stream-runtime", `${process.platform}-${process.arch}`);
const programs = findStreamPrograms({ OPENBOT_STREAM_RUNTIME: runtime }, process.platform, process.execPath);
const chrome = detectBrowser(null, realEnv());
if (!programs) throw new Error(`The two programs are not in ${runtime}. Run: bun scripts/stream-runtime.ts`);
if (!chrome) throw new Error("This check needs Chrome for its view.");

const own =
  Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? "127.0.0.1";
const relay = new Relay();
const port = tcpOnly ? 0 : await relay.start(0, "0.0.0.0");
const tcpPort = relay.listenTcp(0, "0.0.0.0");
// What each side is told, as the server tells it: the relay's two ports, and a name of its own.
const side = () => relayIce(own, { port, tcpPort, ...relay.grant("view") });
const home = mkdtempSync(join(tmpdir(), "openbot-try-stream-"));
const stream = new ScreenStream(programs, home, (line) => console.log(line), { onEnded: (_ids, why) => console.log(why) });
const mode = size ? { width: Number(size[1]), height: Number(size[2]), fps: 60, kbps: 10_000 } : streamMode({ width: 1920, height: 1080 });

const browser = await chromium.launch({
  executablePath: chrome.executable,
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required", "--allow-loopback-in-peer-connection"],
});
const page = await browser.newPage();
const t0 = Date.now();
try {
  // The view: it wants video and sound, has a channel for input, and offers once it knows all its addresses.
  const offer = await page.evaluate(
    async ([ice, only]) => {
      const pc = new RTCPeerConnection({ iceServers: ice as RTCIceServer[], ...(only ? { iceTransportPolicy: "relay" as const } : {}) });
      (window as unknown as { pc: RTCPeerConnection }).pc = pc;
      pc.addTransceiver("video", { direction: "recvonly" });
      pc.addTransceiver("audio", { direction: "recvonly" });
      pc.createDataChannel("moonlight.control.keys");
      await pc.setLocalDescription(await pc.createOffer());
      for (let i = 0; i < 60 && pc.iceGatheringState !== "complete"; i++) await new Promise((r) => setTimeout(r, 50));
      return pc.localDescription?.sdp ?? "";
    },
    [viewTcp ? side().filter((s) => s.urls.some((u) => u.includes("transport=tcp"))) : side(), relayOnly] as const,
  );
  const answer = await stream.offer("view", offer, side(), mode);
  const answered = Date.now() - t0;
  await page.evaluate((sdp) => (window as unknown as { pc: RTCPeerConnection }).pc.setRemoteDescription({ type: "answer", sdp }), answer);
  const read = () =>
    page.evaluate(async () => {
      const pc = (window as unknown as { pc: RTCPeerConnection }).pc;
      const all = [...(await pc.getStats()).values()] as Record<string, never>[];
      const v = all.find((r) => r.type === "inbound-rtp" && r.kind === "video") as Record<string, number> | undefined;
      const pair = all.find((r) => r.type === "candidate-pair" && r.nominated && r.state === "succeeded") as
        | Record<string, string>
        | undefined;
      const kind = (id?: string) => all.find((r) => r.id === id)?.candidateType;
      return {
        decoded: v?.framesDecoded ?? 0,
        w: v?.frameWidth,
        h: v?.frameHeight,
        bytes: v?.bytesReceived ?? 0,
        dropped: v?.framesDropped ?? 0,
        wait: v?.jitterBufferDelay ?? 0,
        shown: v?.jitterBufferEmittedCount ?? 0,
        way: pair ? `${kind(pair.localCandidateId)} <-> ${kind(pair.remoteCandidateId)}` : "none",
      };
    });
  let first = 0;
  for (let i = 0; i < 200 && !first; i++) {
    if ((await read()).decoded > 0) first = Date.now() - t0;
    else await Bun.sleep(100);
  }
  if (!first) console.log(`No picture came for ${mode.width} x ${mode.height}. The programs' own words are in ${home}/screen-stream.`);
  else {
    await Bun.sleep(1500);
    const a = await read();
    await Bun.sleep(8000);
    const b = await read();
    console.log(
      `${tcpOnly ? "Through the relay's TCP port only" : viewTcp ? "The view over the relay's TCP port, the computer free" : relayOnly ? "Through the relay only" : "Free to choose its way"}: answered after ${answered} ms, first picture after ${first} ms.`,
    );
    console.log(
      `Way ${b.way}; ${b.w} x ${b.h}; ${((b.decoded - a.decoded) / 8).toFixed(1)} pictures a second; ${Math.round((b.bytes - a.bytes) / 8 / 1024)} KB a second; dropped ${b.dropped - a.dropped}; waiting in the view ${(((b.wait - a.wait) / Math.max(1, b.shown - a.shown)) * 1000).toFixed(1)} ms; the relay carried ${relay.packets} packets.`,
    );
  }
} finally {
  await stream.stopAll();
  await browser.close();
  relay.stop();
  if (process.argv.includes("--keep")) console.log(`Kept: ${home}`);
  else rmSync(home, { recursive: true, force: true });
}
process.exit(0);
