// What a bot is told when it uses a computer that is not connected. The bot then says so
// itself, in its answer; a chat never says it up front (the canvas's "A chat has no online or
// offline" board). The chat knows by these words that the bot needed its computer.

export const computerOff = (name: string, seen: string) =>
  `The computer "${name}" is offline (${seen}). ` +
  "Tell the user; they need to start the OpenBot computer agent on it, or bind this bot to another computer.";

export const saysComputerOff = (text: string) => /^The computer ".*" is offline \(/.test(text);
