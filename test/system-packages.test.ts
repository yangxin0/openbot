// What a Linux computer lacks for bots and the packages that add it (system-packages.ts), and
// the command that installs them (install-packages.ts), on a made-up system: a package
// database that answers as dpkg and apt do. Nothing of the real system is asked or changed.

import { describe, expect, test } from "bun:test";
import { installPackages } from "../src/computer/install-packages.ts";
import {
  aptInstall,
  aptPlan,
  browserWants,
  missingLibraries,
  missingScreenPrograms,
  parseDebDeps,
  type SystemEnv,
  screenWants,
} from "../src/computer/system-packages.ts";

/** The start of the list that comes with Chrome for Testing 158, as its makers wrote it. */
const DEB_DEPS = `ca-certificates
fonts-liberation
libasound2 (>= 1.0.17)
libatk1.0-0 (>= 2.11.90)
libc6 (>= 2.25)
libcurl3-gnutls | libcurl3-nss | libcurl4 | libcurl3
libgtk-3-0 (>= 3.9.10) | libgtk-4-1
libnss3 (>= 2:3.35)
`;
const CHROME = "/home/sam/.openbot/browser-runtime/158/chrome-linux64/chrome";
/** Which package brings which library, on the made-up system. */
const LIBRARIES: Record<string, string[]> = {
  "libasound.so.2": ["libasound2", "libasound2t64"],
  "libatk-1.0.so.0": ["libatk1.0-0", "libatk1.0-0t64"],
  "libnss3.so": ["libnss3"],
  "libc.so.6": ["libc6"],
};

interface Made {
  installed: string[];
  /** What the system's lists have. */
  available: string[];
  /** What they have once they were fetched anew; the same unless given. */
  afterUpdate?: string[];
  /** Names that only stand for other packages. */
  virtual?: string[];
  apt?: boolean;
  sudo?: boolean;
}

function made(m: Made) {
  const installed = new Set(m.installed);
  let available = new Set(m.available);
  const asked: string[][] = [];
  const asAdmin: string[][] = [];
  const has = (pkg: string) => installed.has(pkg);
  const system: SystemEnv = {
    which: (cmd) => {
      if (cmd === "ldd") return "/usr/bin/ldd";
      if (cmd === "sudo") return m.sudo === false ? null : "/usr/bin/sudo";
      if (["apt-get", "dpkg-query", "apt-cache"].includes(cmd)) return m.apt === false ? null : `/usr/bin/${cmd}`;
      if (cmd === "Xvfb") return has("xvfb") ? "/usr/bin/Xvfb" : null;
      if (cmd === "openbox") return has("openbox") ? "/usr/bin/openbox" : null;
      return null;
    },
    read: (path) => (path === "/home/sam/.openbot/browser-runtime/158/chrome-linux64/deb.deps" ? DEB_DEPS : ""),
    run: async (cmd) => {
      asked.push(cmd);
      if (cmd[0] === "ldd")
        return {
          code: 0,
          stdout: Object.entries(LIBRARIES)
            .map(([lib, pkgs]) => `\t${lib} => ${pkgs.some(has) ? `/lib/x86_64-linux-gnu/${lib} (0x00007f)` : "not found"}`)
            .join("\n"),
        };
      if (cmd[0] === "dpkg-query") {
        const names = cmd.slice(4);
        const known = names.filter((n) => installed.has(n) || available.has(n));
        return { code: known.length === names.length ? 0 : 1, stdout: known.map((n) => `${has(n) ? "ii " : "un "}${n}`).join("\n") };
      }
      if (cmd[0] === "apt-cache") {
        const out = cmd
          .slice(2)
          .filter((n) => installed.has(n) || available.has(n) || m.virtual?.includes(n))
          .map(
            (n) =>
              `${n}:\n  Installed: ${has(n) ? "1.0" : "(none)"}\n  Candidate: ${available.has(n) ? "1.0" : "(none)"}\n  Version table:\n`,
          );
        return { code: 0, stdout: out.join("") };
      }
      return { code: 127, stdout: "" };
    },
  };
  const said: string[] = [];
  return {
    system,
    installed,
    asked,
    asAdmin,
    said,
    run: (
      over: {
        env?: Record<string, string | undefined>;
        root?: boolean;
        browser?: string | null;
        fail?: boolean;
        platform?: NodeJS.Platform;
        /** A system that keeps a sandbox of their own from programs outside its packages (Ubuntu 23.10 and later). */
        refuses?: boolean;
      } = {},
    ) =>
      installPackages("/nonexistent-home", {
        platform: over.platform ?? "linux",
        env: over.env ?? {},
        system,
        root: over.root ?? false,
        say: (line) => said.push(line),
        ownBrowser: async () => (over.browser === undefined ? CHROME : over.browser),
        sandboxRefused: () => over.refuses === true,
        admin: async (cmd) => {
          asAdmin.push(cmd);
          if (over.fail) return 1;
          if (cmd[1] === "update") available = new Set(m.afterUpdate ?? m.available);
          if (cmd[1] === "install") for (const pkg of cmd.slice(5)) installed.add(pkg);
          return 0;
        },
      }),
  };
}

const ALL = [
  "xvfb",
  "openbox",
  "at-spi2-core",
  "dbus",
  "ca-certificates",
  "fonts-liberation",
  "libasound2",
  "libatk1.0-0",
  "libc6",
  "libcurl4",
  "libgtk-3-0",
  "libnss3",
  "fonts-noto-cjk",
  "fonts-noto-color-emoji",
];

describe("what a system lacks", () => {
  test("the makers' list is read by package name, with what would do instead", () => {
    expect(parseDebDeps(DEB_DEPS)).toEqual([
      ["ca-certificates"],
      ["fonts-liberation"],
      ["libasound2"],
      ["libatk1.0-0"],
      ["libc6"],
      ["libcurl3-gnutls", "libcurl3-nss", "libcurl4", "libcurl3"],
      ["libgtk-3-0", "libgtk-4-1"],
      ["libnss3"],
    ]);
    // Nothing that is no package name gets to the package tool.
    expect(parseDebDeps("libfoo1; rm -rf /\n$(reboot)\n\n  \n-oEvil=1\n")).toEqual([]);
    expect(browserWants(made({ installed: [], available: [] }).system, CHROME)).toHaveLength(8);
    expect(browserWants(made({ installed: [], available: [] }).system, "/elsewhere/chrome")).toEqual([]);
  });

  test("the libraries a program cannot find are asked of the system's loader", async () => {
    const m = made({ installed: ["libc6", "libnss3"], available: ALL });
    expect(await missingLibraries(m.system, CHROME)).toEqual(["libasound.so.2", "libatk-1.0.so.0"]);
    expect(await missingLibraries(made({ installed: ALL, available: ALL }).system, CHROME)).toEqual([]);
    // A system whose loader cannot be asked: nothing is known, nothing is claimed.
    const none: SystemEnv = { which: () => null, read: () => "", run: async () => ({ code: 127, stdout: "x => not found" }) };
    expect(await missingLibraries(none, CHROME)).toEqual([]);
  });

  test("the programs of a screen, by what is on the computer", () => {
    expect(missingScreenPrograms(() => null)).toEqual(["Xvfb", "openbox"]);
    expect(missingScreenPrograms((cmd) => (cmd === "Xvfb" ? "/usr/bin/Xvfb" : null))).toEqual(["openbox"]);
    expect(missingScreenPrograms((cmd) => `/usr/bin/${cmd}`)).toEqual([]);
    expect(screenWants(["Xvfb", "openbox"])).toEqual([["xvfb"], ["openbox"]]);
  });

  test("only what is missing is named, by a name the system has", async () => {
    const wanted = [...screenWants(["Xvfb", "openbox"]), ...parseDebDeps(DEB_DEPS)];
    // A bare server: everything but what every system has.
    const bare = made({ installed: ["ca-certificates", "libc6"], available: ALL });
    expect(await aptPlan(bare.system, wanted)).toEqual({
      packages: ["xvfb", "openbox", "fonts-liberation", "libasound2", "libatk1.0-0", "libcurl4", "libgtk-3-0", "libnss3"],
      unknown: [],
    });
    // Nothing is missing: nothing is named (naming a package that is there would upgrade it).
    expect(await aptPlan(made({ installed: ALL, available: ALL }).system, wanted)).toEqual({ packages: [], unknown: [] });
    // Any of the names that would do counts as there.
    const other = made({
      installed: [...ALL.filter((n) => n !== "libcurl4" && n !== "libgtk-3-0"), "libcurl3-gnutls", "libgtk-4-1"],
      available: ALL,
    });
    expect(await aptPlan(other.system, wanted)).toEqual({ packages: [], unknown: [] });
    expect(await aptPlan(bare.system, [])).toEqual({ packages: [], unknown: [] });
  });

  test("a system that renamed its libraries: the newer name is there, or is the one to install", async () => {
    const wanted = parseDebDeps("libasound2 (>= 1.0.17)\nlibatk1.0-0\n");
    // There under its newer name: left alone.
    const there = made({ installed: ["libasound2t64", "libatk1.0-0t64"], available: ["libasound2t64", "libatk1.0-0t64"] });
    expect(await aptPlan(there.system, wanted)).toEqual({ packages: [], unknown: [] });
    // Not there, and the old name only stands for others: the package tool would refuse it.
    const renamed = made({ installed: [], available: ["libasound2t64", "libatk1.0-0t64"], virtual: ["libasound2", "libatk1.0-0"] });
    expect(await aptPlan(renamed.system, wanted)).toEqual({ packages: ["libasound2t64", "libatk1.0-0t64"], unknown: [] });
    // Where both names are real the one that was asked for is taken.
    const both = made({ installed: [], available: ["libasound2", "libasound2t64", "libatk1.0-0"] });
    expect(await aptPlan(both.system, wanted)).toEqual({ packages: ["libasound2", "libatk1.0-0"], unknown: [] });
  });

  test("what the system's lists do not have is said, not installed blind", async () => {
    const empty = made({ installed: ["libc6"], available: [] });
    expect(await aptPlan(empty.system, [["xvfb"], ["libc6"], ["libnss3"]])).toEqual({ packages: [], unknown: ["xvfb", "libnss3"] });
  });

  test("the command installs only these, with nothing extra, and never removes", () => {
    expect(aptInstall(["xvfb", "openbox"])).toEqual([
      "apt-get",
      "install",
      "-y",
      "--no-install-recommends",
      "--no-remove",
      "xvfb",
      "openbox",
    ]);
  });
});

describe("openbot-computer install-packages", () => {
  test("a bare server: it says what is missing, names every package, installs, and says what bots have", async () => {
    const m = made({ installed: ["ca-certificates", "libc6"], available: ALL });
    expect(await m.run()).toBe(0);
    expect(m.asAdmin).toEqual([
      aptInstall([
        "xvfb",
        "openbox",
        "at-spi2-core",
        "dbus",
        "fonts-liberation",
        "libasound2",
        "libatk1.0-0",
        "libcurl4",
        "libgtk-3-0",
        "libnss3",
        "fonts-noto-cjk",
        "fonts-noto-color-emoji",
      ]),
    ]);
    expect(m.said).toEqual([
      "This computer has no screen, and lacks what Chrome needs.",
      "Installing from the system's packages (asks for your password):",
      "  xvfb openbox at-spi2-core dbus fonts-liberation libasound2 libatk1.0-0",
      "  libcurl4 libgtk-3-0 libnss3 fonts-noto-cjk fonts-noto-color-emoji",
      "Installed. Bots here have a screen and a browser.",
    ]);
    expect([...m.installed].sort()).toEqual([...ALL].sort());
  });

  test("where the system keeps the browser from a normal user, the installer says so and claims no browser; as root it is as everywhere", async () => {
    const ROOT_ONLY = "On this system the browser needs the root account. Install OpenBot as root.";
    // A normal user: everything is installed, and the browser OpenBot brought still cannot start there.
    const user = made({ installed: ["ca-certificates", "libc6"], available: ALL });
    expect(await user.run({ refuses: true })).toBe(0);
    expect(user.said.slice(-2)).toEqual(["Installed. Bots here have a screen.", ROOT_ONLY]);
    // Run again, with nothing left to install: it does not say that the computer has what OpenBot needs.
    user.said.length = 0;
    expect(await user.run({ refuses: true })).toBe(0);
    expect(user.said).toEqual(["Nothing to install.", ROOT_ONLY]);
    // Only the browser was missing its libraries: nothing is claimed of it.
    const noScreen = made({ installed: ["ca-certificates", "libc6"], available: ALL });
    expect(await noScreen.run({ refuses: true, env: { DISPLAY: ":0" } })).toBe(0);
    expect(noScreen.said.slice(-2)).toEqual(["Installed.", ROOT_ONLY]);

    // As root the browser runs: said as on any system.
    const root = made({ installed: ["ca-certificates", "libc6"], available: ALL });
    expect(await root.run({ refuses: true, root: true })).toBe(0);
    expect(root.said.at(-1)).toBe("Installed. Bots here have a screen and a browser.");
    expect(root.said).not.toContain(ROOT_ONLY);
    // A computer with a browser of its own is not using OpenBot's: nothing is said of it.
    const own = made({ installed: ["libc6"], available: ALL });
    expect(await own.run({ refuses: true, browser: null })).toBe(0);
    expect(own.said).not.toContain(ROOT_ONLY);
    expect(own.said.at(-1)).toBe("Installed. Bots here have a screen.");
  });

  test("nothing is missing: nothing is asked of the admin", async () => {
    const m = made({ installed: ALL, available: ALL });
    expect(await m.run()).toBe(0);
    expect(m.asAdmin).toEqual([]);
    expect(m.said).toEqual(["Nothing to install: this computer has what OpenBot needs."]);
  });

  test("a computer with a screen gets none of OpenBot's own; one with a browser no libraries", async () => {
    const withScreen = made({ installed: ["ca-certificates", "libc6"], available: ALL });
    expect(await withScreen.run({ env: { DISPLAY: ":0" } })).toBe(0);
    expect(withScreen.asAdmin[0]).not.toContain("xvfb");
    expect(withScreen.asAdmin[0]).toContain("libnss3");
    expect(withScreen.said[0]).toBe("This computer lacks what Chrome needs.");
    expect(withScreen.said.at(-1)).toBe("Installed. Bots here have a browser.");
    // A Wayland session has no desktop for bots, and gets no screen in memory either.
    const wayland = made({ installed: ALL.filter((n) => n !== "xvfb" && n !== "openbox"), available: ALL });
    expect(await wayland.run({ env: { WAYLAND_DISPLAY: "wayland-0" } })).toBe(0);
    expect(wayland.asAdmin).toEqual([]);
    // OpenBot's browser is whole already: only the screen is added, and only that is said.
    const whole = made({ installed: ALL.filter((n) => n !== "xvfb" && n !== "openbox"), available: ALL });
    expect(await whole.run()).toBe(0);
    expect(whole.asAdmin).toEqual([aptInstall(["xvfb", "openbox"])]);
    expect(whole.said.at(-1)).toBe("Installed. Bots here have a screen.");
    // A browser of its own came with its libraries: only the screen is added.
    const withBrowser = made({ installed: ["libc6"], available: ALL });
    expect(await withBrowser.run({ browser: null })).toBe(0);
    expect(withBrowser.asAdmin).toEqual([aptInstall(["xvfb", "openbox", "at-spi2-core", "dbus"])]);
    expect(withBrowser.said).toEqual([
      "This computer has no screen.",
      "Installing from the system's packages (asks for your password):",
      "  xvfb openbox at-spi2-core dbus",
      "Installed. Bots here have a screen.",
    ]);
  });

  test("a screen that is there, but cannot say what its apps are: only that is added, and only that is said", async () => {
    const m = made({ installed: ALL.filter((n) => n !== "at-spi2-core"), available: ALL });
    expect(await m.run()).toBe(0);
    expect(m.asAdmin).toEqual([aptInstall(["at-spi2-core"])]);
    expect(m.said).toEqual([
      "This computer lacks what lets bots read its apps.",
      "Installing from the system's packages (asks for your password):",
      "  at-spi2-core",
      "Installed. Bots here have a screen whose apps they read.",
    ]);
    // A computer with a screen of its own has its own accessibility: nothing of this is added there.
    const withScreen = made({ installed: ALL.filter((n) => n !== "at-spi2-core"), available: ALL });
    expect(await withScreen.run({ env: { DISPLAY: ":0" } })).toBe(0);
    expect(withScreen.asAdmin).toEqual([]);
  });

  test("the system's admin is not asked for a password", async () => {
    const m = made({ installed: ALL.filter((n) => n !== "openbox"), available: ALL });
    expect(await m.run({ root: true })).toBe(0);
    expect(m.said[1]).toBe("Installing from the system's packages:");
  });

  test("lists that are empty are fetched anew first", async () => {
    const m = made({ installed: ["libc6", "ca-certificates"], available: [], afterUpdate: ALL });
    expect(await m.run({ browser: null })).toBe(0);
    expect(m.asAdmin).toEqual([["apt-get", "update"], aptInstall(["xvfb", "openbox", "at-spi2-core", "dbus"])]);
    expect(m.said[1]).toBe("Asking the system for its newest list of packages (asks for your password)...");
  });

  test("what the system does not have at all is said, and the rest is installed", async () => {
    const m = made({ installed: ["libc6"], available: ["xvfb"] });
    expect(await m.run({ browser: null })).toBe(1);
    expect(m.asAdmin).toEqual([["apt-get", "update"], aptInstall(["xvfb"])]);
    // And nothing is claimed that is not there: no "bots here have a screen".
    expect(m.said.at(-1)).toBe("This system's packages do not have: openbox at-spi2-core dbus");
  });

  test("the password was not given: it says so, how to do it later, and that bots work without", async () => {
    const m = made({ installed: ["libc6"], available: ALL });
    expect(await m.run({ browser: null, fail: true })).toBe(1);
    expect(m.said.slice(-2)).toEqual([
      "Not installed. Bots on this computer work without it; to add it later, run:",
      "  openbot-computer install-packages",
    ]);
  });

  test("no way to become the admin: the command for the admin is shown, nothing is run", async () => {
    const m = made({ installed: ["libc6"], available: ALL, sudo: false });
    expect(await m.run({ browser: null })).toBe(1);
    expect(m.asAdmin).toEqual([]);
    expect(m.said).toEqual([
      "This computer has no screen.",
      "Adding it needs the system's admin. As root, run:",
      "  apt-get install -y --no-install-recommends --no-remove xvfb openbox at-spi2-core dbus",
    ]);
  });

  test("a system whose packages OpenBot does not know: what is missing is named", async () => {
    const m = made({ installed: ["libc6", "libnss3"], available: ALL, apt: false });
    expect(await m.run()).toBe(1);
    expect(m.asAdmin).toEqual([]);
    expect(m.said).toEqual([
      "OpenBot does not know this system's packages. Install these yourself:",
      "  for a screen: Xvfb and Openbox",
      "  for Chrome: libasound.so.2 libatk-1.0.so.0",
      "They are found by themselves once they are there.",
    ]);
    const fine = made({ installed: ALL, available: ALL, apt: false });
    expect(await fine.run()).toBe(0);
  });

  test("no other system lacks what this adds", async () => {
    const m = made({ installed: [], available: ALL });
    expect(await m.run({ platform: "darwin" })).toBe(0);
    expect(m.asked).toEqual([]);
    expect(m.asAdmin).toEqual([]);
  });
});
