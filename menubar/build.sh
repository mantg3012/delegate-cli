#!/bin/sh
# Build "Delegate Bar.app" into menubar/build. Needs the Xcode command line tools, node, ag and cdx.
# shortcut: the folders of node, ag, cdx, codex and claude are stored in the app; build again after moving or upgrading Node.
set -e
cd "$(dirname "$0")"
DIRS=
for c in node ag cdx codex claude; do
  f=$(command -v $c) || { case $c in codex|claude) continue;; esac; echo "build: $c not found on PATH (run install.sh first)" >&2; exit 1; }
  DIRS="$DIRS${DIRS:+:}$(dirname "$f")"
done
APP="build/Delegate Bar.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp ../skills/delegate/references/approve-ios.txt "$APP/Contents/Resources/approve.txt"
swiftc -O -target "$(uname -m)-apple-macosx14.0" *.swift -o "$APP/Contents/MacOS/DelegateBar"
P="$APP/Contents/Info.plist"
plutil -create xml1 "$P"
for kv in CFBundleExecutable=DelegateBar CFBundleIdentifier=local.delegate-bar "CFBundleName=Delegate Bar" CFBundlePackageType=APPL CFBundleShortVersionString=1.0 LSMinimumSystemVersion=14.0 "DelegatePath=$DIRS"; do
  plutil -insert "${kv%%=*}" -string "${kv#*=}" "$P"
done
plutil -insert LSUIElement -bool true "$P"
codesign --force --sign - "$APP"
"$APP/Contents/MacOS/DelegateBar" --selftest
# `open` only brings a running copy forward, so quit the old one
pkill -f "$PWD/$APP/Contents/MacOS/DelegateBar" || true
echo "built: $PWD/$APP"
