// Checks that a person is there, as a page shows them: their frames come from a few known
// hosts. A bot is told when one shows, so it hands the page to its owner instead of trying.

import type { Frame, Page } from "playwright-core";

export type HumanCheck = "Cloudflare check" | "reCAPTCHA" | "hCaptcha";

/** A check smaller than this is a badge or runs unseen: nothing a person would have to do. */
const MIN_WIDTH = 100;
const MIN_HEIGHT = 40;

/** Which check a frame belongs to by its address, or null. */
export function checkOf(raw: string): HumanCheck | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname;
  if (host === "challenges.cloudflare.com") return "Cloudflare check";
  if (host === "hcaptcha.com" || host.endsWith(".hcaptcha.com")) return "hCaptcha";
  const google = host === "www.google.com" || host === "www.recaptcha.net";
  // "invisible" is the badge of a check that runs by itself; "bframe" is the one with pictures.
  if (google && /^\/recaptcha\/(api2|enterprise)\/(anchor|bframe)/.test(url.pathname)) {
    return url.searchParams.get("size") === "invisible" ? null : "reCAPTCHA";
  }
  return null;
}

/** The checks a page shows now (large enough to be meant for a person). Never waits long. */
export async function humanChecks(page: Page): Promise<HumanCheck[]> {
  const found = new Set<HumanCheck>();
  const look = async (frame: Frame, kind: HumanCheck) => {
    const element = await frame.frameElement();
    try {
      const box = await element.boundingBox();
      const visible = box !== null && box.width >= MIN_WIDTH && box.height >= MIN_HEIGHT && (await element.isVisible());
      // reCAPTCHA keeps its picture frame far above the page until it is needed.
      if (visible && box.y + box.height > 0 && box.x + box.width > 0) found.add(kind);
    } finally {
      void element.dispose().catch(() => {});
    }
  };
  const work = page.frames().flatMap((frame) => {
    const kind = checkOf(frame.url());
    return kind ? [look(frame, kind).catch(() => {})] : [];
  });
  if (work.length) await Promise.race([Promise.all(work), new Promise((r) => setTimeout(r, 1000))]);
  return [...found];
}

/** Whether a page still waits for a person: it shows a check whose answer is not there yet. */
export async function waitsForPerson(page: Page): Promise<boolean> {
  if ((await humanChecks(page)).length === 0) return false;
  // A check that was done stays on the page, with its answer in a hidden field.
  const done = page
    .evaluate(() =>
      [...document.querySelectorAll("[name=g-recaptcha-response],[name=h-captcha-response],[name=cf-turnstile-response]")].some(
        (field) => (field as HTMLInputElement).value !== "",
      ),
    )
    .catch(() => false);
  return !(await Promise.race([done, new Promise<false>((r) => setTimeout(() => r(false), 1000))]));
}
