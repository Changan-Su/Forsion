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

it.skipIf(!isolated)('stops the other processes, continues them, and does so even when it is killed or hangs', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'freeze-'));
  try {
    for (const d of ['state/io', 'work']) mkdirSync(path.join(dir, d), { recursive: true });
    writeFileSync(path.join(dir, 'helper.py'), HELPER_SOURCE);
    writeFileSync(path.join(dir, 'run.sh'), `
cd "${dir}"
call() { echo "$2" > "state/io/$3.json"; python3 helper.py "$1" "$PWD/state" "$PWD/work" "$3" > /dev/null; }
state() { cut -d' ' -f3 /proc/$1/stat; }
call place '{"manifest":"","digest":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","maxFile":1}' m
( while :; do echo $((++n)) > work/counter; done ) & writer=$!
sleep 0.2
call scan '{"maxFile":1000000,"freeze":true,"seconds":5}' a
python3 -c 'import json; o=json.load(open("state/io/a.out")); print("scan", o["ok"], o["stopped"], o["entries"], o["unsavedCount"])'
one=$(cat work/counter); sleep 0.2; two=$(cat work/counter); [ "$one" != "$two" ] && echo "runs again"
call scan '{"maxFile":1000000,"freeze":true,"seconds":5,"hold":60}' h
sleep 0.3; [ "$(state $writer)" = T ] && echo "held"
call release '{}' r; sleep 0.1; [ "$(state $writer)" != T ] && echo "released"
call scan '{"maxFile":1000000,"freeze":true,"seconds":5,"hold":1}' h2
[ "$(state $writer)" = T ] && echo "held"; sleep 1.5; [ "$(state $writer)" != T ] && echo "held only for a while"
dd if=/dev/zero of=work/big bs=1M count=600 2>/dev/null
echo '{"maxFile":1000000000,"freeze":true,"seconds":60}' > state/io/b.json
setsid python3 helper.py scan "$PWD/state" "$PWD/work" b > /dev/null 2>&1 & helper=$!
for i in $(seq 1 500); do [ "$(state $writer)" = T ] && { echo "stopped"; break; }; sleep 0.01; done
kill -9 $helper; sleep 0.5
[ "$(state $writer)" != T ] && echo "continued after a kill"
echo '{"maxFile":1000000000,"freeze":true,"seconds":1}' > state/io/c.json
setsid python3 helper.py scan "$PWD/state" "$PWD/work" c > /dev/null 2>&1 & helper=$!
for i in $(seq 1 500); do [ "$(state $writer)" = T ] && break; sleep 0.01; done
kill -STOP $helper; sleep 7
[ "$(state $writer)" != T ] && echo "continued although the helper hangs"
kill -9 $helper
kill -9 $writer
`);
    const out = execFileSync('sudo', ['-n', 'unshare', '--pid', '--fork', '--mount-proc', 'bash', path.join(dir, 'run.sh')], { encoding: 'utf8', timeout: 60_000 });
    expect(out.trim().split('\n')).toEqual(['scan True True 1 0', 'runs again', 'held', 'released', 'held', 'held only for a while', 'stopped', 'continued after a kill', 'continued although the helper hangs']);
  } finally { spawnSync('sudo', ['-n', 'rm', '-rf', dir]); rmSync(dir, { recursive: true, force: true }); }
});
