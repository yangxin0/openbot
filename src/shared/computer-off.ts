// What a bot is told when it uses a computer that is not connected. The bot then says so
// itself, in its answer; a chat never says it up front (the canvas's "A chat has no online or
// offline" board). The chat knows by these words that the bot needed its computer.

export const computerOff = (name: string, seen: string) =>
  `The computer "${name}" is offline (${seen}). ` +
  "Tell the user; they need to start the OpenBot computer agent on it, or bind this bot to another computer.";

/**
 * Its connection broke a moment ago, without the agent saying goodbye: the agent connects again by itself
 * (a second later, at first). Told it had to be started, a bot passed that on one second after a drop and
 * stopped, while the agent was coming back (PLAN 158a).
 */
export const computerBroke = (name: string, seconds: number) =>
  `The computer "${name}" is offline (its connection broke ${seconds} s ago). ` +
  "Its OpenBot agent connects again by itself, usually within seconds: try once more shortly. " +
  "If it is still offline then, tell the user to check that OpenBot runs on it, or to bind this bot to another computer.";

export const saysComputerOff = (text: string) => /^The computer ".*" is offline \(/.test(text);
