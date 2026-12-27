#!/bin/sh
# Reproduces a hosted Unit with a generated 821-file / 303 MB vault on 1 core and 320 MB, and measures how a page loads through the relay.
#
#   DIST=<dir> IMAGE=<image> OUT=<dir> scripts/unit-boot-stall/bench.sh first-sync   empty Unit; a page loads while the vault downloads and is indexed
#   …                                                              cold-start   the same Unit after its folder was packed, deleted and unpacked again
#   …                                                              restart      the same Unit, files left in place
#   …                                                              page         load the page once more, Unit left as it is
#   …                                                              verify       every vault file against the cloud, byte for byte, and no write reached the cloud
#   …                                                              timeline     CPU, longest loop delay and memory per second, then per process
#   …                                                              clean        remove the containers, network and volume made here
#
#   DIST   a folder or Docker volume with unit/ (output of unit/build.mjs, with plugins/) and extend/ (a built sync plugin), for the container's architecture
#   IMAGE  has node 22, tar and runsc, plus /bundle/rootfs with node in it; with SANDBOX=none any node image will do and the Unit runs without gVisor
#   OUT    probe output and the cloud log
#   PAGE_AT=20       first-sync: seconds after the Unit answers before the page loads
#   PROFILE=60-90    CPU profile between these seconds of the Unit's life; read it with profile.mjs
#   DISK_MB=         limit the Unit's disk to this many MB/s (needs DISK_DEV, the device behind Docker's volumes)
set -e
here=$(cd "$(dirname "$0")" && pwd)
: "${OUT:?set OUT}" "${IMAGE:=node:22-bookworm-slim}" "${PAGE_AT:=20}" "${SECONDS_MEASURED:=60}"
mkdir -p "$OUT/probe"
in_cloud() { docker exec ubs-cloud node "$@"; }
state() { docker run --rm -v ubs-state:/state --entrypoint sh "$IMAGE" -c "$1"; }
cloud() {
  docker network inspect ubs >/dev/null 2>&1 || docker network create ubs >/dev/null
  docker rm -f ubs-cloud >/dev/null 2>&1 || true
  rm -f "$OUT/cloud.log"
  docker run -d --name ubs-cloud --network ubs --network-alias cloud -v "$here:/bench:ro" -v "$OUT:/out" node:22-bookworm-slim node /bench/cloud.mjs --log /out/cloud.log >/dev/null
  until in_cloud -e 'fetch("http://127.0.0.1:4000/bench/state").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; do sleep 1; done
}
unit() {
  docker rm -f ubs-unit >/dev/null 2>&1 || true
  rm -rf "$OUT/probe"; mkdir -p "$OUT/probe"
  [ "$SANDBOX" = none ] && set -- /bench/setup.sh || set -- --privileged /bench/sandbox.sh
  script=$1; [ $# = 2 ] && script=$2 && flags=$1 || flags=
  [ -n "$DISK_MB" ] && flags="$flags --device-write-bps $DISK_DEV:${DISK_MB}mb --device-read-bps $DISK_DEV:${DISK_MB}mb"
  # shellcheck disable=SC2086
  docker run -d --name ubs-unit --network ubs --cpus=1 --memory=320m --memory-swap=820m $flags -e CLOUD_URL=http://cloud:4000 -e PROBE_DIR=/out/probe -e "PROBE_PROFILE=$PROFILE" \
    -v "$here:/bench:ro" -v "$OUT:/out" -v "${DIST:?set DIST}:/dist:ro" -v ubs-state:/state --entrypoint sh "$IMAGE" "$script" >/dev/null
  in_cloud -e '(async () => { const from = Date.now(); for (;;) { try { const r = await fetch("http://127.0.0.1:4000/page/unit/meta", { signal: AbortSignal.timeout(2000) }); if (r.status === 200) break } catch {} await new Promise((r) => setTimeout(r, 200)) } console.log("ready after ms", Date.now() - from) })()'
}
page() { in_cloud /bench/page.mjs --base http://127.0.0.1:4000/page --seconds "$SECONDS_MEASURED"; }
stop() { docker stop -t 30 ubs-unit >/dev/null 2>&1 || true; }
case "$1" in
  first-sync) stop; docker rm -f ubs-unit >/dev/null 2>&1 || true; state 'find /state -mindepth 1 -delete'; cloud; unit; sleep "$PAGE_AT"; page ;;
  cold-start) stop; state 'cd /state && tar -czf /tmp/s.tgz . && find /state -mindepth 1 -delete && tar -xzf /tmp/s.tgz -C /state'; unit; page ;;
  restart) stop; unit; page ;;
  page) page ;;
  verify)
    in_cloud -e 'fetch("http://127.0.0.1:4000/bench/files").then(async (r) => process.stdout.write(await r.text()))' >"$OUT/expected.json"
    docker run --rm -v ubs-state:/state:ro -v "$OUT:/out:ro" -v "$here:/bench:ro" --entrypoint node "$IMAGE" /bench/verify.mjs /state/data/workspace/vault /out/expected.json
    if grep WRITE "$OUT/cloud.log"; then echo 'the Unit wrote to the cloud' >&2; exit 1; fi ;;
  timeline) node "$here/timeline.mjs" "$OUT/probe" ;;
  clean) docker rm -f ubs-unit ubs-cloud >/dev/null 2>&1 || true; docker volume rm ubs-state >/dev/null 2>&1 || true; docker network rm ubs >/dev/null 2>&1 || true ;;
  *) sed -n '2,20p' "$0"; exit 2 ;;
esac
