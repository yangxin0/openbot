// Watching a bot work and taking control (PLAN 160g2, the canvas's "Watching on a phone"): the web app's own live
// view of this server, alone in a web view over everything (one live view for every app). A page ticket signs the
// web view in: it goes in a header of the web view's first request (no link can send it), and the server sets this
// phone's session there as a cookie no script reads, then goes to the live view (`?window=watch`). The web view
// keeps nothing when it closes (incognito) and opens nothing but this server: a link elsewhere does nothing (never
// another app). The page says when its live view closes, or that it cannot show it; a page that does not load, or
// whose process ends, closes the screen too: it has no other way out.
//
// It sees and drives a person's screen: a second reader before it is installed (AGENTS.md).

import { router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { api, errorText } from "../../../../src/client/api.ts";
import { toast } from "../../../../src/client/store.ts";
import { sameServer } from "../same-server.ts";
import { currentServer } from "../servers.ts";

/** The live view's ground (the web app's .live-dialog), dark in both themes. */
const GROUND = "#141414";

export default function Watch() {
  const { id, part, tab, agent, take } = useLocalSearchParams<{ id: string; part: string; tab?: string; agent?: string; take?: string }>();
  const insets = useSafeAreaInsets();
  const origin = currentServer()?.origin ?? "";
  const [opened, setOpened] = useState<{ url: string; ticket: string } | null>(null);

  useEffect(() => {
    const q = new URLSearchParams({ window: "watch", part });
    for (const [k, v] of Object.entries({ tab, agent, take })) if (v) q.set(k, v);
    let gone = false;
    api
      .post<{ url: string; ticket: string }>("/api/page-tickets", { to: `/?${q}#/bots/${id}` })
      .then((made) => {
        if (!gone) setOpened({ url: origin + made.url, ticket: made.ticket });
      })
      .catch((err) => {
        toast(errorText(err));
        if (!gone) router.back();
      });
    return () => {
      gone = true;
    };
  }, [id, part, tab, agent, take, origin]);

  /** It could not show the live view: back where it was opened, with the reason. */
  const failed = () => {
    toast("The live view could not open. Try again.");
    router.back();
  };
  const said = (e: WebViewMessageEvent) => {
    if (e.nativeEvent.data === "close") router.back();
    else if (e.nativeEvent.data === "failed") failed();
  };
  return (
    <View style={[styles.page, { paddingTop: insets.top }]}>
      <StatusBar style="light" />
      {opened ? (
        <WebView
          source={{ uri: opened.url, headers: { "x-openbot-page-ticket": opened.ticket } }}
          incognito
          // Every address passes the library's list (one it refuses goes to another app by Linking); this screen's
          // own check refuses all but this server's.
          originWhitelist={["*"]}
          onShouldStartLoadWithRequest={(r) => sameServer(origin, r.url)}
          onMessage={said}
          // The ticket was used or ran out, the page did not load, or its process ended: nothing to show.
          onHttpError={(e) => {
            if (e.nativeEvent.url.includes("/page-tickets")) failed();
          }}
          onError={failed}
          onContentProcessDidTerminate={failed}
          onRenderProcessGone={failed}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          mediaCapturePermissionGrantType="deny"
          allowsBackForwardNavigationGestures={false}
          allowsLinkPreview={false}
          javaScriptCanOpenWindowsAutomatically={false}
          setSupportMultipleWindows={false}
          bounces={false}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          style={styles.web}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: GROUND },
  web: { flex: 1, backgroundColor: GROUND },
});
