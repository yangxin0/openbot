// What public bot-detection pages make of a bot's browser. Manual only: it opens sites on
// the internet, which tests never do (test/browser.test.ts measures the same on local pages).
//
//   bun scripts/check-browser-identity.ts [url ...]
//
// The browser starts as the agent starts a bot's: a first start learns its identity, and the
// pages are opened by a second one, as every later start is. Each page gets time to run its
// checks and is saved as a full-page screenshot; look at them for anything marked as a bot.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserManager } from "../src/computer/browser.ts";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";

const SITES = ["https://bot.sannysoft.com/", "https://abrahamjuliot.github.io/creepjs/", "https://www.browserscan.net/bot-detection"];
const WAIT_MS = 8000;

const cap = detectBrowser(null, realEnv());
if (!cap) {
  console.error("No Chrome or Chromium on this computer.");
  process.exit(1);
}
const urls = process.argv.length > 2 ? process.argv.slice(2) : SITES;
const home = mkdtempSync(join(tmpdir(), "openbot-identity-"));
const bot = "identity";

const first = new BrowserManager(cap, home);
await first.exec(bot, "list_tabs", {});
await first.closeAll();

const manager = new BrowserManager(cap, home);
try {
  for (const [i, url] of urls.entries()) {
    const r = await manager.exec(bot, "navigate", { url });
    if (r.isError) {
      console.log(`${url}: could not open it`);
      continue;
    }
    await Bun.sleep(WAIT_MS);
    const page = manager.activePage(bot)!;
    const seen = await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      webdriver: navigator.webdriver,
      brands: ((navigator as any).userAgentData?.brands ?? []).map((b: { brand: string }) => b.brand).join(", "),
    }));
    const file = join(home, `${i + 1}-${new URL(url).hostname}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(`${url}\n  user agent: ${seen.userAgent}\n  webdriver: ${seen.webdriver}\n  brands: ${seen.brands}\n  screenshot: ${file}`);
  }
} finally {
  await manager.closeAll();
}
console.log(`\nScreenshots and the browser's profile are in ${home}`);
