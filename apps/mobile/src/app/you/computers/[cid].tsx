// A computer of yours, from your computers in You: its details (computer-details.tsx); a command to run there
// opens on a sheet over it.

import { router, Stack, useLocalSearchParams } from "expo-router";
import { useStore } from "../../../../../../src/client/store.ts";
import { ComputerDetails } from "../../../computer-details.tsx";
import { Page } from "../../../rows.tsx";

export default function YourComputer() {
  const { cid } = useLocalSearchParams<{ cid: string }>();
  const name = useStore((s) => s.computers.find((x) => x.id === cid)?.name ?? "");
  return (
    <>
      <Stack.Screen options={{ title: name }} />
      <Page>
        <ComputerDetails
          computerId={cid}
          onCommand={(cmd) => router.push({ pathname: "/you/command" as never, params: { ...cmd, computer: cid } })}
          onRemoved={() => router.back()}
        />
      </Page>
    </>
  );
}
