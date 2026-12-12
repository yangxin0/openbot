// A vault item's use log (the canvas's "You on a phone", Use log): each use, its bot, what came of it and in
// which tool, and when.

import { Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { api, errorText } from "../../../../../../src/client/api.ts";
import { toast } from "../../../../../../src/client/store.ts";
import { timeAgo } from "../../../../../../src/client/transcript.ts";
import { VAULT_OUTCOME } from "../../../../../../src/client/vault.ts";
import type { VaultUseDTO } from "../../../../../../src/shared/api.ts";
import { Card, Hint, Page, Row } from "../../../rows.tsx";

export default function VaultUses() {
  const { vid } = useLocalSearchParams<{ vid: string; name: string }>();
  const [uses, setUses] = useState<VaultUseDTO[] | null>(null);
  useEffect(() => {
    api
      .get<VaultUseDTO[]>(`/api/vault/${vid}/uses`)
      .then(setUses)
      .catch((err) => toast(errorText(err)));
  }, [vid]);
  return (
    <>
      <Stack.Screen options={{ title: "Use log" }} />
      <Page>
        {uses?.length ? (
          <Card>
            {uses.map((u, i) => (
              <Row
                key={u.id}
                label={u.botName}
                sub={`${VAULT_OUTCOME[u.outcome]} in ${u.tool}, ${timeAgo(u.createdAt)}`}
                last={i === uses.length - 1}
              />
            ))}
          </Card>
        ) : uses ? (
          <Hint>No bot has used it yet.</Hint>
        ) : null}
      </Page>
    </>
  );
}
