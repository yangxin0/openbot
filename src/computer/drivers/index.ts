import type { DesktopCapability } from "../../shared/protocol.ts";
import type { InputDriver } from "../desktop.ts";
import { MacDriver } from "./macos.ts";
import { WindowsDriver } from "./windows.ts";
import { X11Driver } from "./x11.ts";

/** The input driver for a detected desktop. */
export function driverFor(cap: DesktopCapability | null, home: string): InputDriver | null {
  switch (cap?.driver) {
    case "macos":
      return new MacDriver(home);
    case "x11":
      return new X11Driver();
    case "windows":
      return new WindowsDriver(home);
    default:
      return null;
  }
}
