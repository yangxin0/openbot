// The computer the desktop app runs on, seen from the page: its state, and what only someone at
// that computer may do (permissions, signing in, installing and adding agents).

import { useEffect, useState } from "react";

export interface ThisComputerState {
  enabled: boolean;
  status: string;
  detail: string;
  /** Its id on this server, once it has joined. */
  computerId?: string | null;
}

interface Bridge {
  computer(): Promise<ThisComputerState>;
  setComputer(on: boolean): Promise<void>;
  onComputer(fn: (s: ThisComputerState) => void): void;
  /** Newer apps: opens the system's settings for a permission. */
  openPermission?(which: "screen" | "input"): Promise<void>;
  /** Newer apps: sign in to, install or add an agent here; the app asks in a window of its own first. */
  agent?(
    what: { action: "sign-in" | "install"; id: string } | { action: "add"; name: string; command: string },
  ): Promise<{ error?: string }>;
}

/** The desktop app's bridge, when OpenBot runs inside it. */
export const bridge = (window as unknown as { openbotDesktop?: Partial<Bridge> }).openbotDesktop;

/** In the desktop app: the state of the computer the app runs on (null elsewhere). */
export function useThisComputer(): ThisComputerState | null {
  const [state, setState] = useState<ThisComputerState | null>(null);
  useEffect(() => {
    if (!bridge?.computer || !bridge.onComputer) return;
    void bridge.computer().then(setState);
    bridge.onComputer(setState);
  }, []);
  return state;
}
