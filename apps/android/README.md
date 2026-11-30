# OpenBot for Android

Kotlin app around your OpenBot server's web app (its phone layout): OpenBot in the share sheet,
launcher shortcuts "Ask <bot>", push notifications through FCM with Allow and Deny on approvals,
and an optional fingerprint, face or screen-lock check.

## Build

Needs JDK 21, the Android SDK and Gradle 9.9 (or open the folder in Android Studio):

```sh
cd apps/android
gradle :app:assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
```

## Push notifications

Push goes through Google's FCM, so the app and the server need the same Firebase project: put
its settings in `gradle.properties` (`openbot.fcm.projectId`, `appId`, `apiKey`, `senderId`, or
`OPENBOT_FCM_*` environment variables) and give the server the project's service account file
(`OPENBOT_FCM_SERVICE_ACCOUNT`). Without them the app works and shows what happened when you
open it.

## Releases

On a `v*` tag the release workflow builds the release APK and attaches it to the GitHub
release. It signs when these secrets are set: `ANDROID_KEYSTORE` (the keystore, base64),
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`; the Firebase settings
come from `FCM_PROJECT_ID`, `FCM_APP_ID`, `FCM_API_KEY` and `FCM_SENDER_ID`. Without a keystore
the APK is unsigned and must be signed before it installs.
