// app.json, with one change for a team's own iPhone build (scripts/iphone.ts sets OPENBOT_BUNDLE): its app
// identifier, which its share extension and App Group follow (dev.openbot.app.<team>.share-extension,
// group.dev.openbot.app.<team>). Identifiers and App Group names are unique across all of Apple's teams.

import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => {
  const bundle = process.env.OPENBOT_BUNDLE;
  return { ...config, ios: { ...config.ios, ...(bundle ? { bundleIdentifier: bundle } : {}) } } as ExpoConfig;
};
