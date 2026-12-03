// A provider's proxy in the server console, in a real browser: none until one is added, what is
// pasted, what is kept, and what the card says when it fails.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { detectBrowser, realEnv } from "../src/computer/capabilities.ts";
import { webRoutes } from "../src/server/web.ts";
import { type FakeComputer, fakeComputer } from "./fixtures/fake-computer.ts";
import { type FakeProxy, fakeProxy } from "./fixtures/fake-proxy.ts";

const chrome = detectBrowser(null, realEnv());
let f: FakeComputer;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
let socks5: FakeProxy;
const service = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    if (new URL(req.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "one" }] });
    const events = [JSON.stringify({ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] }), "[DONE]"];
    return new Response(events.map((e) => `data: ${e}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  },
});
const card = (name = "Home") => page.locator(`section[aria-label="${name}"]`);
const line = () => card().locator(".provider-proxy-value").textContent();
const kind = (name: string) => card().locator(".segmented").getByRole("button", { name, exact: true });
/** Puts text on the clipboard's way into a field, as a paste does. */
const paste = (label: string, text: string) =>
  card()
    .getByLabel(label)
    .evaluate((el, t) => {
      const data = new DataTransfer();
      data.setData("text", t);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);

beforeAll(async () => {
  if (!chrome) return;
  socks5 = await fakeProxy("socks5");
  f = await fakeComputer({ routes: await webRoutes() });
  browser = await chromium.launch({ executablePath: chrome.executable, headless: true });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const [name, value] = f.cookie().split("=");
  await ctx.addCookies([{ name, value, url: f.app.url }]);
  page = await ctx.newPage();
  await page.goto(`${f.app.url}/#/server/models`);
}, 60_000);

afterAll(async () => {
  if (!chrome) return;
  await browser?.close();
  await f.stop();
  socks5.stop();
  service.stop(true);
}, 15_000);

describe.skipIf(!chrome)("a provider's proxy", () => {
  test("a new provider has none", async () => {
    await page.getByRole("button", { name: /Add a provider/ }).click();
    const form = page.locator('form[aria-label="Add a provider"]');
    expect(await form.locator(".provider-proxy-value").textContent()).toBe("None");
    await form.getByLabel("Name", { exact: true }).fill("Home");
    await form.getByLabel("Address", { exact: true }).fill(`http://home.example:${service.port}/v1`);
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await card().waitFor();
    expect(await line()).toBe("None");
    expect(await card().locator(".provider-warning").count()).toBe(0);
    expect(socks5.asked).toEqual([]);
  }, 30_000);

  test("adding one: the fields, an address without its port, Cancel", async () => {
    await card().getByRole("button", { name: "Add a proxy" }).click();
    expect(await kind("None").getAttribute("aria-pressed")).toBe("true");
    expect(await card().getByLabel("Proxy address").count()).toBe(0);
    await kind("HTTPS").click();
    expect(await card().getByLabel("Proxy address").getAttribute("placeholder")).toBe("proxy.example:443");
    await card().getByLabel("Proxy address").fill("proxy.example");
    await card().getByRole("button", { name: "Save and test" }).click();
    await page.getByText("Write the proxy's address with its port, such as proxy.example:443.").waitFor();
    await card().getByRole("button", { name: "Cancel" }).click();
    expect(await line()).toBe("None");
  }, 30_000);

  test("a whole address pasted fills every field; the test goes through it", async () => {
    socks5.wants = "ann:s3 cret";
    await card().getByRole("button", { name: "Add a proxy" }).click();
    await kind("HTTP").click();
    await paste("Proxy address", `socks5://ann:s3%20cret@127.0.0.1:${socks5.port}`);
    expect(await kind("SOCKS5").getAttribute("aria-pressed")).toBe("true");
    expect(await card().getByLabel("Proxy address").inputValue()).toBe(`127.0.0.1:${socks5.port}`);
    expect(await card().getByLabel("User name").inputValue()).toBe("ann");
    expect(await card().getByLabel("Password").inputValue()).toBe("s3 cret");
    // Its address is http: the proxy could read what goes there.
    await card().locator(".provider-warning").waitFor();
    await card().getByRole("button", { name: "Save and test" }).click();
    await card()
      .getByText(/^Working: Home one answered in \d+\.\d s through the proxy\.$/)
      .waitFor();
    expect(await line()).toBe(`SOCKS5, 127.0.0.1:${socks5.port}`);
    expect(socks5.asked.at(-1)).toEqual({ to: `name home.example:${service.port}`, as: "ann:s3 cret" });
  }, 30_000);

  test("the password is kept, and never shown, for the same proxy only", async () => {
    await page.reload();
    await card().getByRole("button", { name: "Change the proxy" }).click();
    const password = card().getByLabel("Password");
    expect(await password.inputValue()).toBe("");
    expect(await password.getAttribute("placeholder")).toBe("Kept; type to replace");
    await card().getByLabel("Proxy address").fill(`localhost:${socks5.port}`);
    expect(await password.getAttribute("placeholder")).toBe("If it needs one");
    await card().getByLabel("Proxy address").fill(`127.0.0.1:${socks5.port}`);
    await card().getByRole("button", { name: "Save and test" }).click();
    await card()
      .getByText(/through the proxy\.$/)
      .waitFor();
  }, 30_000);

  test("what the card says when it fails; None takes it away", async () => {
    await card().getByRole("button", { name: "Change the proxy" }).click();
    await card().getByLabel("Password").fill("wrong");
    await card().getByRole("button", { name: "Save and test" }).click();
    await card().getByText("The proxy refused the user name or password.", { exact: true }).waitFor();
    expect(await card().getAttribute("class")).toContain("failing");
    await card().getByRole("button", { name: "Change the proxy" }).click();
    await kind("None").click();
    expect(await card().locator(".provider-warning").count()).toBe(0);
    const before = socks5.asked.length;
    await card().getByRole("button", { name: "Save and test" }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Home"] .provider-proxy-value')?.textContent === "None");
    expect(socks5.asked).toHaveLength(before);
  }, 30_000);

  test("in a narrow window nothing sticks out", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await card().getByRole("button", { name: "Add a proxy" }).click();
    await kind("SOCKS5").click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const out = await card().evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [...el.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().right > r.right + 0.5).map((x) => x.className);
    });
    expect(out).toEqual([]);
  }, 30_000);
});
