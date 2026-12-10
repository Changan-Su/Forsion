#!/usr/bin/env bash
set -euo pipefail
app=$(find dist -maxdepth 2 -name '*.app' -type d | head -1)
test -n "$app" || { echo "no .app under dist/"; exit 1; }
bash scripts/verify-mac-app.sh "$app"
# 应用内自动更新下的是 zip:解出来的 .app 也要过同一套(签名、Gatekeeper、票据),Squirrel.Mac 换包时才认
zip=$(find dist -maxdepth 1 -name '*.zip' | head -1)
test -n "$zip" || { echo "::error::no .zip under dist/ (mac auto-update target missing)"; exit 1; }
x="$RUNNER_TEMP/zip-check"; rm -rf "$x"; mkdir -p "$x"
ditto -x -k "$zip" "$x"
zapp=$(find "$x" -maxdepth 1 -name '*.app' -type d | head -1)
test -n "$zapp" || { echo "::error::no .app inside $zip"; exit 1; }
bash scripts/verify-mac-app.sh "$zapp"
rm -rf "$x"
