# OpenBot desktop app

Electron app for macOS, Windows and Linux: your OpenBot server's web app in a window, native
notifications, a tray icon, and the computer agent built in: signed in, the app is one of your
computers (turn it off per server in the tray or in Settings → Computers).

## Build and run

```sh
bun install                              # in the repository root too (the tests start a server)
cd apps/desktop
bun install
node node_modules/electron/install.js    # Electron downloads its binary on first use
bun run start                            # runs the app from the sources
bun run test                             # unit tests (bun), then the smoke test (node + Playwright)
bun run dist                             # installers in release/ (unsigned unless you sign)
```

Packages bundle the computer agent: build it first with `bun scripts/build-computer.ts <target>` in
the repository root (`darwin-arm64`, `windows-x64`, `linux-x64`, ...).

Settings for tests and special setups: `OPENBOT_DESKTOP_DATA` (where the app keeps its data),
`OPENBOT_DESKTOP_SERVER` (a server to start with), `OPENBOT_NO_UPDATES=1`, `OPENBOT_UPDATE_URL`
(a test update feed), `OPENBOT_COMPUTER_COMMAND` (the agent program, as a JSON array).

## Signing and releases

The release workflow (`.github/workflows/release.yml`) packages the app for every platform when a
`v*` tag is pushed and uploads it with the update feeds (`latest*.yml`) to the GitHub release;
installed apps update from there. It signs when these repository secrets are set:

| Secret                                                     | For                                                 |
| ---------------------------------------------------------- | --------------------------------------------------- |
| `MAC_CERTIFICATE`, `MAC_CERTIFICATE_PASSWORD`              | Developer ID Application certificate (.p12, base64) |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | notarization                                        |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`      | code signing (.pfx, base64)                         |

Without them the packages are unsigned: macOS asks you to allow the app in System Settings,
Privacy & Security (and an unsigned app cannot update itself), Windows SmartScreen asks once
("More info", "Run anyway"), and Linux needs no signing.
