// Signing in to a server (the canvas's "Signing in on a phone"): username and password, as the web app
// asks; Create an account when the server lets people sign up. The session the server gives this app is
// kept in the keychain (servers.ts), and the app opens your bots.

import { Stack, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, type TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { errorText } from "../../../../src/client/api.ts";
import { serverName } from "../address.ts";
import { askAfterSigningIn } from "../notifications.ts";
import { keepSession } from "../servers.ts";
import { FONT, useColors } from "../theme.ts";
import { Field, MainButton, NamePill, PlainButton, Wrong } from "../ui.tsx";

/** How long the server may take to answer a sign-in. */
const ANSWER_MS = 20_000;

/** Asks the server without a session (none is kept yet). */
async function ask(origin: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ANSWER_MS);
  try {
    const res = await fetch(origin + path, {
      method,
      credentials: "omit",
      signal: stop.signal,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  } finally {
    clearTimeout(timer);
  }
}

export default function SignIn() {
  const { origin } = useLocalSearchParams<{ origin: string }>();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const password = useRef<ComponentRef<typeof TextInput>>(null);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [signupOpen, setSignupOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [secret, setSecret] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Whether this server lets people make an account (the first one becomes its admin).
  useEffect(() => {
    ask(origin, "GET", "/api/session")
      .then(({ data }) => {
        setSignupOpen(!!data?.signupOpen);
        if (data?.signupOpen) setMode("signup");
      })
      .catch(() => {});
  }, [origin]);

  /** `password`: what its field holds on Return; the state may not have every key yet. */
  async function submit(password = secret) {
    setBusy(true);
    setWrong(null);
    try {
      const { status, data } = await ask(origin, "POST", mode === "signup" ? "/api/users" : "/api/session", { username, password });
      if (status === 201 && typeof data?.token === "string") {
        askAfterSigningIn();
        return keepSession(origin, data.token);
      }
      setWrong(data?.error ?? `The server answered ${status}.`);
    } catch (err) {
      // Only a request that did not reach the server says so (a TypeError, or one that took too long).
      const unreached = err instanceof TypeError || (err instanceof Error && err.name === "AbortError");
      setWrong(unreached ? `No OpenBot server answers at ${origin}.` : errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const title = mode === "signup" ? "Create an account" : "Sign in";
  return (
    <>
      <Stack.Screen options={{ title: serverName(origin), headerTitle: () => <NamePill>{serverName(origin)}</NamePill> }} />
      <ScrollView
        style={{ backgroundColor: c.main }}
        contentContainerStyle={[styles.page, { paddingTop: insets.top + 78, paddingBottom: insets.bottom + 24 }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <Text style={[styles.title, { color: c.text }]} accessibilityRole="header">
          {title}
        </Text>
        <View style={styles.form}>
          <Field
            label="Username"
            value={username}
            onChangeText={setUsername}
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="username"
            autoComplete="username"
            returnKeyType="next"
            onSubmitEditing={() => password.current?.focus()}
            submitBehavior="submit"
          />
          <Field
            ref={password}
            label="Password"
            value={secret}
            onChangeText={(t) => {
              setSecret(t);
              setWrong(null);
            }}
            wrong={!!wrong}
            secureTextEntry
            textContentType={mode === "signup" ? "newPassword" : "password"}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            returnKeyType="go"
            onSubmitEditing={(e) => void submit(e.nativeEvent.text)}
          />
          {wrong ? <Wrong>{wrong}</Wrong> : null}
          <MainButton label={title} busy={busy} disabled={!username || !secret} onPress={() => void submit()} />
          {signupOpen ? (
            <PlainButton
              label={mode === "signup" ? "I have an account" : "Create an account"}
              onPress={() => setMode(mode === "signup" ? "signin" : "signup")}
            />
          ) : null}
        </View>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, gap: 16 },
  title: { fontFamily: FONT.semibold, fontSize: 28, letterSpacing: -0.6, paddingHorizontal: 4 },
  form: { gap: 10 },
});
