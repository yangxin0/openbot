// A bot's computer in detail, from Fix or Add on its computer (the canvas's "You on a phone", Fix and Add on a
// bot's computer): the details You shows (computer-details.tsx), in the bot's sheet.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useStore } from "../../../../../../src/client/store.ts";
import { ComputerDetails } from "../../../computer-details.tsx";
import { Page } from "../../../rows.tsx";

export default function ItsComputer() {
  const { id, cid } = useLocalSearchParams<{ id: string; cid: string }>();
  const name = useStore((s) => s.computers.find((x) => x.id === cid)?.name ?? "");
  return (
    <>
      <Stack.Screen options={{ title: name }} />
      <Page>
        <ComputerDetails
          computerId={cid}
          onCommand={(cmd) => router.push({ pathname: "/page/[id]/command" as never, params: { ...cmd, id, computer: cid } })}
          onRemoved={() => router.back()}
        />
      </Page>
    </>
  );
}
