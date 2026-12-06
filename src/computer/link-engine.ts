// What runs inside the engine's page (link.ts): this computer's end of every link. It is
// sent to the page as text, so it uses nothing from outside itself.

export interface EngineTold {
  id: string;
  kind: "signal" | "state";
  signal?: unknown;
  state?: "connected" | "closed";
  way?: "direct" | "relay";
  reason?: string;
}

export interface EngineApi {
  open(id: string, config: RTCConfiguration, channelName: string, waitMs: number): void;
  signal(id: string, signal: { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit | null }): void;
  close(id: string): void;
}

export function engine() {
  const page = window as unknown as { openbotTell(msg: EngineTold): void; openbotLinks: EngineApi };
  interface Link {
    pc: RTCPeerConnection;
    /** Signals are applied one after another: an address may arrive while the description is still being set. */
    chain: Promise<unknown>;
    over: boolean;
    timer: number;
  }
  const links = new Map<string, Link>();

  /** Straight to the device, or through the relay: what the pair of addresses in use says. */
  const wayOf = async (pc: RTCPeerConnection): Promise<"direct" | "relay"> => {
    const stats = [...(await pc.getStats()).values()] as Record<string, unknown>[];
    const pair = stats.find((r) => r.type === "candidate-pair" && r.nominated === true && r.state === "succeeded");
    const kind = (id: unknown) => stats.find((r) => r.id === id)?.candidateType;
    return pair && (kind(pair.localCandidateId) === "relay" || kind(pair.remoteCandidateId) === "relay") ? "relay" : "direct";
  };

  const end = (id: string, reason?: string) => {
    const link = links.get(id);
    if (!link || link.over) return;
    link.over = true;
    clearTimeout(link.timer);
    links.delete(id);
    link.pc.close();
    page.openbotTell({ id, kind: "state", state: "closed", ...(reason ? { reason } : {}) });
  };

  page.openbotLinks = {
    open(id, config, channelName, waitMs) {
      if (links.has(id)) return;
      const pc = new RTCPeerConnection(config);
      const channel = pc.createDataChannel(channelName, { ordered: true });
      // A device that never answers, or to which no way is found, does not keep its end for ever.
      const timer = window.setTimeout(() => pc.connectionState !== "connected" && end(id, "No way to the device was found."), waitMs);
      const link: Link = { pc, chain: Promise.resolve(), over: false, timer };
      links.set(id, link);
      pc.onicecandidate = (e) => page.openbotTell({ id, kind: "signal", signal: { candidate: e.candidate ? e.candidate.toJSON() : null } });
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          void wayOf(pc).then((way) => !link.over && page.openbotTell({ id, kind: "state", state: "connected", way }));
        } else if (pc.connectionState === "failed" || pc.connectionState === "closed") end(id);
      };
      channel.onmessage = (e) => {
        let msg: { t?: unknown; n?: unknown } | null = null;
        try {
          msg = JSON.parse(String(e.data));
        } catch {}
        if (msg?.t === "ping" && typeof msg.n === "number") channel.send(JSON.stringify({ t: "pong", n: msg.n }));
      };
      link.chain = pc
        .createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .then(() => page.openbotTell({ id, kind: "signal", signal: { sdp: pc.localDescription?.toJSON() } }))
        .catch((err) => end(id, String(err)));
    },
    signal(id, signal) {
      const link = links.get(id);
      if (!link) return;
      link.chain = link.chain
        .then(() => (signal.sdp ? link.pc.setRemoteDescription(signal.sdp) : link.pc.addIceCandidate(signal.candidate ?? undefined)))
        // One address that cannot be used is not the end: others may work.
        .catch((err) => signal.sdp && end(id, String(err)));
    },
    close(id) {
      const link = links.get(id);
      if (!link) return;
      link.over = true;
      clearTimeout(link.timer);
      links.delete(id);
      link.pc.close();
    },
  };
}
