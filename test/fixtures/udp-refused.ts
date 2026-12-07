// What a refused datagram does to a program that sends over UDP, run the way the agent and
// the server really run: their start is over, and they are kept alive by what they wait for
// (test/way-check.test.ts, test/relay.test.ts). Linux tells a socket when something it sent
// was refused; a program with nobody listening for that is ended by it.
//
//   bun test/fixtures/udp-refused.ts way|relay
//
// Says "still running" and ends with 0, unless the refusal ended it first.

import { randomBytes } from "node:crypto";
import { WayChecks } from "../../src/computer/way-check.ts";
import { Relay } from "../../src/server/relay.ts";
import { buildStun, CLASS, METHOD } from "../../src/shared/stun.ts";

const HOST = "127.0.0.1";
const mode = process.argv[2];

if (mode === "way") {
  // An address the app named where nobody listens: a port of this machine that was taken and let go.
  const free = await Bun.udpSocket({ hostname: HOST, port: 0, socket: {} });
  const port = free.port;
  free.close();
  const offer = [
    "v=0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    "a=mid:0",
    "a=ice-ufrag:abcd1234",
    "a=ice-pwd:aaaaaaaaaaaaaaaaaaaaaaaa",
    `a=candidate:1 1 udp 2122260223 ${HOST} ${port} typ host`,
  ].join("\r\n");
  const checks = new WayChecks({ addresses: () => [HOST] });
  setTimeout(() => void checks.answer("check", offer, null), 100);
} else {
  const relay = new Relay();
  const port = await relay.start(0, HOST);
  // Somebody asks the relay where it sees them, and is gone before the answer.
  setTimeout(async () => {
    for (let i = 0; i < 3; i++) {
      const asker = await Bun.udpSocket({ hostname: HOST, port: 0, socket: {} });
      asker.send(buildStun(METHOD.binding, CLASS.request, randomBytes(12), []), port, HOST);
      asker.close();
      await Bun.sleep(100);
    }
  }, 100);
}
setTimeout(() => {
  console.log("still running");
  process.exit(0);
}, 2500);
