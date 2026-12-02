// A headless browser has nowhere to show Chrome's passkey sheet, so a page that asked for one
// waited for ever. Each tab gets authenticators that hold no passkey and never verify anyone:
// every request (to sign in, to register, for a security key, for a phone) ends at once, as if
// the sheet had been closed, and the page offers its other ways. None is ever created, as a
// passkey made here would be one nobody could use again.

import type { CDPSession } from "playwright-core";

/** One for each way a page may limit its request to; without it, that request waits. */
const TRANSPORTS = ["internal", "usb", "cable"] as const;

const NO_PASSKEY = {
  protocol: "ctap2",
  ctap2Version: "ctap2_1",
  hasResidentKey: true,
  hasUserVerification: true,
  // Never verified: registering fails too.
  isUserVerified: false,
  // Answers instead of waiting for a touch.
  automaticPresenceSimulation: true,
} as const;

/** Lasts as long as the session. Covers the tab's frames, also those of other sites. */
export async function endPasskeyPrompts(cdp: CDPSession) {
  await cdp.send("WebAuthn.enable", { enableUI: false });
  for (const transport of TRANSPORTS) await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { ...NO_PASSKEY, transport } });
}
