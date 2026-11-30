import type { DesktopCapability } from "../../shared/protocol.ts";
import type { InputDriver } from "../desktop.ts";
import { MacDriver } from "./macos.ts";
import { WindowsDriver } from "./windows.ts";
import { XdotoolDriver } from "./xdotool.ts";

/** The input driver for a detected desktop. */
export function driverFor(cap: DesktopCapability | null, home: string): InputDriver | null {
  switch (cap?.driver) {
    case "macos":
      return new MacDriver(home);
    case "xdotool":
      return new XdotoolDriver();
    case "windows":
      return new WindowsDriver(home);
    default:
      return null;
  }
}
