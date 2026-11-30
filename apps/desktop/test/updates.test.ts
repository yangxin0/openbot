// Self-updates: the states the tray shows, from electron-updater's events (a fake here).

import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { type Updater, Updates } from "../src/updates.ts";

class FakeUpdater extends EventEmitter {
  autoDownload = false;
  checks = 0;
  installed = false;
  result: "none" | "update" | "unsigned" = "none";
  async checkForUpdates() {
    this.checks++;
    this.emit("checking-for-update");
    if (this.result === "none") this.emit("update-not-available");
    else if (this.result === "unsigned") this.emit("error", new Error("Could not get code signature for running application"));
    else {
      this.emit("update-available", { version: "0.2.0" });
      this.emit("download-progress", { percent: 42.7 });
      this.emit("update-downloaded", { version: "0.2.0" });
    }
    return null;
  }
  quitAndInstall() {
    this.installed = true;
  }
}

describe("updates", () => {
  test("up to date; a new version downloads and waits for a restart", async () => {
    const fake = new FakeUpdater();
    const seen: string[] = [];
    const u = new Updates(fake as unknown as Updater, () => seen.push(u.label()));
    expect(fake.autoDownload).toBe(true);
    expect(u.label()).toBe("Check for updates");
    await u.check();
    expect(u.label()).toBe("OpenBot is up to date");

    fake.result = "update";
    await u.check();
    expect(seen).toContain("Downloading OpenBot 0.2.0, 42%");
    expect(u.label()).toBe("Restart to update to 0.2.0");
    // Ready: no more checks until the restart.
    await u.check();
    expect(fake.checks).toBe(2);
    u.install();
    expect(fake.installed).toBe(true);
  });

  test("an unsigned build says why it cannot update", async () => {
    const fake = new FakeUpdater();
    fake.result = "unsigned";
    const u = new Updates(fake as unknown as Updater, () => {});
    await u.check();
    expect(u.label()).toBe("Updates: this build is not signed, so it cannot update itself.");
    u.install();
    expect(fake.installed).toBe(false);
  });
});
