// A stand-in for an agent that is killed without a word (test/screen-stream.test.ts): it starts
// the programs for a view, says so, and waits to be killed.

import { ScreenStream } from "../../../src/computer/screen-stream.ts";

const [sunshine, moonlightWeb, home] = process.argv.slice(2) as [string, string, string];
const stream = new ScreenStream({ sunshine, moonlightWeb }, home);
await stream.offer("view-1", "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n", [], { width: 1280, height: 720, fps: 60, kbps: 10_000 });
console.log("ready");
await new Promise(() => {});
