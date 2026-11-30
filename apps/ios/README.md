# OpenBot for iPhone and iPad

Swift app around your OpenBot server's web app (its phone layout): a share extension, "Ask a
bot" in Siri and Shortcuts, push notifications through APNs with Allow and Deny on approvals,
and an optional Face ID check.

## Build and run

```sh
brew install xcodegen
cd apps/ios
xcodegen generate          # OpenBot.xcodeproj from project.yml
open OpenBot.xcodeproj     # choose your team under Signing, then run
```

A simulator build without signing, as CI does:

```sh
xcodebuild -project OpenBot.xcodeproj -scheme OpenBot -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build CODE_SIGNING_ALLOWED=NO build
```

Launch it with `-OpenBotServer http://127.0.0.1:8080` to skip the server picker (tests).

## Push notifications

Push goes through Apple, so the server needs an APNs key of the team that signs the app:
`OPENBOT_APNS_KEY_FILE` (the .p8), `OPENBOT_APNS_KEY_ID`, `OPENBOT_APNS_TEAM_ID`,
`OPENBOT_APNS_TOPIC` (the bundle id, `dev.openbot.ios` unless you change it in project.yml),
and `OPENBOT_APNS_SANDBOX=1` for development builds. Without them the app works and shows what
happened when you open it.

## Releases

On a `v*` tag the release workflow archives the app and uploads it to TestFlight when these
secrets are set (Xcode signs in the cloud): `ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID` (an App
Store Connect API key with the Admin role) and `APPLE_TEAM_ID`. Without them it attaches the
unsigned simulator build to the release.
