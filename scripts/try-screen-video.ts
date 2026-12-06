// Tries this computer's desktop as video for real (manual; a person should know it runs):
//
//   bun scripts/try-screen-video.ts
//
// It starts OpenBot's own maker of a desktop's video (src/computer/screen-video.ts: a hidden
// Chrome that takes the screen) and a plain page in a second hidden Chrome as the view, on
// this same computer, and prints what arrived: the size, how many frames a second, what
// encodes it, how long a picture waits. It films this screen for about fifteen seconds; no
// picture is kept or shown, and no mouse or key is sent. The tests do this only on a screen
// in memory (test/screen-video.test.ts), never on a person's own.
// On a Mac the program this is started from needs the Screen Recording permission.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { detectBrowser, detectDesktop, realEnv } from "../src/computer/capabilities.ts";
import { ScreenVideo } from "../src/computer/screen-video.ts";

const env = realEnv();
const desktop = await detectDesktop(env);
const chrome = detectBrowser(null, env);
if (!desktop?.screen || !chrome) {
  console.log(!chrome ? "No Chrome, Edge or Chromium found." : "This computer does not let OpenBot see its screen.");
  process.exit(1);
}
const home = mkdtempSync(join(tmpdir(), "openbot-try-video-"));
const video = new ScreenVideo({
  home,
  executable: () => chrome.executable,
  screen: () => desktop,
  driver: () => null,
  onEnded: (_ids, reason) => console.log(`ended: ${reason}`),
  log: (line) => console.log(line),
});
const sandbox = process.getuid?.() !== 0;
const browser = await chromium.launch({
  executablePath: chrome.executable,
  headless: true,
  chromiumSandbox: sandbox,
  args: ["--autoplay-policy=no-user-gesture-required", "--allow-loopback-in-peer-connection"],
});
let failed = false;
try {
  const page = await browser.newPage();
  const t0 = Date.now();
  const offer = await page.evaluate(async () => {
    const pc = new RTCPeerConnection();
    (window as unknown as { pc: RTCPeerConnection }).pc = pc;
    pc.addTransceiver("video", { direction: "recvonly" });
    pc.createDataChannel("openbot.keys");
    await pc.setLocalDescription(await pc.createOffer());
    for (let i = 0; i < 40 && pc.iceGatheringState !== "complete"; i++) await new Promise((r) => setTimeout(r, 50));
    return pc.localDescription?.sdp ?? "";
  });
  const answer = await video.offer("view", offer, []);
  console.log(`The hidden Chrome took the screen and answered after ${Date.now() - t0} ms.`);
  await page.evaluate((sdp) => (window as unknown as { pc: RTCPeerConnection }).pc.setRemoteDescription({ type: "answer", sdp }), answer);
  const read = () =>
    page.evaluate(async () => {
      const all = [...(await (window as unknown as { pc: RTCPeerConnection }).pc.getStats()).values()] as Record<string, never>[];
      const v = all.find((r) => r.type === "inbound-rtp" && r.kind === "video") as Record<string, number> | undefined;
      return {
        decoded: v?.framesDecoded ?? 0,
        w: v?.frameWidth,
        h: v?.frameHeight,
        bytes: v?.bytesReceived ?? 0,
        wait: v?.jitterBufferDelay ?? 0,
        shown: v?.jitterBufferEmittedCount ?? 0,
        codec: String(
          (all.find((r) => r.id === (v as Record<string, unknown> | undefined)?.codecId) as Record<string, unknown> | undefined)
            ?.mimeType ?? "",
        ),
        decoder: String((v as Record<string, unknown> | undefined)?.decoderImplementation ?? ""),
      };
    });
  let first = 0;
  for (let i = 0; i < 150 && !first; i++) {
    if ((await read()).decoded > 0) first = Date.now() - t0;
    else await Bun.sleep(100);
  }
  if (!first) {
    failed = true;
    console.log("No picture came.");
  } else {
    console.log(`First picture after ${first} ms.`);
    await Bun.sleep(1500);
    const a = await read();
    await Bun.sleep(8000);
    const b = await read();
    console.log(
      `${b.w} x ${b.h} (the screen is ${Math.round(desktop.width * desktop.scale)} x ${Math.round(desktop.height * desktop.scale)}); ${((b.decoded - a.decoded) / 8).toFixed(1)} frames a second; ${Math.round((b.bytes - a.bytes) / 8 / 1024)} KB a second; ${b.codec}; a picture waits ${b.shown > a.shown ? (((b.wait - a.wait) / (b.shown - a.shown)) * 1000).toFixed(1) : "?"} ms before it is shown.`,
    );
    console.log("(A screen on which nothing moves sends few frames on Windows; that is as it should be.)");
  }
} catch (err) {
  failed = true;
  console.log(`It did not work: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await browser.close().catch(() => {});
  await video.stopAll();
  rmSync(home, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
