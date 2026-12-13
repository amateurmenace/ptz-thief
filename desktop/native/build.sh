#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
sdk="native/sdk"
app="$1/PTZ Thief Frame Check.app"
mkdir -p "$app/Contents/MacOS"
cat >"$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>studio.ptzthief.framecheck</string>
<key>CFBundleName</key><string>PTZ Thief Frame Check</string>
<key>CFBundleExecutable</key><string>FrameCheck</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
<key>NSCameraUsageDescription</key><string>Preview Camera 6 on ATEM Thunderbolt Out and compare preset snapshots. No audio or video recording.</string>
</dict></plist>
PLIST
os_sdk=/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
[ -d "$os_sdk" ] || os_sdk="$(xcrun --show-sdk-path)"
/usr/bin/clang++ -isysroot "$os_sdk" -arch arm64 -arch x86_64 -mmacosx-version-min=14.0 -std=c++17 -O2 -Wall -fobjc-arc -I "$sdk" native/framing.mm "$sdk/BMDSwitcherAPIDispatch.cpp" -framework CoreGraphics -framework ImageIO -framework AVFoundation -framework Foundation -framework CoreMedia -framework CoreVideo -framework CoreFoundation -o "$app/Contents/MacOS/FrameCheck"
/usr/bin/codesign --force --sign - "$app"

/usr/bin/python3 engine/bigptz/image_control.py > "$1/image.inc"
/usr/bin/clang++ -isysroot "$os_sdk" -arch arm64 -arch x86_64 -mmacosx-version-min=14.0 -std=c++17 -O2 -fblocks -framework Network -I "$sdk" -I "$1" native/bridge.cpp "$sdk/BMDSwitcherAPIDispatch.cpp" -framework CoreFoundation -o "$1/atem-focus"
rm "$1/image.inc"
/usr/bin/codesign --force --sign - "$1/atem-focus"
