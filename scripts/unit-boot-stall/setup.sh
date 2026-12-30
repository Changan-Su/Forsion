#!/bin/sh
# Runs inside the limited container: makes the Unit once, then runs it. /dist holds unit/ and extend/, /state is a volume.
set -e
main=/dist/unit/main.mjs
if [ ! -f /state/ready ]; then
  rm -rf /state/unit.json /state/data /state/plugins
  node $main init /state --mode local --host 0.0.0.0 --base /web/ --port 3002 >/dev/null
  for id in amadeus tangu calendar automation; do [ -d /dist/unit/plugins/$id ] && node $main install /state/unit.json /dist/unit/plugins/$id >/dev/null; done
  node $main install /state/unit.json /dist/extend >/dev/null
  node -e '
    const fs = require("fs"), f = "/state/unit.json", c = JSON.parse(fs.readFileSync(f, "utf8")), b = (v) => Buffer.from(JSON.stringify(v)).toString("base64url")
    fs.writeFileSync(f, JSON.stringify({ ...c, cloud: { ...c.cloud, syncVault: true, relayedSessions: true } }, null, 2))
    fs.mkdirSync("/state/data/cloud", { recursive: true, mode: 0o700 })
    const token = `${b({ alg: "none" })}.${b({ userId: "bench", exp: 4e9 })}.bench`
    fs.writeFileSync("/state/data/cloud/auth.json", JSON.stringify({ cloudUrl: process.env.CLOUD_URL, token }), { mode: 0o600 })'
  touch /state/ready
fi
# CPU time of every process, from outside the measured one: a frozen event loop cannot report itself, and the engine is a separate process
if [ -n "$PROBE_DIR" ]; then
  (while :; do date +%s; cat /proc/[0-9]*/stat 2>/dev/null; sleep 2; done >"$PROBE_DIR/procs.log") &
fi
exec node --require /bench/probe.cjs $main run /state/unit.json
