#!/bin/bash
# Meridian installer for Apple-silicon Macs.
#   curl -fsSL https://raw.githubusercontent.com/hansenvalueinvesting/meridian-terminal/main/install.sh | bash
# Downloads the newest release, checks it against its published checksum, puts Meridian.app in
# /Applications (or ~/Applications if that is not writable) and opens it.
# Options: MERIDIAN_DIR=/some/folder to install elsewhere, MERIDIAN_NO_OPEN=1 to not open it afterwards.
set -euo pipefail

REPO="hansenvalueinvesting/meridian-terminal"
ASSET="Meridian-darwin-arm64.zip"
BASE="https://github.com/$REPO/releases/latest/download"
fail() { echo "Meridian install failed: $1" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "this installer is for macOS."
[ "$(uname -m)" = "arm64" ] || fail "this build is for Apple-silicon Macs only."

DEST="${MERIDIAN_DIR:-/Applications}"
if [ -z "${MERIDIAN_DIR:-}" ] && [ ! -w "$DEST" ]; then DEST="$HOME/Applications"; fi
mkdir -p "$DEST" || fail "cannot create $DEST."
[ -w "$DEST" ] || fail "cannot write to $DEST."

if pgrep -f "$DEST/Meridian.app/Contents/MacOS/Meridian" >/dev/null 2>&1; then
  fail "Meridian is running. Quit it first, or use UPDATE inside the app."
fi

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP:?}"' EXIT

echo "Downloading Meridian…"
curl -fL --progress-bar -o "$TMP/$ASSET" "$BASE/$ASSET" || fail "download failed."
curl -fsSL -o "$TMP/$ASSET.sha256" "$BASE/$ASSET.sha256" || fail "could not download the checksum."
(cd "$TMP" && shasum -a 256 -c "$ASSET.sha256" >/dev/null 2>&1) || fail "the download does not match its checksum."

/usr/bin/ditto -x -k "$TMP/$ASSET" "$TMP/out" || fail "could not unpack the download."
[ -x "$TMP/out/Meridian.app/Contents/MacOS/Meridian" ] || fail "the download does not contain the app."
VERSION="$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$TMP/out/Meridian.app/Contents/Info.plist" 2>/dev/null || echo "?")"

if [ -d "$DEST/Meridian.app" ]; then rm -rf "${DEST:?}/Meridian.app"; fi
mv "$TMP/out/Meridian.app" "$DEST/Meridian.app" || fail "could not move the app into $DEST."

echo "Installed Meridian $VERSION in $DEST."
if [ -z "${MERIDIAN_NO_OPEN:-}" ]; then /usr/bin/open "$DEST/Meridian.app"; fi
