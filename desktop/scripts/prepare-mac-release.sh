#!/usr/bin/env bash
# Each task owns a different output directory. The builder consumes them only after all succeed.
set -euo pipefail
cd "$(dirname "$0")/../.."
pids=()
(npm --prefix tangu-agent ci --no-audit --no-fund && npm --prefix tangu-agent run build && node tangu-agent/scripts/check-dist-lf.mjs tangu-agent/dist) &
pids+=("$!")
(npm --prefix web ci --no-audit --no-fund) &
web_pid=$!
for runtime in python node git office; do
  node "desktop/build/fetch-$runtime.cjs" darwin arm64 &
  pids+=("$!")
done
npm --prefix desktop ci --no-audit --no-fund
wait "$web_pid"
# The web build temporarily installs a repository-level resolution link. Finish it
# before resolving the desktop renderer's imports.
npm --prefix desktop run build:unitweb
npm --prefix desktop run build
for pid in "${pids[@]}"; do wait "$pid"; done
printf 'FORSION_PREPARED_MAC_RUNTIMES=%s/%s\n' "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" >> "$GITHUB_ENV"
