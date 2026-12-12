// A bot's page and its parts (PLAN 160e, the canvas's "A bot's page on a phone"): a stack of its own on a
// sheet of the system's over the chat. Each part opens on its own screen in the sheet, with back at the top;
// a form opens on a sheet over the page. What goes wrong is said here too (the root's toast is under the sheet).

import { Stack } from "expo-router";
import { useChrome } from "../../chrome.ts";
import { Toast } from "../../toast.tsx";

export default function PageLayout() {
  const chrome = useChrome();
  return (
    <>
      <Stack screenOptions={{ ...chrome, headerShown: true }}>
        {["template", "new-routine", "add-channel", "add-computer", "command"].map((form) => (
          <Stack.Screen key={form} name={`[id]/${form}`} options={{ presentation: "modal" }} />
        ))}
      </Stack>
      <Toast />
    </>
  );
}
