// What the system opens OpenBot with. The share extension (expo-share-intent, PLAN 160h2) opens it with
// openbot://dataUrl=<key>#text (or #media): not a screen, so it lands on your bots, where what was shared opens on
// its own sheet (app/share.tsx, from the root layout).

export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  return path.includes("dataUrl=") ? "/" : path;
}
