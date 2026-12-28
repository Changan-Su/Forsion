#!/usr/bin/env bash
# Run each check as soon as the signed bytes it needs are immutable.
set -euo pipefail
set -m
FORSION_MAC_CHECKPOINTS=$(mktemp -d "$RUNNER_TEMP/forsion-mac-checks.XXXXXXXX")
export FORSION_MAC_CHECKPOINTS
cleanup() {
  local pid
  for pid in $(jobs -pr); do kill -TERM -- "-$pid" 2>/dev/null || true; done
  wait || true
  rm -rf "$FORSION_MAC_CHECKPOINTS"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
npx electron-builder --config electron-builder.config.cjs --mac --arm64 --publish never &
builder=$!
unset GITHUB_TOKEN GH_TOKEN CSC_KEYCHAIN APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
wait_for() {
  while [[ ! -f "$FORSION_MAC_CHECKPOINTS/$1" ]]; do
    kill -0 "$builder" 2>/dev/null || { echo "::error::Builder exited before $1"; return 1; }
    sleep 1
  done
}
( wait_for submitted && node scripts/engine-overlay-packaged.check.cjs ) &
engine=$!
( wait_for updater && bash scripts/verify-mac-delivery.sh ) &
updater=$!
# The image is immutable before electron-builder computes its updater blockmap.
( wait_for image && VERIFY_MAC_DMG_SIGNATURE=1 node scripts/penzor-packaged.check.cjs ) &
installed=$!
wait "$builder"
status=0
for check in "engine-overlay:$engine" "updater-zip:$updater" "installer:$installed"; do
  wait "${check##*:}" || { echo "::error::macOS packaged check failed: ${check%%:*}"; status=1; }
done
exit "$status"
