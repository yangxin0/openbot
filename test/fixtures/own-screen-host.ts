// Stands for an agent that has started a screen of its own (test/own-screen.test.ts): it
// starts one in the folder it is given, says how that went, and stays until it is ended.

import { OwnScreen } from "../../src/computer/own-screen.ts";

const env: Record<string, string | undefined> = { ...process.env };
delete env.DISPLAY;
delete env.WAYLAND_DISPLAY;
delete env.XAUTHORITY;
const screen = new OwnScreen(process.argv[2] as string, { env });
console.log(JSON.stringify(await screen.ensure()));
setInterval(() => {}, 1000);
