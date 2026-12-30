#!/usr/bin/env bash
# Each task owns a different output directory. The builder consumes them only after all succeed.
set -euo pipefail
# Give each owned task a process group, so cancellation also stops its npm children.
set -m
artifact_token=$GITHUB_TOKEN
unset GITHUB_TOKEN GH_TOKEN
cd "$(dirname "$0")/../.."
cleanup() {
  local pid
  for pid in $(jobs -pr); do kill -TERM -- "-$pid" 2>/dev/null || true; done
  wait || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM
pids=()
(npm --prefix tangu-agent ci --no-audit --no-fund && npm --prefix tangu-agent run build && cargo build --release --manifest-path tangu-agent/native/image-worker/Cargo.toml && node tangu-agent/scripts/check-dist-lf.mjs tangu-agent/dist) &
pids+=("$!")
for runtime in python node git office; do
  node "desktop/build/fetch-$runtime.cjs" darwin arm64 &
  pids+=("$!")
done
npm --prefix desktop ci --no-audit --no-fund
# The Linux build of the same variant starts at dispatch. Native preparation runs
# while it compiles. A delayed producer or a rerun of only the Mac job can build locally.
bundle=$(mktemp -d "$RUNNER_TEMP/forsion-shell.XXXXXXXX")
shared=false
for ((attempt=0; attempt<20; attempt++)); do
  if GH_TOKEN="$artifact_token" gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts?name=$SHELL_ARTIFACT" \
      --jq '.artifacts[] | select(.expired == false) | .id' | grep -E '^[0-9]+$' > /dev/null; then
    if GH_TOKEN="$artifact_token" gh run download "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY" --name "$SHELL_ARTIFACT" --dir "$bundle" &&
        [[ -s "$bundle/desktop/out/main/main.js" && -s "$bundle/desktop/unit-web-dist/index.html" && -s "$bundle/tangu-agent/ui/main.js" ]]; then
      test ! -e desktop/out
      test ! -e desktop/unit-web-dist
      mkdir -p tangu-agent/ui
      mv "$bundle/desktop/out" desktop/out
      mv "$bundle/desktop/unit-web-dist" desktop/unit-web-dist
      mv "$bundle/tangu-agent/ui/main.js" tangu-agent/ui/main.js
      shared=true
    fi
    break
  fi
  sleep 5
done
if [[ "$shared" == true ]]; then
  echo "Using $SHELL_ARTIFACT from producer run $GITHUB_RUN_ID"
else
  echo 'Building the desktop and web bundles on the Mac runner'
  # The renderer bundle needs more than the default heap (about 2 GB) on a Mac runner.
  export NODE_OPTIONS=--max-old-space-size=4096
  npm --prefix desktop run build:unitweb
  npm --prefix desktop run build
fi
for pid in "${pids[@]}"; do wait "$pid"; done
printf 'FORSION_PREPARED_MAC_RUNTIMES=%s/%s\n' "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" >> "$GITHUB_ENV"
