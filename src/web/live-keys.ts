// The keyboard in a live view you control: which key presses go to the other screen as
// keys, and which are left to the page's hidden text field and go as text.

/** Keys sent as keys (the rest of what you type goes as text). */
export const SPECIAL = new Set([
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** Option on a Mac makes characters ("@" on many layouts); Alt elsewhere is for shortcuts. */
export const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** AltGr is held (it reports as Control and Alt on Windows). */
  altGraph: boolean;
}

/**
 * The key to send for a key press ("Enter", "Shift+Tab", "Control+a"), or null when the
 * press makes a character or pastes: those are left to the text field and arrive as text,
 * so "@" on a layout that needs Option or AltGr, accents and input methods all work, and
 * a paste types what is on this device's clipboard (the other screen has its own).
 */
export function sentKey(e: KeyPress, mac = MAC): string | null {
  const makesCharacter = e.altGraph || (e.altKey && mac && !e.ctrlKey && !e.metaKey);
  const shortcut = e.key.length === 1 && !makesCharacter && (e.ctrlKey || e.metaKey || e.altKey);
  if (shortcut && !e.altKey && e.key.toLowerCase() === "v") return null;
  if (!SPECIAL.has(e.key) && !shortcut) return null;
  const mods = [e.ctrlKey ? "Control" : "", e.metaKey ? "Meta" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : ""].filter(Boolean);
  return [...mods, e.key].join("+");
}
