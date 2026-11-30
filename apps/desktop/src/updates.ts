// Self-updates from GitHub releases (electron-updater). macOS installs only
// signed updates, and Windows checks the publisher when the app is signed;
// an unsigned build reports why it cannot update instead of failing quietly.

export type UpdateStatus = "idle" | "checking" | "none" | "downloading" | "ready" | "error";

export interface UpdateState {
  status: UpdateStatus;
  /** The new version, download progress, or what went wrong. */
  detail: string;
}

/** The parts of electron-updater's autoUpdater used here (a fake in tests). */
export interface Updater {
  autoDownload: boolean;
  on(event: "checking-for-update" | "update-not-available", fn: () => void): unknown;
  on(event: "update-available" | "update-downloaded", fn: (info: { version: string }) => void): unknown;
  on(event: "download-progress", fn: (p: { percent: number }) => void): unknown;
  on(event: "error", fn: (err: Error) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(): void;
}

const EVERY_MS = 6 * 60 * 60_000;

export class Updates {
  private current: UpdateState = { status: "idle", detail: "" };
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private updater: Updater,
    private onChange: (s: UpdateState) => void,
  ) {
    updater.autoDownload = true;
    updater.on("checking-for-update", () => this.set("checking", ""));
    updater.on("update-not-available", () => this.set("none", ""));
    updater.on("update-available", (info) => this.set("downloading", `${info.version}, 0%`));
    updater.on("download-progress", (p) => {
      const version = this.current.detail.split(",")[0];
      this.set("downloading", `${version}, ${Math.floor(p.percent)}%`);
    });
    updater.on("update-downloaded", (info) => this.set("ready", info.version));
    updater.on("error", (err) => this.set("error", explain(err)));
  }

  get state(): UpdateState {
    return this.current;
  }

  /** Checks now and every six hours. */
  start() {
    void this.check();
    this.timer = setInterval(() => void this.check(), EVERY_MS);
    this.timer.unref?.();
  }

  async check() {
    if (this.current.status === "downloading" || this.current.status === "ready") return;
    await this.updater.checkForUpdates().catch((err: Error) => this.set("error", explain(err)));
  }

  /** Restarts into the downloaded version. */
  install() {
    if (this.current.status === "ready") this.updater.quitAndInstall();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** The tray's line for the current state. */
  label(): string {
    const s = this.current;
    if (s.status === "checking") return "Looking for updates…";
    if (s.status === "downloading") return `Downloading OpenBot ${s.detail}`;
    if (s.status === "ready") return `Restart to update to ${s.detail}`;
    if (s.status === "none") return "OpenBot is up to date";
    if (s.status === "error") return `Updates: ${s.detail}`;
    return "Check for updates";
  }

  private set(status: UpdateStatus, detail: string) {
    this.current = { status, detail };
    this.onChange(this.current);
  }
}

function explain(err: Error): string {
  const m = err.message ?? String(err);
  if (/code sign|signature|not signed/i.test(m)) return "this build is not signed, so it cannot update itself.";
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::/i.test(m)) return "no connection to GitHub.";
  if (/404|latest.*\.yml/i.test(m)) return "no release found.";
  return m.split("\n")[0].slice(0, 120);
}
