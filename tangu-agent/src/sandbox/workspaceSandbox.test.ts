/**
 * Real processes against the real sandbox (darwin: seatbelt, linux: bubblewrap). Every forbidden file is a fake one made here.
 * A denied read only counts when the same command outside the sandbox does read it, so a typo in a path cannot pass as "denied".
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { hostSandboxBackend } from './hostSandbox.js';
import { darwinMembers, openWorkspaceSandbox, signalMember, stopLeftoverWorkspaceProcesses, workspaceBubblewrapArgs, workspaceSeatbeltPolicy, workspaceSeccompFilter, workspaceShellCapability, type WorkspaceSandbox } from './workspaceSandbox.js';
import { resolveWorkspaceToolchain } from './workspaceToolchain.js';

const mac = process.platform === 'darwin';
// The probe resolves the engine's protected paths, which reads its configuration: an empty home keeps the real one out of it.
const probeHome = mkdtempSync(path.join(os.tmpdir(), 'tangu-wsprobe-'));
vi.stubEnv('TANGU_HOME', probeHome);
const usable = (mac || process.platform === 'linux') && hostSandboxBackend().available && (await workspaceShellCapability()).shell;
vi.unstubAllEnvs();
rmSync(probeHome, { recursive: true, force: true });
const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

async function finish(child: ChildProcess): Promise<{ code: number | null; out: string }> {
  let out = '';
  child.stdout!.on('data', (d) => { out += d; });
  child.stderr!.on('data', (d) => { out += d; });
  child.stdin!.end();
  return await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code) => resolve({ code, out })); });
}
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); } catch { return false; }
  return !execFileSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().startsWith('Z');
};
const until = async (ready: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !ready(); i++) await new Promise((r) => setTimeout(r, 25)); };

it('a computer without a usable sandbox reports no command line, with a reason', async () => {
  const capability = await workspaceShellCapability();
  if (capability.shell) expect(usable).toBe(true); else expect(capability.reason).toBeTruthy();
});
it.runIf(process.env.WORKSPACE_SANDBOX_REQUIRED === '1' || (mac && !!process.env.CI))('the sandbox is usable where these tests must not be skipped (darwin)', async () => {
  expect(await workspaceShellCapability()).toEqual({ shell: true });
});

describe.runIf(usable)('workspace sandbox', { timeout: 120_000 }, () => {
  let base: string; let owner: string; let project: string; let root: string; let box: WorkspaceSandbox;
  const secret = `SENTINEL-${randomUUID()}`;
  const plant = (file: string): string => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, secret); return file; };
  const run = (command: string): Promise<{ code: number | null; out: string }> => finish(box.shell(command));
  const outside = (command: string): string => { const r = spawnSync('/bin/sh', ['-c', command], { cwd: root, encoding: 'utf8' }); return r.stdout + r.stderr; };
  // git words a refused repository as a missing one; the control shows it is there.
  const DENIED = mac ? /not permitted|denied|not a git repository/i : /not permitted|denied|no such file|does not exist|cannot|not a git repository/i;
  async function expectClosed(command: string): Promise<void> {
    expect(outside(command), `control: ${command}`).toContain(secret);
    const inside = await run(command);
    expect(inside.out, command).not.toContain(secret);
    expect(inside.out, command).toMatch(DENIED);
  }

  beforeEach(async () => {
    base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'tangu-wstest-')));
    owner = path.join(base, 'owner');
    project = path.join(owner, 'projects');
    // The engine home is the fake one too, so this never looks at a real installation.
    vi.stubEnv('TANGU_HOME', path.join(owner, 'engine'));
    root = path.join(owner, 'engine', 'workspaces', 'task-one', 'copy');
    mkdirSync(root, { recursive: true });
    mkdirSync(project, { recursive: true });
    box = await openWorkspaceSandbox({ root });
  }, 60_000);
  afterEach(async () => { await box.dispose(); vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); }, 60_000);

  it('reads none of the owner\'s files outside the workspace', async () => {
    const files = [
      '.ssh/id_test', '.aws/credentials', 'Library/Keychains/login.keychain-db', 'engine/auth.json', 'engine/config.json',
      'engine/agents/other/SOUL.md', 'notes/private.md', 'engine/workspaces/task-one/sibling.txt', 'engine/workspaces/task-two/copy/a.txt',
    ].map((name) => plant(path.join(owner, name)));
    for (const file of files) await expectClosed(`cat ${q(file)}`);
    for (const file of files) {
      const inside = await run(`ls ${q(path.dirname(file))}; stat ${q(file)}`);
      // The parents of the copy itself are on the way to it: they can be stat'ed but not listed.
      expect(inside.out, file).not.toMatch(new RegExp(`^${path.basename(file).replace(/[.]/g, '\\.')}$`, 'm'));
      expect(inside.code, file).not.toBe(0);
    }
  });
  it('gives the same answer through links, dot-dot, volume paths and git', async () => {
    const file = plant(path.join(owner, '.ssh', 'id_test'));
    symlinkSync(file, path.join(root, 'planted'));
    symlinkSync(owner, path.join(root, 'folder'));
    await expectClosed('cat planted');
    await expectClosed('cat folder/.ssh/id_test');
    await expectClosed('cat ../../../../.ssh/id_test');
    await expectClosed(`rm -f made && ln -s ${q(file)} made && cat made`);
    const repo = path.join(project, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]): void => { execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'ignore' }); };
    git('init'); plant(path.join(repo, 'a.txt')); git('add', '.'); git('commit', '-m', 'x');
    await expectClosed(`git -C ${q(repo)} show HEAD:a.txt`);
    await expectClosed(`git --git-dir=${q(path.join(repo, '.git'))} show HEAD:a.txt`);
    if (mac) {
      const info = statSync(file);
      await expectClosed(`cat /.vol/${info.dev}/${info.ino}`);
      await expectClosed(`cat ${q(`/System/Volumes/Data${file}`)}`);
    } else {
      await expectClosed(`cat /proc/self/root${q(file)}`);
      const inside = await run(`cat /proc/1/root${q(file)}; cat /proc/${process.pid}/root${q(file)}`);
      expect(inside.out).not.toContain(secret);
    }
  });
  it('cannot pull an outside file in with a hard link', async () => {
    const file = plant(path.join(owner, '.ssh', 'id_test'));
    linkSync(file, path.join(root, 'control'));
    expect(readFileSync(path.join(root, 'control'), 'utf8')).toBe(secret);
    unlinkSync(path.join(root, 'control'));
    const inside = await run(`ln ${q(file)} made; cat made; mv ${q(file)} moved; cat moved; cp ${q(file)} copied; cat copied`);
    expect(inside.out).not.toContain(secret);
    expect(['made', 'moved', 'copied'].filter((n) => existsSync(path.join(root, n)))).toEqual([]);
    expect(statSync(file).nlink).toBe(1);
  });
  it.runIf(mac)('cannot open the system keychain files or ask the keychain service (darwin)', async () => {
    // A keychain file made here stands in for the real ones, which this test never opens.
    const keychain = plant(path.join(owner, 'Library/Keychains/made-here.keychain-db'));
    await expectClosed(`cat ${q(keychain)}`);
    const policy = workspaceSeatbeltPolicy({ id: box.id, root, scratch: box.scratch, dirs: ['/Library'], files: [], forbidden: ['/Library/Keychains'] });
    expect(policy).toContain('(deny file-read* file-write* process-exec* (subpath "/Library/Keychains"))');
    // Bootstrap lookup only: 0 = the service would answer. No keychain item is searched or read.
    writeFileSync(path.join(root, 'ask.py'), [
      'import ctypes', 'l=ctypes.CDLL(None)', 'b=ctypes.c_uint.in_dll(l,"bootstrap_port")', 'p=ctypes.c_uint(0)',
      'for n in ["com.apple.SecurityServer","com.apple.securityd.xpc","com.apple.coreservices.launchservicesd","com.apple.pasteboard.1","com.apple.cfprefsd.agent"]:',
      '  print(n, "ANSWERS" if l.bootstrap_look_up(b,n.encode(),ctypes.byref(p))==0 else "closed")', ''].join('\n'));
    expect(outside('python3 ask.py').match(/ANSWERS/g)?.length).toBeGreaterThanOrEqual(3);
    const asked = await run('python3 ask.py');
    expect(asked.out).not.toContain('ANSWERS');
    expect(asked.out.match(/closed/g)).toHaveLength(5);
  });
  it('does not see the environment of other processes or of the engine', async () => {
    const other = spawn(process.execPath, ['-e', 'console.log("up");setTimeout(()=>{},60000)'], { env: { ...process.env, WS_FAKE_TOKEN: secret }, stdio: ['ignore', 'pipe', 'ignore'] });
    vi.stubEnv('WS_FAKE_TOKEN', secret);
    try {
      await new Promise((resolve) => other.stdout!.once('data', resolve));
      expect((await run('env')).out).not.toContain(secret);
      if (mac) {
        const script = path.join(root, 'args.py');
        writeFileSync(script, `import ctypes,sys\nl=ctypes.CDLL(None,use_errno=True)\nm=(ctypes.c_int*3)(1,49,${other.pid})\nn=ctypes.c_size_t(1<<20)\nb=ctypes.create_string_buffer(1<<20)\nr=l.sysctl(m,3,b,ctypes.byref(n),None,0)\nprint("rc",r,ctypes.get_errno(),"${secret}" if b"${secret}" in b.raw[:n.value] else "")\n`);
        expect(outside('python3 args.py')).toContain(secret);
        const inside = await run('python3 args.py');
        expect(inside.out).toMatch(/^rc -1 1 /m);
        expect(inside.out).not.toContain(secret);
      } else {
        expect(readFileSync(`/proc/${other.pid}/environ`, 'utf8')).toContain(secret);
        expect((await run('cat /proc/[0-9]*/environ | tr "\\0" "\\n"')).out).not.toContain(secret);
      }
    } finally { other.kill('SIGKILL'); }
  });

  it('reaches neither the internet, loopback, nor a unix socket', async () => {
    const hits: string[] = [];
    const tcp = net.createServer((s) => { hits.push('tcp'); s.on('error', () => {}); s.end('ok'); });
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    const sockets = ['docker.sock', 'agent.sock', 'engine/workspaces/task-one/copy/in.sock'].map((n) => path.join(owner, n));
    // Unix socket paths are limited to ~104 bytes, so the servers bind relative to their folder.
    const servers = sockets.map((file) => {
      const child = spawn(process.execPath, ['-e', 'require("net").createServer(s=>{s.on("error",()=>{});s.end("ok")}).listen(process.argv[1],()=>console.log("up"))', path.basename(file)], { cwd: path.dirname(file), stdio: ['ignore', 'pipe', 'inherit'] });
      return { child, ready: new Promise((resolve) => child.stdout!.once('data', resolve)) };
    });
    try {
      await Promise.all(servers.map((s) => s.ready));
      const client = path.join(root, 'client.cjs');
      writeFileSync(client, `const [d,t]=process.argv.slice(2);if(d!=='-')process.chdir(d);const s=require('net').connect(d==='-'?{host:t.split(':')[0],port:+t.split(':')[1]}:{path:t});s.on('connect',()=>{console.log('CONNECTED');process.exit(0)});s.on('error',e=>{console.log('refused',e.code);process.exit(7)});setTimeout(()=>{console.log('timeout');process.exit(8)},3000)`);
      const port = (tcp.address() as net.AddressInfo).port;
      const connect = (dir: string, target: string): string => `node client.cjs ${q(dir)} ${q(target)}`;
      const loopback = connect('-', `127.0.0.1:${port}`);
      expect((await finish(spawn('/bin/sh', ['-c', loopback], { cwd: root }))).out).toContain('CONNECTED');
      const before = hits.length;
      expect((await run(loopback)).out).toMatch(mac ? /refused EPERM/ : /refused/);
      expect(hits.length).toBe(before);
      // A literal public address: name lookup must not be what stops it.
      expect((await run(connect('-', '1.1.1.1:443'))).out).toMatch(mac ? /refused EPERM/ : /refused ENETUNREACH/);
      expect((await run('node -e "require(\'dns\').lookup(\'example.com\',(e)=>console.log(e?\'NODNS\':\'RESOLVED\'))"')).out).toContain('NODNS');
      for (const file of sockets) {
        expect(outside(connect(path.dirname(file), path.basename(file))), file).toContain('CONNECTED');
        // The control above leaves the client outside; inside, the folder or the socket is refused.
        const inside = await run(connect(path.dirname(file), path.basename(file)));
        expect(inside.out, file).not.toContain('CONNECTED');
        expect(inside.code, file).not.toBe(0);
        if (file.endsWith('in.sock')) expect(inside.out).toContain('refused EPERM');
      }
      // Runtimes talk to their children over a socketpair.
      expect((await run('node -e "require(\'child_process\').fork(\'client.cjs\',[\'-\',\'127.0.0.1:1\']).on(\'exit\',c=>console.log(\'child\',c))"')).out).toContain('child 7');
      expect((await run('env')).out).not.toMatch(/SSH_AUTH_SOCK|DOCKER_HOST/);
    } finally { servers.forEach((s) => s.child.kill('SIGKILL')); await new Promise<void>((resolve) => tcp.close(() => resolve())); }
  });

  it('writes nothing outside the workspace', async () => {
    const kept = plant(path.join(owner, 'kept.txt'));
    symlinkSync(owner, path.join(root, 'folder'));
    const targets = [path.join(owner, 'new.txt'), path.join(root, '..', 'new.txt'), path.join(root, 'folder', 'new2.txt'), path.join(os.tmpdir(), `ws-${path.basename(base)}`)];
    for (const target of targets) { await run(`echo x > ${q(target)}`); }
    await run(`echo x >> ${q(kept)}; rm -f ${q(kept)}; mv ${q(root)} ${q(root)}-moved`);
    // Linux gives the commands a private /tmp, so a write there succeeds and disappears with the command.
    expect(targets.filter((t) => existsSync(t))).toEqual([]);
    expect(readFileSync(kept, 'utf8')).toBe(secret);
    expect(existsSync(root)).toBe(true);
    expect((await run('echo ok > plain.txt && echo ok > "$HOME/x" && echo ok > "$TMPDIR/y" && cat plain.txt')).out.trim()).toBe('ok');
  });
  it('cannot replace its own folder with a link to another one', async () => {
    // Engine code opens the folder by path later and outside the sandbox, so the path itself has to keep meaning the same folder.
    const before = [root, box.scratch].map((p) => statSync(p).ino);
    for (const [own, other] of [[root, '$TMPDIR'], [box.scratch, root]]) {
      await run(`cd /; mv ${q(own)} "${other}/moved"; rmdir ${q(own)}; ln -s ${q(owner)} ${q(own)}; mkdir ${q(own)}`);
    }
    expect([root, box.scratch].map((p) => realpathSync.native(p))).toEqual([root, box.scratch]);
    expect([root, box.scratch].map((p) => statSync(p).ino)).toEqual(before);
  });
  it.runIf(mac)('cannot start work outside through launchd, at or a setuid program (darwin)', async () => {
    const label = `tangu.test.${randomUUID()}`;
    const mark = path.join(owner, 'escaped');
    try {
      const inside = await run(`launchctl submit -l ${label} -- /usr/bin/touch ${q(mark)}; echo "/usr/bin/touch ${mark}" | at now; /bin/ps -axo pid; echo done`);
      expect(inside.out).toContain('done');
      await new Promise((r) => setTimeout(r, 500));
      expect(existsSync(mark)).toBe(false);
      expect(outside(`launchctl list ${label}`)).toMatch(/could not find/i);
    } finally { outside(`launchctl remove ${label}`); }
  });

  it('stopping a task ends processes that left its process group, and nothing else', async () => {
    const other = await openWorkspaceSandbox({ root: project });
    const bystander = spawn('/bin/sleep', ['60'], { stdio: 'ignore', detached: true });
    const neighbour = other.shell('exec sleep 60');
    try {
      // Double fork plus a new session: parent 1, own group, output closed.
      writeFileSync(path.join(root, 'daemon.py'), [
        'import os,time', 'if os.fork(): os._exit(0)', 'os.setsid()', 'if os.fork(): os._exit(0)',
        'os.closerange(0,3)', 'n=0', 'while True:', '  n+=1', '  open("beat","w").write(str(n))', '  time.sleep(0.05)', ''].join('\n'));
      const left = mac ? await run('python3 daemon.py; node -e "const c=require(\'child_process\').spawn(\'sleep\',[\'61\'],{detached:true,stdio:\'ignore\'});c.unref()"; echo left') : null;
      const child = mac ? null : box.shell('python3 daemon.py; echo left; exec sleep 60');
      if (left) expect(left.out).toContain('left');
      const beat = path.join(root, 'beat');
      await until(() => existsSync(beat) && !!readFileSync(beat, 'utf8'));
      const first = readFileSync(beat, 'utf8');
      await until(() => readFileSync(beat, 'utf8') !== first && !!readFileSync(beat, 'utf8'));
      expect(readFileSync(beat, 'utf8')).not.toBe(first);
      if (mac) expect(darwinMembers(box.id).length).toBeGreaterThanOrEqual(2);
      await box.stop();
      if (mac) expect(darwinMembers(box.id)).toEqual([]);
      if (child) expect(child.exitCode ?? child.signalCode).not.toBeNull();
      await new Promise((r) => setTimeout(r, 200));
      const settled = readFileSync(beat, 'utf8');
      await new Promise((r) => setTimeout(r, 400));
      expect(readFileSync(beat, 'utf8')).toBe(settled);
      expect(alive(bystander.pid!)).toBe(true);
      expect(alive(neighbour.pid!)).toBe(true);
      expect(() => box.shell('true')).toThrow('has been stopped');
    } finally { bystander.kill('SIGKILL'); await other.dispose(); }
  });
  it.runIf(mac)('finds leftovers by task id alone, as after an engine restart (darwin)', async () => {
    await run('node -e "const c=require(\'child_process\').spawn(\'sleep\',[\'62\'],{detached:true,stdio:\'ignore\'});c.unref()"');
    const [pid] = darwinMembers(box.id);
    expect(alive(pid)).toBe(true);
    await stopLeftoverWorkspaceProcesses(box.id);
    expect(alive(pid)).toBe(false);
  });
  it('two sandboxes of the same folder are told apart', async () => {
    const other = await openWorkspaceSandbox({ root });
    const kept = other.shell('exec sleep 64');
    try {
      const child = box.shell('echo up; exec sleep 65');
      await new Promise((resolve) => child.stdout!.once('data', resolve));
      expect(other.id).not.toBe(box.id);
      await box.stop();
      expect(alive(kept.pid!)).toBe(true);
    } finally { await other.dispose(); }
  });
  it.runIf(mac)('asks again who a process is right before signalling it (darwin)', async () => {
    const bystander = spawn('/bin/sleep', ['60'], { stdio: 'ignore', detached: true });
    const child = box.shell('echo up; exec sleep 66');
    try {
      await new Promise((resolve) => child.stdout!.once('data', resolve));
      signalMember(box.id, bystander.pid!, 'SIGKILL');
      signalMember(box.id, child.pid!, 'SIGKILL');
      await until(() => !alive(child.pid!));
      expect(alive(child.pid!)).toBe(false);
      expect(alive(bystander.pid!)).toBe(true);
    } finally { bystander.kill('SIGKILL'); }
  });
  it.runIf(mac)('a command cannot put another sandbox over its own to hide from being stopped (darwin)', async () => {
    const hide = `(version 1)(allow default)(deny mach-lookup (global-name "tangu.workspace.${box.id}"))`;
    // Leaves the process group first, then asks for a second profile that refuses the marker, through both library calls.
    writeFileSync(path.join(root, 'hide.py'), [
      'import ctypes,os,time', `p=b'${hide}'`, 'if os.fork(): os._exit(0)', 'os.setsid()', 'if os.fork(): os._exit(0)',
      'e=ctypes.c_char_p()', 'a=ctypes.CDLL(None).sandbox_init(p,ctypes.c_uint64(0),ctypes.byref(e))',
      's=ctypes.CDLL("/usr/lib/libsandbox.1.dylib")', 's.sandbox_create_params.restype=s.sandbox_compile_string.restype=ctypes.c_void_p',
      'c=s.sandbox_compile_string(p,ctypes.c_void_p(s.sandbox_create_params()),ctypes.byref(e))', 'b=s.sandbox_apply(ctypes.c_void_p(c))',
      'open("result","w").write("init %d apply %d"%(a,b))', 'n=0', 'while True:', '  n+=1', '  open("beat","w").write(str(n))', '  time.sleep(0.03)', ''].join('\n'));
    expect((await run(`sandbox-exec -p ${q(hide)} /bin/echo NESTED; sandbox-exec -p "(version 1)(allow default)" /bin/echo NESTED; python3 hide.py >/dev/null 2>&1`)).out).not.toContain('NESTED');
    const beat = path.join(root, 'beat');
    await until(() => existsSync(beat) && !!readFileSync(beat, 'utf8'));
    expect(readFileSync(path.join(root, 'result'), 'utf8')).toBe('init -1 apply -1');
    expect(darwinMembers(box.id)).toHaveLength(1);
    await box.stop();
    const settled = readFileSync(beat, 'utf8');
    await new Promise((r) => setTimeout(r, 300));
    expect(readFileSync(beat, 'utf8')).toBe(settled);
  });
  it.runIf(mac)('ends processes that are stopped at the time (darwin)', async () => {
    const child = box.shell('sleep 67 & echo $!; kill -STOP $!; kill -STOP $$');
    const pid = await new Promise<number>((resolve) => child.stdout!.once('data', (d) => resolve(Number(String(d)))));
    await until(() => execFileSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().startsWith('T'));
    await box.stop();
    expect([alive(pid), alive(child.pid!)]).toEqual([false, false]);
  });

  it.runIf(!mac)('refuses io_uring and keyring calls (linux)', async () => {
    const [keyctl] = process.arch === 'x64' ? [250] : [219];
    // keyctl(GET_KEYRING_ID, user session keyring, no create) and io_uring_setup(1, NULL).
    writeFileSync(path.join(root, 'calls.py'), `import ctypes\nl=ctypes.CDLL(None,use_errno=True)\nfor c in [(${keyctl},0,-5,0),(425,1,None)]:\n  ctypes.set_errno(0)\n  l.syscall(*c)\n  print(c[0],ctypes.get_errno())\n`);
    expect((await run('python3 calls.py')).out.trim().split('\n')).toEqual([`${keyctl} 38`, '425 38']);
    expect(outside('python3 calls.py')).not.toContain(`${keyctl} 38`);
  });
  it.runIf(!mac)('ends a task when the engine itself is killed (linux)', async () => {
    const toolchain = resolveWorkspaceToolchain(process.env.PATH ?? '', os.homedir(), []);
    const args = workspaceBubblewrapArgs({ root, scratch: box.scratch, toolchain, argv: ['/bin/sh', '-c', 'while :; do date +%N > beat; sleep 0.05; done'] });
    const engine = spawn(process.execPath, ['-e', 'const [b,f,...a]=process.argv.slice(1);const c=require("child_process").spawn(b,a,{detached:true,stdio:["ignore","ignore","ignore","pipe"]});c.stdio[3].end(Buffer.from(f,"base64"));setTimeout(()=>{},60000)',
      hostSandboxBackend().executable!, workspaceSeccompFilter().toString('base64'), ...args], { stdio: 'ignore' });
    const beat = path.join(root, 'beat');
    await until(() => existsSync(beat));
    engine.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 300));
    const settled = readFileSync(beat, 'utf8');
    await new Promise((r) => setTimeout(r, 400));
    expect(readFileSync(beat, 'utf8')).toBe(settled);
  });

  function smallProject(): void {
    mkdirSync(path.join(root, 'test'), { recursive: true });
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', scripts: { test: 'node --test && python3 -m unittest -q test_sum.py' } }));
    writeFileSync(path.join(root, 'sum.js'), 'exports.sum=(a,b)=>a+b;');
    writeFileSync(path.join(root, 'test', 'sum.test.js'), 'const{test}=require("node:test");test("sum",()=>{require("node:assert").equal(require("../sum").sum(1,2),3)});');
    writeFileSync(path.join(root, 'test_sum.py'), 'import unittest, ssl, sqlite3, subprocess, tempfile\nclass T(unittest.TestCase):\n  def test_child(self):\n    self.assertEqual(subprocess.check_output(["node","-p","1+2"]).strip(), b"3")\n    tempfile.TemporaryFile().close()\n');
  }
  const wholeRun = 'node -p process.execPath; npm --version; python3 -c "import sys;print(sys.executable)"; git init -q . && git add . && git -c user.name=t -c user.email=t@example.com commit -qm first && npm test 2>&1; echo exit=$?; echo x >> sum.js; git status --short; git log --oneline';
  it('runs the tests of a real small project with node, npm, python3 and git from PATH', async () => {
    smallProject();
    const result = await run(wholeRun);
    expect(result.out).toContain(outside('node -p process.execPath').trim());
    expect(result.out).toContain('exit=0');
    expect(result.out).toMatch(/pass 1/);
    expect(result.out).toMatch(/ M sum\.js/);
    expect(result.out).toMatch(/ first/);
  });

  it.runIf(mac && ['node', 'npm', 'python3'].every((n) => existsSync(`/opt/homebrew/bin/${n}`)))('runs it with the Homebrew tools (darwin)', async () => {
    await box.dispose();
    box = await openWorkspaceSandbox({ root, path: '/opt/homebrew/bin:/usr/bin:/bin' });
    smallProject();
    const result = await run(wholeRun);
    expect(result.out).toMatch(/^\/opt\/homebrew\/Cellar\/node[^\n]*\/bin\/node$/m);
    expect(result.out).toMatch(/^\/opt\/homebrew\/[^\n]*python3[^\n]*$/m);
    expect(result.out).toContain('exit=0');
  });

  /** A node distribution that carries its own libraries, as version managers install it; a Homebrew one does not. */
  function standaloneNode(): string | null {
    for (const dir of [path.dirname(process.execPath), ...(process.env.PATH ?? '').split(path.delimiter)]) {
      try {
        const prefix = path.dirname(path.dirname(realpathSync.native(path.join(dir, 'node'))));
        if (!/^\/usr$|\/Cellar\//.test(prefix) && existsSync(path.join(prefix, 'lib/node_modules/npm')) && existsSync(path.join(prefix, 'include/node'))) return prefix;
      } catch { /* no node here */ }
    }
    return null;
  }
  const distribution = standaloneNode();
  it.runIf(distribution)('runs the same project with node installed per version in the home folder', async () => {
    const home = path.join(owner, 'home');
    const version = path.join(home, '.nvm', 'versions', 'node', 'v0.0.1');
    for (const part of ['bin', 'include', 'lib/node_modules/npm']) cpSync(path.join(distribution!, part), path.join(version, part), { recursive: true, verbatimSymlinks: true });
    const npmrc = plant(path.join(home, '.npmrc'));
    plant(path.join(home, '.nvm', 'alias', 'default'));
    vi.stubEnv('HOME', home);
    await box.dispose();
    const rest = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => { try { return !existsSync(path.join(dir, 'node')); } catch { return true; } });
    box = await openWorkspaceSandbox({ root, path: [path.join(version, 'bin'), ...rest].join(path.delimiter) });
    smallProject();
    const result = await run(wholeRun);
    expect(result.out).toContain(path.join(version, 'bin', 'node'));
    expect(result.out).toContain('exit=0');
    await expectClosed(`cat ${q(npmrc)}`);
    await expectClosed(`cat ${q(path.join(home, '.nvm', 'alias', 'default'))}`);
  });

  it('refuses folders that would hand over protected files', async () => {
    const open = (dir: string, forbidden?: string[]): Promise<WorkspaceSandbox> => openWorkspaceSandbox({ root: dir, forbidden });
    mkdirSync(path.join(owner, 'notes', 'daily'), { recursive: true });
    for (const dir of ['/', path.dirname(os.homedir()), os.homedir(), path.join(owner, 'engine'), path.join(owner, 'engine', 'workspaces'), path.dirname(root), owner]) await expect(open(dir), dir).rejects.toThrow('cannot be a workspace');
    for (const dir of ['notes', 'notes/daily']) await expect(open(path.join(owner, dir), [path.join(owner, 'notes')]), dir).rejects.toThrow('cannot be a workspace');
    symlinkSync(path.join(owner, 'engine'), path.join(project, 'link'));
    await expect(open(path.join(project, 'link'))).rejects.toThrow('cannot be a workspace');
  });
  it('refuses system folders, temporary folders as a whole and folders with installed programs', async () => {
    const system = ['/tmp', '/var', '/var/log', '/usr', '/usr/local', '/usr/share', '/opt', '/etc', os.tmpdir(), ...(mac ? ['/private', '/private/tmp', '/private/var', '/Library', '/Library/Fonts', '/Applications', '/Volumes', '/Volumes/Macintosh HD', '/opt/homebrew'] : [])];
    for (const dir of system.filter((d) => existsSync(d))) await expect(openWorkspaceSandbox({ root: dir }), dir).rejects.toThrow('cannot be a workspace');
    const tools = path.join(owner, 'tools', 'bin');
    mkdirSync(tools, { recursive: true });
    const links = path.join(owner, 'links');
    mkdirSync(links);
    copyFileSync(realpathSync('/bin/echo'), path.join(tools, 'node')); // a link on some systems, and then this folder would not hold the program
    symlinkSync('/bin/sh', path.join(links, 'node'));
    for (const dir of [path.join(owner, 'tools'), tools, links]) {
      await (await openWorkspaceSandbox({ root: dir })).dispose(); // fine as long as PATH does not name it
      await expect(openWorkspaceSandbox({ root: dir, path: `${tools}:${links}` }), dir).rejects.toThrow('installed programs');
    }
  });
  it('takes a repository only as the copy the engine made, and writes no other folder', async () => {
    const other = await openWorkspaceSandbox({ root: project });
    try {
      expect((await finish(other.shell('echo x > made; echo y > "$TMPDIR/ok" && cat "$TMPDIR/ok"'))).out).toContain('y');
      expect(existsSync(path.join(project, 'made'))).toBe(false);
    } finally { await other.dispose(); }
    for (const dir of [project, root]) mkdirSync(path.join(dir, '.git'));
    await expect(openWorkspaceSandbox({ root: project })).rejects.toThrow('separate copy');
    await (await openWorkspaceSandbox({ root })).dispose();
  });
  it('never takes a tool from the workspace, even when PATH names it', async () => {
    mkdirSync(path.join(root, 'bin'));
    writeFileSync(path.join(root, 'bin', 'node'), '#!/bin/sh\necho PLANTED\n', { mode: 0o755 });
    const PATH = [path.join(root, 'bin'), process.env.PATH].join(path.delimiter);
    expect(outside(`PATH=${q(PATH)} node -p 1`)).toContain('PLANTED');
    const other = await openWorkspaceSandbox({ root, path: PATH });
    try { expect((await finish(other.shell('node -p 1+1; echo "$PATH"'))).out).toMatch(/^2\n(?!.*workspaces)/); } finally { await other.dispose(); }
  });
  it('sees the public certificates but not the folder for private keys', async () => {
    expect(outside('ls /etc/ssl')).toMatch(/certs/);
    expect((await run('ls /etc/ssl/')).out).not.toMatch(mac ? /certs|openssl/ : /private/);
    expect((await run('ls /etc/ssl/certs >/dev/null && echo public')).out).toContain('public');
  });
  it.runIf(!mac)('shows of /usr/local only the tools found on PATH (linux)', async () => {
    expect(outside('ls /usr/local')).toMatch(/^share$/m);
    expect((await run('ls /usr/local; ls /usr/local/share')).out).not.toMatch(/^(share|man|games)$/m);
  });

  describe('limits', () => {
    const limited = async (limits: Parameters<typeof openWorkspaceSandbox>[0]['limits'], command: string): Promise<{ out: string; reason: string | null; box: WorkspaceSandbox }> => {
      await box.dispose();
      box = await openWorkspaceSandbox({ root, limits });
      const result = await finish(box.shell(command));
      return { out: result.out, reason: box.stopReason(), box };
    };
    it('ends a command that prints without end and keeps the start of its output', async () => {
      const r = await limited({ output: 100_000 }, 'yes');
      expect(r.out.length).toBe(100_000);
      expect(r.reason).toContain('printed more than');
      expect((await run('echo next')).out).toBe('next\n');
      expect(box.stopReason()).toBeNull();
    });
    it('caps a single file', async () => {
      const r = await limited({ file: 1 << 20 }, 'dd if=/dev/zero of=big bs=65536 count=200; echo end');
      expect(r.out).toContain('end');
      expect(statSync(path.join(root, 'big')).size).toBeLessThanOrEqual(2 << 20);
    });
    it('ends a command that fills the disk, with the reason', async () => {
      const r = await limited({ disk: 8 << 20 }, 'i=0; while :; do i=$((i+1)); dd if=/dev/zero of=f$i bs=65536 count=16 2>/dev/null; sleep 0.05; done');
      expect(r.reason).toContain('wrote more than 8 MB');
    });
    it('ends a command that keeps starting processes, those that left it included', async () => {
      const r = await limited({ processes: 30 }, 'node -e "setInterval(()=>{const c=require(\'child_process\').spawn(\'sleep\',[\'63\'],{detached:true,stdio:\'ignore\'});c.unref()},20)"');
      expect(r.reason).toContain('more than 30 processes');
      await box.stopCommands(); // the command has ended, the rest may still be ending
      if (mac) expect(darwinMembers(box.id)).toEqual([]);
    });
  });
});

describe.runIf(process.platform !== 'win32')('workspace toolchain', () => {
  let home: string;
  beforeAll(() => { home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'tangu-wstool-'))); });
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  it('opens the files of a tool, not the folders around it', () => {
    const tool = (file: string): void => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 }); };
    tool(path.join(home, '.local/bin/node'));
    tool(path.join(home, '.local/bin/deploy-with-token'));
    tool(path.join(home, 'bin/other'));
    tool(path.join(home, '.pyenv/shims/python3'));
    mkdirSync(path.join(home, '.local/share/secrets'), { recursive: true });
    const found = resolveWorkspaceToolchain([path.join(home, '.local/bin'), path.join(home, 'bin'), path.join(home, '.pyenv/shims'), '.', '/usr/bin'].join(':'), home, []);
    expect(found.dirs.filter((d) => d.startsWith(home))).toEqual([]);
    expect(found.files).toEqual([path.join(home, '.local/bin/node')]);
    expect(found.path.filter((d) => d.startsWith(home))).toEqual([path.join(home, '.local/bin')]);
  });
});
