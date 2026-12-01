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

### On your iPhone

Connect and pair the iPhone (Developer Mode on), sign Xcode in to your Apple account
(Xcode > Settings > Accounts), then from the repository root:

```sh
bun scripts/ios-device.ts --team <TEAM_ID>             # a paid Apple Developer team
bun scripts/ios-device.ts --team <TEAM_ID> --no-push   # a free (personal) team
bun scripts/ios-device.ts --team <TEAM_ID> --no-push --no-group   # ... before its App Group exists
```

It generates the project, builds Release for the connected iPhone with automatic signing
(registering `dev.openbot.ios`, its share extension and the App Group for your team), installs it
with `devicectl` and starts it. A free team cannot use push notifications, so `--no-push` signs the
app without them; its profiles last 7 days, after which you run the script again. Pick a phone
with `--device <name or UDID>` when more than one is connected.

The App Group (`OPENBOT_APP_GROUP`, which lets the share sheet see your servers) is named per
team, `group.dev.openbot.<team>`, because group names are unique across all teams. From the
command line Xcode does not register a new group for a free team: open `OpenBot.xcodeproj`, pick
the team for both targets and tick the group under Signing & Capabilities once, or sign without
it (`--no-group`: everything works but the share sheet). The first time, trust the developer on
the phone in Settings > General > VPN & Device Management.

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
