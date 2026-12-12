// This server (the canvas's "You on a phone", This server): its version, its address and its model providers,
// with the web app's note. The server console itself stays in the web app.

import { Stack } from "expo-router";
import { useStore } from "../../../../../src/client/store.ts";
import { Card, Hint, Page, Row } from "../../rows.tsx";

export default function ThisServer() {
  const config = useStore((s) => s.config);
  return (
    <>
      <Stack.Screen options={{ title: "This server" }} />
      <Page>
        <Card>
          <Row label="Version" value={config?.version ?? ""} />
          <Row label="Address" value={config?.publicUrl.replace(/^https?:\/\//, "") ?? ""} />
          <Row label="Model providers" value={config?.providers.join(", ") ?? ""} last />
        </Card>
        <Hint>The server's admin manages accounts, models and keys in the server console.</Hint>
      </Page>
    </>
  );
}
