#!/usr/bin/env bash
set -euo pipefail
name=$(node -p "require('./products/forsion.json').productName")
app="dist/mac-arm64/$name.app"
version=$(node -p "require('./package.json').version")
prefix=$(node -p "require('./products/forsion.json').artifactPrefix + require('./build/distribution.cjs').artifactSuffix")
zip="dist/$prefix-$version-arm64.zip"
x=$(mktemp -d "$RUNNER_TEMP/zip-check.XXXXXXXX")
trap 'rm -rf "$x"' EXIT
ditto -x -k "$zip" "$x"
apps=("$x"/*.app)
[[ ${#apps[@]} == 1 && "${apps[0]}" == "$x/$name.app" && -d "${apps[0]}" ]] || { echo "::error::Expected exactly $name.app in $zip"; exit 1; }
id=$(node -p "require('./products/forsion.json').appId")
for candidate in "$app" "${apps[0]}"; do
  [[ $(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$candidate/Contents/Info.plist") == "$id" ]] || { echo "::error::Wrong bundle ID in $candidate"; exit 1; }
  [[ $(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$candidate/Contents/Info.plist") == "$version" ]] || { echo "::error::Wrong app version in $candidate"; exit 1; }
  bash scripts/verify-mac-app.sh "$candidate"
done
# A verified CodeDirectory hash binds the executable, Info.plist and sealed resources.
signed_hash() {
  codesign -dv --verbose=4 "$1" 2>&1 | sed -n 's/^CDHash=//p'
}
expected=$(signed_hash "$app")
[[ -n "$expected" && "$(signed_hash "${apps[0]}")" == "$expected" ]] || { echo "::error::Update ZIP does not contain the signed build"; exit 1; }
