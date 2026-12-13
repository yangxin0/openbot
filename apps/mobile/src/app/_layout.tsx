// The phone app's screens (PLAN 160). Signed in to a server: your bots and what opens from them; else your
// server, then signing in (the canvas's "Signing in on a phone"). The system draws each screen's chrome:
// it slides in, and a swipe from the edge goes back.

import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, useFonts } from "@expo-google-fonts/inter";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useRootNavigationState } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { useColorScheme } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { getState, loadSession, setState, useStore } from "../../../../src/client/store.ts";
import { applySavedTheme } from "../appearance.ts";
import { useChrome } from "../chrome.ts";
import { useLock } from "../lock.ts";
import { setUpNotifications, useAskAfterSigningIn, useNotificationAnswers } from "../notifications.ts";
import { dropSession, useServers } from "../servers.ts";
import { useSharing } from "../sharing.ts";
import { useShortcuts } from "../shortcuts.ts";
import { useColors } from "../theme.ts";
import { Toast } from "../toast.tsx";

void SplashScreen.preventAutoHideAsync();
// The theme chosen on this phone, before anything is drawn; how notifications show and are answered.
applySavedTheme();
setUpNotifications();

export default function Root() {
  const [fonts] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold });
  const { current } = useServers();
  const user = useStore((s) => s.user);
  const c = useColors();
  const scheme = useColorScheme();
  const chrome = useChrome();
  const signedIn = !!current?.signedIn;
  const ready = !!useRootNavigationState()?.key && !!fonts;
  // The lock first: a chat a notification opens waits for it (lock.ts's afterUnlock).
  useLock(ready);
  useNotificationAnswers(ready);
  useAskAfterSigningIn();
  useSharing(ready, signedIn);
  useShortcuts(ready, signedIn);

  // Signed in: what the phone saved shows at once, then the server's (the store's loadSession).
  useEffect(() => {
    if (signedIn && getState().user === undefined) void loadSession().catch(() => {});
  }, [signedIn]);

  // The server no longer knows this session (signed out here or elsewhere, or expired): sign in again. Nobody is
  // known then (undefined, not null): signing in loads the session, and the new one is not dropped as this was.
  useEffect(() => {
    if (signedIn && user === null && current) {
      setState({ user: undefined });
      void dropSession(current.origin);
    }
  }, [signedIn, user, current]);

  useEffect(() => {
    if (fonts) void SplashScreen.hideAsync();
  }, [fonts]);
  if (!fonts) return null;

  // The system's theme for its own chrome (glass buttons flicker and screens flash white without it).
  const theme = scheme === "light" ? DefaultTheme : DarkTheme;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <ThemeProvider value={{ ...theme, colors: { ...theme.colors, background: c.main, card: c.main, text: c.text, border: c.line } }}>
          <StatusBar style={scheme === "light" ? "dark" : "light"} />
          <Stack screenOptions={{ ...chrome, headerShown: false, headerTitleStyle: { ...chrome.headerTitleStyle, fontSize: 15 } }}>
            {/* Where a screen not allowed now goes, said here: Expo Router's own choice is the first other route by
              file name (that was the lock, so the app opened locked). */}
            <Stack.Protected guard={signedIn} redirectTo={{ name: "server" }}>
              <Stack.Screen name="index" />
              <Stack.Screen name="bots/[id]" />
              {/* A bot's page and its parts, on a sheet of the system's over the chat (app/page). */}
              <Stack.Screen name="page" options={{ presentation: "modal" }} />
              {/* A picture over everything, and a file's text on a sheet, from a chat (app/picture.tsx, app/file.tsx). */}
              <Stack.Screen name="picture" options={{ presentation: "fullScreenModal", animation: "fade", headerShown: false }} />
              {/* What another app shared, to send to a bot: a sheet with the system's top bar (app/share.tsx). */}
              <Stack.Screen
                name="share"
                options={{ presentation: "modal", headerShown: true, headerTitleStyle: chrome.headerTitleStyle }}
              />
              {/* The live view over everything: the web app's own, in a web view (app/watch.tsx). */}
              <Stack.Screen name="watch" options={{ presentation: "fullScreenModal", headerShown: false }} />
              <Stack.Screen name="file" options={{ presentation: "modal", headerShown: true, headerTitleStyle: chrome.headerTitleStyle }} />
              {/* You, from your initial on your bots: a sheet with a stack of its own (app/you). */}
              <Stack.Screen name="you" options={{ presentation: "modal" }} />
              {/* A new bot, from + on your bots: a sheet with the system's top bar (Cancel and Create). */}
              <Stack.Screen
                name="new-bot"
                options={{ presentation: "modal", headerShown: true, headerTitleStyle: chrome.headerTitleStyle }}
              />
              <Stack.Screen
                name="name"
                options={{
                  headerShown: true,
                  presentation: "formSheet",
                  sheetAllowedDetents: [0.4],
                  sheetGrabberVisible: true,
                  headerTransparent: false,
                }}
              />
            </Stack.Protected>
            <Stack.Protected guard={!signedIn} redirectTo={{ name: "index" }}>
              <Stack.Screen name="server" />
              <Stack.Screen name="sign-in" options={{ headerShown: true }} />
            </Stack.Protected>
            {/* The lock, over everything until it is unlocked (app/locked.tsx). */}
            <Stack.Screen name="locked" options={{ presentation: "fullScreenModal", gestureEnabled: false, animation: "fade" }} />
          </Stack>
          <Toast />
        </ThemeProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
