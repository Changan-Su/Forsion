#!/bin/sh
# Runs setup.sh inside a gVisor sandbox. The outer container carries the CPU and memory limits, as the host cgroup does in production.
# /bundle/rootfs is the sandbox root file system and must contain node.
set -e
cd /bundle; rm -f config.json
# Docker's own DNS is out of reach from the sandbox network
echo "$(getent hosts cloud | cut -d" " -f1) cloud" >> /etc/hosts
runsc spec -- sh /bench/setup.sh
node -e '
  const fs = require("fs"), c = JSON.parse(fs.readFileSync("config.json"))
  c.root = { path: "rootfs", readonly: false }
  Object.assign(c.process, { terminal: false, user: { uid: 0, gid: 0 }, env: ["PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/root", ...["CLOUD_URL", "PROBE_DIR", "PROBE_PROFILE"].map((k) => `${k}=${process.env[k] ?? ""}`)] })
  for (const [destination, mode] of [["/bench", "ro"], ["/out", "rw"], ["/dist", "ro"], ["/state", "rw"], ["/etc/resolv.conf", "ro"], ["/etc/hosts", "ro"]]) c.mounts.push({ destination, type: "bind", source: destination, options: ["rbind", mode] })
  c.linux.namespaces = c.linux.namespaces.map((n) => (n.type === "network" ? { type: "network", path: "/proc/1/ns/net" } : n)) // the outer container is the sandbox network
  fs.writeFileSync("config.json", JSON.stringify(c))'
g=/sys/fs/cgroup
(while :; do echo "$(date +%s) mem=$(($(cat $g/memory.current) >> 20)) swap=$(($(cat $g/memory.swap.current) >> 20)) $(grep -E 'usage_usec|throttled_usec' $g/cpu.stat | tr ' \n' '= ') $(sed 's/^/cpu./;s/ /./' $g/cpu.pressure | grep some | grep -o 'total=.*' | sed 's/^/cpu_wait_/') $(grep some $g/memory.pressure | grep -o 'total=.*' | sed 's/^/mem_wait_/') $(grep some $g/io.pressure | grep -o 'total=.*' | sed 's/^/io_wait_/')"; sleep 1; done >"$PROBE_DIR/cgroup.log" 2>/dev/null) &
exec runsc --ignore-cgroups --platform=systrap run unit
