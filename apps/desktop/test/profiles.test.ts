// Server profiles, openbot:// links and the Linux autostart entry (no Electron needed).

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linuxEntry } from "../src/autostart.ts";
import { normalizeServer, Profiles, partitionFor, routeOfLink } from "../src/profiles.ts";

const dir = mkdtempSync(join(tmpdir(), "openbot-desktop-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("server addresses", () => {
  test("https unless http is given; only the origin is kept", () => {
    expect(normalizeServer("bots.example.com")).toBe("https://bots.example.com");
    expect(normalizeServer(" https://bots.example.com/chat/#/x ")).toBe("https://bots.example.com");
    expect(normalizeServer("http://192.168.1.5:8080")).toBe("http://192.168.1.5:8080");
    expect(normalizeServer("ftp://x")).toBeNull();
    expect(normalizeServer("https://user:pw@bots.example.com")).toBeNull();
    expect(normalizeServer("")).toBeNull();
  });
});

describe("profiles", () => {
  test("bots may use this computer unless it is turned off for a server", () => {
    const file = join(dir, "computer.json");
    const p = new Profiles(file);
    const a = p.add("bots.example.com");
    expect(a.computerOff).toBeUndefined();
    p.setComputer(a.url, false);
    expect(new Profiles(file).current?.computerOff).toBe(true);
    p.setComputer(a.url, true);
    expect(new Profiles(file).current?.computerOff).toBeUndefined();
  });

  test("each server has its own session; the current one is remembered", () => {
    const file = join(dir, "profiles.json");
    const p = new Profiles(file);
    expect(p.current).toBeNull();
    const a = p.add("bots.example.com");
    const b = p.add("http://127.0.0.1:8080", "Home lab");
    expect(a.partition).toBe(partitionFor("https://bots.example.com"));
    expect(a.partition).not.toBe(b.partition);
    expect(a.partition.startsWith("persist:")).toBe(true);
    expect(p.current?.url).toBe("http://127.0.0.1:8080");
    // Adding a known server only switches to it.
    p.add("https://bots.example.com/");
    expect(p.list().length).toBe(2);

    const again = new Profiles(file);
    expect(again.current?.url).toBe("https://bots.example.com");
    expect(again.list().map((x) => x.name)).toEqual(["bots.example.com", "Home lab"]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);

    again.useNone();
    expect(again.current).toBeNull();
    again.remove("https://bots.example.com");
    expect(new Profiles(file).current?.url).toBe("http://127.0.0.1:8080");
  });

  test("a damaged or edited file is handled", () => {
    const file = join(dir, "bad.json");
    writeFileSync(file, "{not json");
    expect(new Profiles(file).list()).toEqual([]);
    writeFileSync(
      file,
      JSON.stringify({ current: "javascript:alert(1)", profiles: [{ url: "javascript:alert(1)" }, { url: "https://ok.example" }] }),
    );
    const p = new Profiles(file);
    expect(p.list().map((x) => x.url)).toEqual(["https://ok.example"]);
    expect(p.current?.url).toBe("https://ok.example");
    expect(JSON.parse(readFileSync(file, "utf8")).current).toBe("javascript:alert(1)");
  });
});

describe("openbot:// links", () => {
  test("become routes of the web app", () => {
    expect(routeOfLink("openbot://chats/chat_abc")).toBe("chats/chat_abc");
    expect(routeOfLink("openbot://settings")).toBe("settings");
    expect(routeOfLink("openbot://join?home=https%3A%2F%2Fa.example&token=abc")).toBe("join?home=https%3A%2F%2Fa.example&token=abc");
    expect(routeOfLink("https://example.com")).toBeNull();
    // The URL parser percent-encodes anything unusual, and only openbot: links count.
    expect(routeOfLink("openbot://x/<b>")).toBe("x/%3Cb%3E");
    expect(routeOfLink("javascript:alert(1)")).toBeNull();
    expect(routeOfLink("not a link")).toBeNull();
  });
});

describe("start at login on Linux", () => {
  test("an XDG autostart entry that starts hidden", () => {
    expect(linuxEntry("/opt/OpenBot/openbot")).toContain("Exec=/opt/OpenBot/openbot --hidden");
    expect(linuxEntry("/home/a b/OpenBot.AppImage")).toContain('Exec="/home/a b/OpenBot.AppImage" --hidden');
  });
});
