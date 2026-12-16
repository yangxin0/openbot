// A bot's picture on the phone: its shape and eyes drawn as the web app draws them (picture-svg.ts), or the
// picture its owner uploaded, round and filled, fetched with the session.

import { Image } from "expo-image";
import { useMemo } from "react";
import { SvgXml } from "react-native-svg";
import { stillPictureSvg } from "../../../src/client/picture-svg.ts";
import { useStore } from "../../../src/client/store.ts";
import type { BotDTO } from "../../../src/shared/api.ts";
import { useServers } from "./servers.ts";

type Pictured = Pick<BotDTO, "id" | "name" | "color" | "pictureStyle" | "shape" | "pictureUrl">;

export function BotPicture({ bot, size }: { bot: Pictured; size: number }) {
  const { current, session } = useServers();
  // Bots' eyes on this phone: every bot looking up, or each its own look.
  const eyes = useStore((s) => s.botEyes);
  const xml = useMemo(() => stillPictureSvg(bot, size, false, eyes), [bot, size, eyes]);
  if (bot.pictureStyle === "image" && bot.pictureUrl && current)
    return (
      <Image
        source={{ uri: current.origin + bot.pictureUrl, headers: session ? { cookie: `openbot_session=${session}` } : undefined }}
        style={{ width: size, height: size, borderRadius: size / 2 }}
        contentFit="cover"
        accessibilityIgnoresInvertColors
      />
    );
  return <SvgXml xml={xml} width={size} height={size} />;
}
