#!/bin/sh
# OpenBot computer agent installer, served by an OpenBot server.
#   curl -fsSL __SERVER__/install.sh | sh -s -- <pairing-code>
set -eu

SERVER="__SERVER__"
CODE="${1:-}"
if [ -z "$CODE" ]; then
  echo "Usage: curl -fsSL $SERVER/install.sh | sh -s -- <pairing-code>" >&2
  exit 2
fi

case "$(uname -s)" in
  Darwin) OS=darwin ;;
  Linux) OS=linux ;;
  *) echo "This installer supports macOS and Linux. On Windows, download $SERVER/download/openbot-computer-windows-x64.exe" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  arm64 | aarch64) ARCH=arm64 ;;
  *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac

if [ "$(id -u)" = "0" ] && [ "${OPENBOT_ALLOW_ROOT:-}" != "1" ]; then
  echo "Bots run commands as the user who runs this agent. Run the installer as a normal user," >&2
  echo "or set OPENBOT_ALLOW_ROOT=1 if you really want bots to act as root." >&2
  exit 1
fi

BIN_DIR="$HOME/.openbot/bin"
BIN="$BIN_DIR/openbot-computer"
mkdir -p "$BIN_DIR"
echo "Downloading the OpenBot computer agent for $OS-$ARCH..."
curl -fsSL "$SERVER/download/openbot-computer-$OS-$ARCH" -o "$BIN.tmp"
chmod +x "$BIN.tmp"
mv "$BIN.tmp" "$BIN"

"$BIN" join "$SERVER" "$CODE" --no-run

if [ "$OS" = linux ]; then
  # What a Linux server lacks for bots, from its system's own packages: a screen of OpenBot's
  # own where it has none, and what the browser needs. It names every package before it asks
  # for the password, and the computer works without them. (Its input is not this script's:
  # a program that reads would otherwise take the rest of the script.)
  "$BIN" install-packages </dev/null || true
fi

if "$BIN" install-service; then
  echo "Done. The agent runs in the background and starts again after a restart."
else
  echo "Joined, but the background service could not be installed. Start the agent with:" >&2
  echo "  $BIN run" >&2
fi
