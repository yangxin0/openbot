// A bot deleted while you are on one of its screens (here, or on another device): back to your bots, as the
// web app does.

import { router } from "expo-router";
import { useEffect, useRef } from "react";
import type { BotDTO } from "../../../src/shared/api.ts";

export function useLeaveWhenGone(bot: BotDTO | undefined) {
  const seen = useRef(false);
  useEffect(() => {
    if (bot) seen.current = true;
    else if (seen.current) router.dismissTo("/");
  }, [bot]);
}
