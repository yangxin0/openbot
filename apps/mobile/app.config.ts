// app.json, with what a team's own iPhone build changes (scripts/iphone.ts sets OPENBOT_BUNDLE and OPENBOT_APPLE_TEAM):
// its app identifier, which its share extension and App Group follow (dev.openbot.app.<team>.share-extension,
// group.dev.openbot.app.<team>), and its team in the project's own settings: Xcode's signing registers the App Group
// only from there, never from xcodebuild's command line. Identifiers and App Group names are unique across all teams.

import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => {
  const bundle = process.env.OPENBOT_BUNDLE;
  const team = process.env.OPENBOT_APPLE_TEAM;
  return {
    ...config,
    ios: { ...config.ios, ...(bundle ? { bundleIdentifier: bundle } : {}), ...(team ? { appleTeamId: team } : {}) },
  } as ExpoConfig;
};
