// What the keyboard's target on a page is, for an owner who took the page over: whether what
// they type goes into a password field, and which text they copy. The target can be inside
// frames and shadow roots.

import type { ElementHandle, Frame, Page } from "playwright-core";
import type { FocusField } from "../shared/protocol.ts";

const MAX_DEPTH = 6;
export const MAX_COPY = 100_000;

/** The frame the keyboard's target is in, and the target itself. */
async function target(page: Page): Promise<{ frame: Frame; element: ElementHandle<Element> | null }> {
  let frame = page.mainFrame();
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const handle = await frame.evaluateHandle(() => {
      let el = document.activeElement;
      while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      return el;
    });
    const element = handle.asElement() as ElementHandle<Element> | null;
    const inner = await element?.contentFrame();
    if (!inner) return { frame, element };
    frame = inner;
  }
  return { frame, element: null };
}

/** What the page's keyboard goes to now. */
export async function focusedField(page: Page): Promise<FocusField> {
  const { element } = await target(page);
  if (!element) return "none";
  return element.evaluate((n): FocusField => {
    if (n instanceof HTMLInputElement) {
      if (/^(button|checkbox|radio|submit|reset|file|image|color|range|hidden)$/.test(n.type)) return "none";
      // Some sites hide what is typed in an ordinary field.
      const hides = getComputedStyle(n).getPropertyValue("-webkit-text-security");
      return n.type === "password" || (hides !== "" && hides !== "none") ? "password" : "text";
    }
    return n instanceof HTMLTextAreaElement || (n as HTMLElement).isContentEditable ? "text" : "none";
  });
}

/** The text selected on the page, as copying would take it; never out of a password field. */
export async function selectedText(page: Page): Promise<string> {
  const { frame, element } = await target(page);
  const field = await element?.evaluate((n) => {
    if (!(n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement)) return null;
    if (n.type === "password") return "";
    return n.value.slice(n.selectionStart ?? 0, n.selectionEnd ?? 0);
  });
  const text = field ?? (await frame.evaluate(() => String(getSelection() ?? "")));
  return text.slice(0, MAX_COPY);
}
