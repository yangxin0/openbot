// app.json, with what a build changes through its environment:
// - a team's own iPhone build (scripts/iphone.ts sets OPENBOT_BUNDLE and OPENBOT_APPLE_TEAM): its app identifier,
//   which its share extension and App Group follow (dev.openbot.app.<team>.share-extension,
//   group.dev.openbot.app.<team>), and its team in the project's own settings: Xcode's signing registers the App
//   Group only from there, never from xcodebuild's command line. Identifiers and App Group names are unique across
//   all teams;
// - a release (.github/workflows/release.yml): its version (OPENBOT_VERSION) and build number (OPENBOT_BUILD), and
//   Firebase's google-services.json for Android's push when the maintainers set one up (OPENBOT_GOOGLE_SERVICES,
//   written by scripts/google-services.ts).

import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => {
  const env = process.env;
  const bundle = env.OPENBOT_BUNDLE;
  const team = env.OPENBOT_APPLE_TEAM;
  const build = env.OPENBOT_BUILD;
  return {
    ...config,
    ...(env.OPENBOT_VERSION ? { version: env.OPENBOT_VERSION } : {}),
    ios: {
      ...config.ios,
      ...(bundle ? { bundleIdentifier: bundle } : {}),
      ...(team ? { appleTeamId: team } : {}),
      ...(build ? { buildNumber: build } : {}),
    },
    android: {
      ...config.android,
      ...(build ? { versionCode: Number(build) } : {}),
      ...(env.OPENBOT_GOOGLE_SERVICES ? { googleServicesFile: env.OPENBOT_GOOGLE_SERVICES } : {}),
    },
  } as ExpoConfig;
};
