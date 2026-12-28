/**
 * The helper stops every other process while it copies files. Only Linux has that path, and it must never run against the
 * machine the test runs on: it gets a process namespace of its own (`sudo unshare --pid`), where it sees nothing else.
 */
import { expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HELPER_SOURCE } from '../src/accountSandbox/helper.js';

const isolated = process.platform === 'linux' && spawnSync('sudo', ['-n', 'unshare', '--pid', '--fork', '--mount-proc', 'true']).status === 0;

it.skipIf(!isolated)('stops the other processes, continues them, and continues them even when it is killed', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'freeze-'));
  try {
    for (const d of ['state/io', 'work']) mkdirSync(path.join(dir, d), { recursive: true });
    writeFileSync(path.join(dir, 'helper.py'), HELPER_SOURCE);
    writeFileSync(path.join(dir, 'run.sh'), `
cd "${dir}"
call() { echo "$2" > "state/io/$3.json"; python3 helper.py "$1" "$PWD/state" "$PWD/work" "$3" > /dev/null; }
state() { cut -d' ' -f3 /proc/$1/stat; }
call mark '{}' m
( while :; do echo $((++n)) > work/counter; done ) & writer=$!
sleep 0.2
call scan '{"maxFile":1000000,"freeze":true,"seconds":5}' a
python3 -c 'import json; o=json.load(open("state/io/a.out")); print("scan", o["ok"], o["stopped"], o["entries"], o["unsavedCount"])'
one=$(cat work/counter); sleep 0.2; two=$(cat work/counter); [ "$one" != "$two" ] && echo "runs again"
dd if=/dev/zero of=work/big bs=1M count=600 2>/dev/null
echo '{"maxFile":1000000000,"freeze":true,"seconds":60}' > state/io/b.json
setsid python3 helper.py scan "$PWD/state" "$PWD/work" b > /dev/null 2>&1 & helper=$!
for i in $(seq 1 500); do [ "$(state $writer)" = T ] && { echo "stopped"; break; }; sleep 0.01; done
kill -9 $helper; sleep 0.5
[ "$(state $writer)" != T ] && echo "continued after a kill"
kill -9 $writer
`);
    const out = execFileSync('sudo', ['-n', 'unshare', '--pid', '--fork', '--mount-proc', 'bash', path.join(dir, 'run.sh')], { encoding: 'utf8', timeout: 60_000 });
    expect(out.trim().split('\n')).toEqual(['scan True True 1 0', 'runs again', 'stopped', 'continued after a kill']);
  } finally { spawnSync('sudo', ['-n', 'rm', '-rf', dir]); rmSync(dir, { recursive: true, force: true }); }
});
