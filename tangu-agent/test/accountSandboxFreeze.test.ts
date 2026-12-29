/**
 * The helper stops every other process while it copies files. Only Linux has that path, and it must never run against the
 * machine the test runs on: it gets a process namespace of its own (`sudo unshare --pid`), where it sees nothing else. With ACCOUNT_SANDBOX_IMAGE
 * (scripts/account-sandbox-image) that is a container, so it also runs on a machine that is not Linux.
 */
import { expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HELPER_SOURCE } from '../src/accountSandbox/helper.js';
import { TOOLS_SOURCE } from '../src/accountSandbox/toolsProgram.js';

const image = process.env.ACCOUNT_SANDBOX_IMAGE;
const isolated = !!image || process.platform === 'linux' && spawnSync('sudo', ['-n', 'unshare', '--pid', '--fork', '--mount-proc', 'true']).status === 0;

/** Runs a script as root in a process namespace of its own and gives back its lines. */
function lines(script: string): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), 'freeze-'));
  try {
    for (const d of ['state/io', 'work']) mkdirSync(path.join(dir, d), { recursive: true });
    writeFileSync(path.join(dir, 'helper.py'), HELPER_SOURCE); writeFileSync(path.join(dir, 'tools.py'), TOOLS_SOURCE);
    writeFileSync(path.join(dir, 'run.sh'), `
cd "${dir}"
call() { echo "$2" > "state/io/$3.json"; python3 helper.py "$1" "$PWD/state" "$PWD/work" "$3" > /dev/null; }
# Only shell builtins below: a command started here would be stopped like everything else.
mkfifo tick; exec 9<>tick
pause() { read -rt "$1" <&9; }
stopped() { local l; read -r l < /proc/$writer/stat || return 1; l=\${l##*) }; [ "\${l%% *}" = T ]; }
until_stopped() { local i; for ((i = 0; i < 1000; i++)); do stopped && { echo "stopped"; return; }; pause 0.01; done; }
call place '{"manifest":"","digest":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","maxFile":1}' m
( while :; do echo $((++n)) > work/counter; pause 0.01; done ) & writer=$!
pause 0.2
${script}`);
    const [program, args] = image
      ? ['docker', ['run', '--rm', '--privileged', '-v', `${dir}:/given:ro`, image, 'bash', '-c', `mkdir -p "${dir}" && cp -r /given/. "${dir}" && exec bash "${dir}/run.sh"`]]
      : ['sudo', ['-n', 'unshare', '--pid', '--fork', '--mount-proc', 'bash', path.join(dir, 'run.sh')]];
    return execFileSync(program, args, { encoding: 'utf8', timeout: 60_000 }).trim().split('\n');
  } finally { if (!image) spawnSync('sudo', ['-n', 'rm', '-rf', dir]); rmSync(dir, { recursive: true, force: true }); }
}

it.skipIf(!isolated)('stops the other processes, continues them, and does so even when it is killed or hangs', () => {
  expect(lines(`call scan '{"maxFile":1000000,"freeze":true,"seconds":5}' a
python3 -c 'import json; o=json.load(open("state/io/a.out")); print("scan", o["ok"], o["stopped"], o["entries"], o["unsavedCount"])'
one=$(cat work/counter); pause 0.3; two=$(cat work/counter); [ "$one" != "$two" ] && echo "runs again"
call scan '{"maxFile":1000000,"freeze":true,"seconds":5,"hold":60}' h
pause 0.3; stopped && echo "held"
call release '{}' r; pause 0.1; stopped || echo "released"
call scan '{"maxFile":1000000,"freeze":true,"seconds":5,"hold":1}' h2
stopped && echo "held"; pause 1.5; stopped || echo "held only for a while"
dd if=/dev/zero of=work/big bs=1M count=600 2>/dev/null
echo '{"maxFile":1000000000,"freeze":true,"seconds":60}' > state/io/b.json
python3 helper.py scan "$PWD/state" "$PWD/work" b > /dev/null 2>&1 & helper=$!
until_stopped; kill -9 $helper; pause 0.5; stopped || echo "continued after a kill"
echo '{"maxFile":1000000000,"freeze":true,"seconds":60}' > state/io/t.json
python3 helper.py scan "$PWD/state" "$PWD/work" t > /dev/null 2>&1 & helper=$!
until_stopped; pkill -f "$PWD/[h]elper.py|[h]elper.py scan"; pause 0.5; stopped || echo "continued after both were told to end"
echo '{"maxFile":1000000000,"freeze":true,"seconds":1}' > state/io/c.json
python3 helper.py scan "$PWD/state" "$PWD/work" c > /dev/null 2>&1 & helper=$!
until_stopped; kill -STOP $helper; pause 7; stopped || echo "continued although the helper hangs"
kill -9 $helper $writer
`)).toEqual(['scan True True 1 0', 'runs again', 'held', 'released', 'held', 'held only for a while',
      'stopped', 'continued after a kill', 'stopped', 'continued after both were told to end', 'stopped', 'continued although the helper hangs']);
});

it.skipIf(!isolated)('what stays stopped after a kill is written down, and the next call continues it', () => {
  expect(lines(`
holder() { python3 -c 'import json; print(json.load(open("state/hold.json"))["pid"])'; }
for i in {1..150}; do sleep 300 & done
call scan '{"maxFile":1000000,"freeze":true,"seconds":5,"hold":60}' a
keeper=$(holder); kill -TERM $keeper; kill -TERM $keeper; kill -TERM $keeper; pause 0.5; stopped || echo "continued although asked three times"
grep -L "^State:.[RSD]" $(for p in $(jobs -p); do echo /proc/$p/status; done) | wc -l
call scan '{"maxFile":1000000,"freeze":true,"seconds":5,"hold":60}' b
kill -9 $(holder); pause 0.3; stopped && echo "still stopped"
call release '{}' r; pause 0.1; stopped || echo "released"
call scan '{"maxFile":1000000,"freeze":true,"seconds":5,"hold":60}' c
kill -9 $(holder); pause 0.3
call scan '{"maxFile":1000000,"freeze":true,"seconds":5}' d
python3 -c 'import json; o=json.load(open("state/io/d.out")); print("scan", o["stopped"])'
pause 0.1; stopped || echo "runs after the next scan"
kill -9 $writer
`)).toEqual(['continued although asked three times', '0', 'still stopped', 'released', 'scan True', 'runs after the next scan']);
});

it.skipIf(!isolated)('a command does not lose the time it stood still for a save', () => {
  expect(lines(`
tool() { python3 tools.py "$1" "$PWD/state" "$(cat /proc/sys/kernel/random/uuid)" "$(python3 -c "$2")"; }
one="import json,base64,hashlib; c='for i in 1 2 3 4; do sleep 0.5; done; echo finished'; print(base64.b64encode(json.dumps(dict(id='c1',command=c,sha256=hashlib.sha256(c.encode()).hexdigest(),cwd='/',session='s',wait=0,timeout=4)).encode()).decode())"
tool start "$one" > /dev/null
pause 0.5
call scan '{"maxFile":1000000,"freeze":true,"seconds":5,"hold":60}' a
pause 6
call release '{}' r
tool wait "import json,base64; print(base64.b64encode(json.dumps(dict(id='c1',wait=20)).encode()).decode())" | tail -1 | python3 -c 'import json,sys; o=json.load(sys.stdin); print(o["status"]["timedOut"], o["status"]["code"], o["out"]["text"].strip(), o["status"]["elapsed"] < 4)'
kill -9 $writer
`)).toEqual(['False 0 finished True']);
});
