// A release APK signed with the maintainers' key when the release workflow has it (OPENBOT_KEYSTORE and its
// passwords, as the Kotlin app read them), and unsigned without it: Expo's project would otherwise sign a release with
// its debug key, which no update could follow.

const { withAppBuildGradle } = require("expo/config-plugins");

const RELEASE_SIGNING = `
        release {
            if (System.getenv("OPENBOT_KEYSTORE")) {
                storeFile file(System.getenv("OPENBOT_KEYSTORE"))
                storePassword System.getenv("OPENBOT_KEYSTORE_PASSWORD")
                keyAlias System.getenv("OPENBOT_KEY_ALIAS")
                keyPassword System.getenv("OPENBOT_KEY_PASSWORD")
            }
        }`;

module.exports = (config) =>
  withAppBuildGradle(config, (c) => {
    let text = c.modResults.contents;
    if (!/signingConfigs\s*\{/.test(text)) throw new Error("plugins/android-signing.js: build.gradle has no signingConfigs");
    text = text.replace(/signingConfigs\s*\{/, (m) => `${m}${RELEASE_SIGNING}`);
    const release = /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/;
    if (!release.test(text)) throw new Error("plugins/android-signing.js: the release build type signs with no debug key to replace");
    text = text.replace(release, `$1signingConfig System.getenv("OPENBOT_KEYSTORE") ? signingConfigs.release : null`);
    c.modResults.contents = text;
    return c;
  });
