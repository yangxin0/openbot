// Firebase's google-services.json for the Android app's push, from the four values the release workflow keeps as
// secrets (FCM_PROJECT_ID, FCM_APP_ID, FCM_API_KEY, FCM_SENDER_ID, as the Kotlin app had them). The Firebase app must
// be registered for the app's package (dev.openbot.app); the server's FCM service account is of the same project.
//
//   bun scripts/google-services.ts > google-services.json

const env = process.env;
const need = ["FCM_PROJECT_ID", "FCM_APP_ID", "FCM_API_KEY", "FCM_SENDER_ID"].filter((k) => !env[k]);
if (need.length) {
  console.error(`Missing: ${need.join(", ")}`);
  process.exit(2);
}
console.log(
  JSON.stringify(
    {
      project_info: {
        project_number: env.FCM_SENDER_ID,
        project_id: env.FCM_PROJECT_ID,
        storage_bucket: `${env.FCM_PROJECT_ID}.appspot.com`,
      },
      client: [
        {
          client_info: {
            mobilesdk_app_id: env.FCM_APP_ID,
            android_client_info: { package_name: env.OPENBOT_PACKAGE ?? "dev.openbot.app" },
          },
          oauth_client: [],
          api_key: [{ current_key: env.FCM_API_KEY }],
          services: { appinvite_service: { other_platform_oauth_client: [] } },
        },
      ],
      configuration_version: "1",
    },
    null,
    2,
  ),
);
