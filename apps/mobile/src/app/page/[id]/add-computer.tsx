// Add a computer, from Change on a bot's computer: the pairing sheet (pairing.tsx); the bot moves to it.

import { useLocalSearchParams } from "expo-router";
import { Pairing } from "../../../pairing.tsx";

export default function AddComputer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Pairing botId={id} />;
}
