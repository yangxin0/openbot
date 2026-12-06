// Is there a direct way between a device of the owner's and one of their computers? (The
// canvas's "Live view as video" board, "How a view starts".) The device asks when its app
// starts and when its network changes; the server only passes the question to the computer
// and the computer's answer back. What the two then send each other to find out does not
// pass here, and the server never learns the result: it is the device's to use.

import type { WayAnswerMessage, WayFailedMessage } from "../shared/protocol.ts";
import { newId } from "./db.ts";
import type { Hub } from "./hub.ts";
import type { Relay } from "./relay.ts";

/** A computer that does not answer in this time is not waited for. */
const ANSWER_MS = 5000;
const MAX_SDP = 20_000;
/** A device asks about its computers, one after another: more at once than this is no app of ours. */
const MAX_WAITING = 32;

interface Waiting {
  computerId: string;
  done: (answer: string | Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class Ways {
  private waiting = new Map<string, Waiting>();

  constructor(
    private hub: Hub,
    private relay: () => Relay | null,
    private answerMs = ANSWER_MS,
  ) {
    hub.ways = this;
  }

  /** Passes a device's offer for a check to a computer; the computer's answer, or why there is none. */
  check(computerId: string, sdp: string): Promise<string> {
    if (this.waiting.size >= MAX_WAITING) return Promise.reject(new Error("Too many checks at once."));
    const id = newId("way");
    // Where the computer can ask "at which address do you see me?": the relay's UDP port, on the host it reaches the server at.
    const port = this.relay()?.port;
    return new Promise((resolve, reject) => {
      const done = (answer: string | Error) => {
        const w = this.waiting.get(id);
        if (!w) return;
        this.waiting.delete(id);
        clearTimeout(w.timer);
        if (typeof answer === "string") resolve(answer);
        else reject(answer);
      };
      const timer = setTimeout(() => done(new Error("The computer is not answering.")), this.answerMs);
      timer.unref?.();
      this.waiting.set(id, { computerId, done, timer });
      if (!this.hub.sendTo(computerId, { t: "way.check", id, sdp, seenBy: port ? { port } : null }))
        done(new Error("The computer is offline."));
    });
  }

  answered(computerId: string, msg: WayAnswerMessage) {
    const w = this.waiting.get(String(msg.id));
    if (w?.computerId !== computerId) return;
    if (typeof msg.sdp !== "string" || msg.sdp.length === 0 || msg.sdp.length > MAX_SDP)
      return w.done(new Error("The computer answered in a way that cannot be used."));
    w.done(msg.sdp);
  }

  failed(computerId: string, msg: WayFailedMessage) {
    const w = this.waiting.get(String(msg.id));
    if (w?.computerId !== computerId) return;
    w.done(new Error(String(msg.reason ?? "The computer could not check its way.").slice(0, 300)));
  }

  /** The computer disconnected: whoever waits for it hears so at once. */
  computerGone(computerId: string) {
    for (const w of [...this.waiting.values()]) if (w.computerId === computerId) w.done(new Error("The computer is offline."));
  }
}
