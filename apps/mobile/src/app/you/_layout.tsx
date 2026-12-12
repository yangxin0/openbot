// You (PLAN 160f, the canvas's "You on a phone"): a stack of its own on a sheet of the system's over your bots,
// from your initial at their top. Each part opens on its own screen in the sheet, with back at the top. What
// it says is said here too (the root's toast is under the sheet).

import { Stack } from "expo-router";
import { useChrome } from "../../chrome.ts";
import { Toast } from "../../toast.tsx";

export default function YouLayout() {
  const chrome = useChrome();
  return (
    <>
      <Stack screenOptions={{ ...chrome, headerShown: true }}>
        {["add-computer", "command", "vault-new", "new-bot", "templates/share"].map((form) => (
          <Stack.Screen key={form} name={form} options={{ presentation: "modal" }} />
        ))}
      </Stack>
      <Toast />
    </>
  );
}
