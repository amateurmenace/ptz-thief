#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
version=$(cat VERSION)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
shasum -a 256 -c SHA256SUMS.txt
dry=0
if [[ "$#" -eq 1 && "$1" == "--rehearse" ]]; then
  dry=1
  identity=-
  timestamp=--timestamp=none
else
  echo 'Select a Developer ID Application identity on this Mac.'
  security find-identity -v -p codesigning | grep 'Developer ID Application:' || { echo 'No Developer ID Application identity found.';exit 1; }
  read -r -p 'Paste its 40-character identity hash (public) and press Return. ' identity
  [[ "$identity" =~ ^[a-fA-F0-9]{40}$ ]]
  security find-identity -v -p codesigning | grep 'Developer ID Application:' | grep -iF "$identity" >/dev/null
  timestamp=--timestamp
fi
work=$(mktemp -d "${TMPDIR%/}/ptz-signing.XXXXXXXX")
work=$(cd "$work" && pwd -P)
disk="$work/disk"
mkdir "$disk" "$work/payload"
cleanup() {
  if [[ -e "$disk/PTZ Thief.app" ]]; then hdiutil detach "$disk" -quiet || return 1; fi
  rm -rf "$work"
}
trap cleanup EXIT
hdiutil attach "PTZ-Thief-$version-macOS-universal.dmg" -readonly -nobrowse -mountpoint "$disk" -quiet
app="$work/payload/PTZ Thief.app"
ditto --noextattr --noqtn "$disk/PTZ Thief.app" "$app"
hdiutil detach "$disk" -quiet
[[ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" == "$version" ]]
[[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == studio.ptzthief.desktop ]]
codesign --verify --deep --strict "$app"
runtime="$app/Contents/Resources/runtime"
frameworks="$app/Contents/Frameworks"
sign() {
  local item="$1"
  shift
  if [[ $dry == 1 ]]; then
    # An ad-hoc rehearsal has no Team ID for hardened library validation.
    # No output from this rehearsal is kept or distributed.
    codesign --force --sign - --timestamp=none "$item"
  else
    codesign --force --sign "$identity" "$timestamp" --options runtime "$@" "$item"
  fi
}
# Sign leaf binaries before the code that contains them.
while IFS= read -r -d '' binary; do
  sign "$binary"
done < <(find "$runtime" "$frameworks" -type f \( -name '*.dylib' -o -name '*.so' -o -name chrome_crashpad_handler -o -name app_shim_loader -o -name ShipIt \) -print0)
sign "$runtime/Python"
sign "$runtime/ptz-worker"
sign "$runtime/atem-focus" --entitlements atem.plist
sign "$runtime/PTZ Thief Frame Check.app" --entitlements frame.plist
for framework in "$frameworks"/*.framework; do sign "$framework"; done
for helper in "$frameworks"/*.app; do
  case "$helper" in
    *'(Renderer).app') sign "$helper" --entitlements jit.plist ;;
    *) sign "$helper" ;;
  esac
done
sign "$app" --entitlements main.plist
codesign --verify --deep --strict --verbose=2 "$app"
"$app/Contents/MacOS/PTZ Thief" --self-check --user-data-dir="$work/test"
if [[ $dry == 1 ]];then echo 'Local signature rehearsal and isolated launch passed. No files uploaded.';exit 0;fi
ln -s /Applications "$work/payload/Applications"
out="$PWD/Signed-$(date +%Y%m%d-%H%M%S)"
mkdir "$out"
dmg="$out/PTZ-Thief-$version-macOS-universal.dmg"
hdiutil create -quiet -fs HFS+ -volname 'PTZ Thief' -srcfolder "$work/payload" -format UDZO "$dmg"
codesign --force --timestamp --sign "$identity" --identifier studio.ptzthief.desktop.disk "$dmg"
codesign --verify --strict "$dmg"
echo 'The disk image has a Developer ID signature. It still needs notarization.'
read -r -p 'Enter your existing notarytool keychain profile name, or press Return to keep the signed image locally. ' profile
if [[ -z "$profile" ]]; then echo "$dmg";exit 0;fi
echo "Apple will receive this disk image for notarization: $dmg"
read -r -p 'Type SUBMIT to send this image to Apple. ' choice
[[ "$choice" == SUBMIT ]] || exit 0
xcrun notarytool submit "$dmg" --keychain-profile "$profile" --wait --output-format plist > "$out/notary-result.plist"
[[ "$(plutil -extract status raw "$out/notary-result.plist")" == Accepted ]] || { echo 'Check notary-result.plist before distribution.';exit 1; }
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
hdiutil verify -quiet "$dmg"
hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$disk" -quiet
spctl --assess --type execute --verbose=2 "$disk/PTZ Thief.app"
hdiutil detach "$disk" -quiet
(cd "$out" && shasum -a 256 *.dmg > SHA256SUMS.txt)
echo "Notarized and verified $dmg"
