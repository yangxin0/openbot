// What the apps say about models: the efforts a bot can use, and a model's own name with a few words on
// what it is good for (the canvas's "The model in a chat's top row").

export const EFFORTS: [string, string][] = [
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max"],
];

/** A model's own name (Anthropic's without "Claude"), and a few words on what it is good for. */
export function modelWords(m: { id: string; name: string }): { name: string; note: string | null } {
  const name = m.name.replace(/^Claude /, "");
  const id = m.id.toLowerCase();
  const note = id.includes("opus")
    ? "Most capable"
    : id.includes("sonnet")
      ? "Fast and capable"
      : id.includes("haiku")
        ? "Fastest"
        : id.includes("fable")
          ? "Quick and light"
          : /deepseek-(v4-pro|reasoner)|text-only/.test(id)
            ? "No images"
            : null;
  return { name, note };
}
