// Starting at login: Electron's login items on macOS and Windows, an XDG
// autostart entry on Linux. The app then starts hidden, in the tray.

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const HIDDEN_FLAG = "--hidden";

interface LoginItems {
  getLoginItemSettings(): { openAtLogin: boolean };
  setLoginItemSettings(s: { openAtLogin: boolean; openAsHidden?: boolean; args?: string[] }): void;
}

const desktopFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart", "openbot.desktop");

/** The autostart entry for Linux; an AppImage starts from its own path, not the unpacked binary. */
export function linuxEntry(exec: string): string {
  const quoted = /[\s"]/.test(exec) ? `"${exec.replace(/(["\\$`])/g, "\\$1")}"` : exec;
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=OpenBot",
    `Exec=${quoted} ${HIDDEN_FLAG}`,
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

export function autostartEnabled(app: LoginItems): boolean {
  if (process.platform === "linux") return existsSync(desktopFile());
  return app.getLoginItemSettings().openAtLogin;
}

export function setAutostart(app: LoginItems, on: boolean) {
  if (process.platform === "linux") {
    const file = desktopFile();
    if (!on) return rmSync(file, { force: true });
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, linuxEntry(process.env.APPIMAGE || process.execPath));
    return;
  }
  app.setLoginItemSettings({ openAtLogin: on, openAsHidden: true, args: [HIDDEN_FLAG] });
}
