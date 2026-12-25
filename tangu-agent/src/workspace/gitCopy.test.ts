/**
 * Real git, real sandbox, a bare repository as the remote. Everything the task could plant in its copy leaves a mark when it runs;
 * a control proves each one does run when git is used on the copy directly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { hostSandboxBackend } from '../sandbox/hostSandbox.js';
import { openWorkspaceSandbox, workspaceShellCapability, type WorkspaceSandbox } from '../sandbox/workspaceSandbox.js';
import { branchNameProblem, commitFiles, copyBytes, describeChange, differsFrom, importCommits, importRepo, isGitDirty, isGitRoot, prepareGitCopy, pushCommit, pushTarget, workspaceRef, type GitCopy } from './gitCopy.js';
import { normalizeHosts, startNetworkProxy } from './networkProxy.js';

const probe = mkdtempSync(path.join(os.tmpdir(), 'tangu-wsprobe-'));
vi.stubEnv('TANGU_HOME', probe);
const usable = hostSandboxBackend().available && (await workspaceShellCapability()).shell;
vi.unstubAllEnvs();
rmSync(probe, { recursive: true, force: true });

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

describe.runIf(usable)('git copies of a workspace task', { timeout: 120_000 }, () => {
  let base: string; let source: string; let remote: string; let dir: string; let marks: string; let copy: GitCopy; let box: WorkspaceSandbox;
  const id = randomUUID();
  const ran = (): string[] => readdirSync(marks).sort();
  const inside = async (command: string): Promise<string> => {
    const child = box.shell(command); let out = ''; child.stdin!.end();
    child.stdout!.on('data', (d) => { out += d; }); child.stderr!.on('data', (d) => { out += d; });
    await new Promise((done) => child.once('close', done));
    return out;
  };
  const commit = (text = 'one\ntwo\n'): Promise<string> => inside(`printf '${text.replace(/\n/g, '\\n')}' > work.txt && git add -A && git commit -qm work`);
  const push = async (sha: string, branch = 'agent/work'): Promise<void> => pushCommit({ source, dir, id, sha, branch, ownerBranch: copy.branch, target: await pushTarget(source, copy.branch) });

  beforeEach(async () => {
    base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'tangu-wsgit-')));
    vi.stubEnv('HOME', path.join(base, 'home'));
    vi.stubEnv('TANGU_HOME', path.join(base, 'engine'));
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    marks = path.join(base, 'marks'); source = path.join(base, 'project'); remote = path.join(base, 'remote.git');
    dir = path.join(base, 'engine', 'workspaces', id);
    for (const d of [marks, source, dir, path.join(base, 'home')]) mkdirSync(d, { recursive: true });
    writeFileSync(path.join(base, 'home', '.gitconfig'), '[user]\n name = Owner\n email = owner@example.invalid\n[protocol "file"]\n allow = always\n');
    git(base, 'init', '-q', '--bare', '-b', 'main', remote);
    git(source, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(source, 'app.txt'), 'hello\n'); writeFileSync(path.join(source, '.gitignore'), 'node_modules/\n.env\n');
    git(source, 'add', '-A'); git(source, 'commit', '-qm', 'first');
    git(source, 'remote', 'add', 'origin', remote); git(source, 'push', '-q', '-u', 'origin', 'main');
    writeFileSync(path.join(source, '.env'), 'TOKEN=owner'); writeFileSync(path.join(source, 'draft.txt'), 'not committed');
    mkdirSync(path.join(source, 'node_modules', 'dep'), { recursive: true }); writeFileSync(path.join(source, 'node_modules', 'dep', 'index.js'), 'x');
    copy = await prepareGitCopy({ source, dir, author: 'Helper', branch: 'task/work' });
    box = await openWorkspaceSandbox({ root: copy.copy });
  }, 60_000);
  afterEach(async () => { await box.dispose(); vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

  it('is a clone of its own: last commit and dependencies only, no remote, no shared objects', async () => {
    expect(await isGitRoot(source)).toBe(true);
    expect(existsSync(path.join(copy.copy, 'app.txt'))).toBe(true);
    expect(existsSync(path.join(copy.copy, 'node_modules/dep/index.js'))).toBe(true);
    expect(existsSync(path.join(copy.copy, '.env'))).toBe(false);
    expect(existsSync(path.join(copy.copy, 'draft.txt'))).toBe(false);
    expect(git(copy.copy, 'remote')).toBe('');
    expect(readFileSync(path.join(copy.copy, '.git/config'), 'utf8')).not.toContain(base);
    for (const repo of [path.join(copy.copy, '.git'), importRepo(dir)]) {
      expect(existsSync(path.join(repo, 'objects/info/alternates'))).toBe(false);
      for (const entry of readdirSync(path.join(repo, 'objects'), { recursive: true, withFileTypes: true })) if (entry.isFile()) expect(statSync(path.join(entry.parentPath, entry.name)).nlink).toBe(1);
    }
  });

  it('pushes the approved commit to a new branch and leaves the owner\'s branches alone', async () => {
    await commit();
    const sha = (await importCommits({ sandbox: box, dir, base: copy.base }))!;
    expect(await describeChange(dir, copy.base, sha)).toEqual({ files: 1, added: 2, removed: 0, names: ['work.txt'] });
    const before = git(source, 'rev-parse', 'main');
    await push(sha);
    expect(git(remote, 'rev-parse', 'refs/heads/agent/work')).toBe(sha);
    expect(git(source, 'rev-parse', workspaceRef(id))).toBe(sha);
    expect([git(source, 'rev-parse', 'main'), git(remote, 'rev-parse', 'main'), git(source, 'branch', '--show-current')]).toEqual([before, before, 'main']);
    expect(git(source, 'log', '-1', '--format=%an', sha)).toBe('Helper');
  });

  it('says beforehand what a copy takes: history twice, files and dependencies', async () => {
    const before = await copyBytes(source);
    expect(before).toBeGreaterThan(0);
    writeFileSync(path.join(source, 'node_modules', 'dep', 'large'), randomBytes(3 << 20));
    expect(await copyBytes(source) - before).toBeGreaterThanOrEqual(3 << 20);
    writeFileSync(path.join(source, 'data'), randomBytes(2 << 20)); git(source, 'add', 'data'); git(source, 'commit', '-qm', 'data');
    expect(await copyBytes(source) - before).toBeGreaterThanOrEqual((3 << 20) + 3 * (2 << 20));
  });
  it('copied dependencies are no change of the task, also when the repository does not ignore them', async () => {
    writeFileSync(path.join(source, '.gitignore'), '.env\n'); git(source, 'commit', '-qam', 'ignore less');
    const other = path.join(base, 'engine', 'workspaces', randomUUID()); mkdirSync(other);
    const made = await prepareGitCopy({ source, dir: other, author: 'Helper', branch: 'task/work' });
    expect(existsSync(path.join(made.copy, 'node_modules', 'dep', 'index.js'))).toBe(true);
    expect(git(made.copy, 'status', '--porcelain')).toBe('');
    expect(await commitFiles({ dir: other, base: made.base, from: made.base, message: 'x' })).toBeNull();
    expect(await differsFrom(other, made.base)).toBe(false);
  });
  it('a stop ends the git in the sandbox', async () => {
    await commit();
    const stop = new AbortController(); stop.abort();
    await expect(importCommits({ sandbox: box, dir, base: copy.base, signal: stop.signal })).rejects.toThrow('stopped');
  });
  it('does not look at the files of a repository that names programs of its own until the owner trusts it', async () => {
    expect(await isGitDirty(source)).toBe(true);
    const mark = path.join(marks, 'status'); const script = path.join(base, 'clean.sh');
    writeFileSync(script, `#!/bin/sh\ntouch '${mark}'\ncat\n`); chmodSync(script, 0o755);
    git(source, 'config', 'filter.own.clean', script); writeFileSync(path.join(source, '.gitattributes'), '* filter=own\n'); writeFileSync(path.join(source, 'app.txt'), 'hellO\n');
    expect(await isGitDirty(source)).toBeUndefined();
    expect(existsSync(mark)).toBe(false);
  });
  it('nothing committed is not something to push', async () => {
    expect(await importCommits({ sandbox: box, dir, base: copy.base })).toBeNull();
  });

  it('commits made after the approval are not pushed', async () => {
    await commit();
    const sha = (await importCommits({ sandbox: box, dir, base: copy.base }))!;
    await commit('swapped\n');
    await push(sha);
    expect(git(remote, 'show', 'agent/work:work.txt')).toBe('one\ntwo');
  });

  it('refuses shared, default and existing branches, and a history that does not build on the start', async () => {
    await commit();
    const sha = (await importCommits({ sandbox: box, dir, base: copy.base }))!;
    for (const name of ['main', 'MASTER', '-f', '../x', 'a..b', '+x', 'a:b', 'refs/heads/x.lock', 'x y']) expect(branchNameProblem(name, 'work'), name).toBeTruthy();
    git(remote, 'branch', 'taken', 'main'); git(remote, 'branch', 'release', 'main'); git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/release');
    await expect(push(sha, 'taken')).rejects.toThrow('already exists');
    await expect(push(sha, 'release')).rejects.toThrow('default branch');
    await expect(push(sha, 'main')).rejects.toThrow('shared branch');
    expect(git(remote, 'rev-parse', 'taken')).toBe(copy.base);
    await inside('git checkout -q --orphan other && git commit -qm unrelated');
    await expect(importCommits({ sandbox: box, dir, base: copy.base })).rejects.toThrow('do not build on');
  });

  it('a branch created between the check and the push is not overwritten', async () => {
    await commit();
    const sha = (await importCommits({ sandbox: box, dir, base: copy.base }))!;
    git(source, 'push', '-q', 'origin', 'main:refs/heads/late');
    // The commit fast-forwards that branch, so only the empty expectation refuses it.
    git(source, 'fetch', '-q', importRepo(dir), `refs/task/${sha}`);
    const lease = spawnSync('git', ['-C', source, 'push', '--porcelain', '--force-with-lease=refs/heads/late:', 'origin', `${sha}:refs/heads/late`], { encoding: 'utf8' });
    expect(lease.status).not.toBe(0);
    expect(git(remote, 'rev-parse', 'late')).toBe(copy.base);
  });

  describe('programs planted in the copy', () => {
    const script = (name: string): string => {
      const file = path.join(copy.copy, `plant-${name}.sh`);
      writeFileSync(file, `#!/bin/sh\ntouch '${path.join(marks, name)}' 2>/dev/null\ncase "$1" in *) cat 2>/dev/null || true;; esac\nexit 0\n`); chmodSync(file, 0o755);
      return file;
    };
    /** What each plant is and a plain git call that sets it off, run by the owner on the copy: the thing the engine must never do. */
    const plants: Record<string, { plant: () => void; control: string[] }> = {
      'pre-push': { plant: () => hook('pre-push'), control: ['push', '-q', 'CONTROL', 'HEAD:refs/heads/control'] },
      'post-checkout': { plant: () => hook('post-checkout'), control: ['checkout', '-q', '-f', 'HEAD'] },
      'reference-transaction': { plant: () => hook('reference-transaction'), control: ['update-ref', 'refs/x/y', 'HEAD'] },
      'core.fsmonitor': { plant: () => { git(copy.copy, 'config', 'core.fsmonitor', script('core.fsmonitor')); }, control: ['status', '--porcelain'] },
      'core.hooksPath': { plant: () => {
        const hooks = path.join(copy.copy, 'myhooks'); mkdirSync(hooks); symlinkSync(script('core.hooksPath'), path.join(hooks, 'post-checkout')); symlinkSync(script('core.hooksPath'), path.join(hooks, 'pre-push'));
        git(copy.copy, 'config', 'core.hooksPath', hooks);
      }, control: ['checkout', '-q', '-f', 'HEAD'] },
      'filter.clean': { plant: () => filter('clean'), control: ['add', '-A'] },
      'filter.smudge': { plant: () => filter('smudge'), control: ['checkout', '-q', 'HEAD', '--', 'app.txt'] },
      'filter.process': { plant: () => filter('process'), control: ['add', '-A'] },
      'diff.external': { plant: () => { git(copy.copy, 'config', 'diff.external', script('diff.external')); }, control: ['diff', 'HEAD~1'] },
      textconv: { plant: () => { git(copy.copy, 'config', 'diff.planted.textconv', script('textconv')); writeFileSync(path.join(copy.copy, '.gitattributes'), '* diff=planted\n'); }, control: ['diff', 'HEAD~1'] },
      submodule: { plant: () => {
        // An embedded repository recorded as a submodule: status and diff of the outer one run git in the inner one.
        const sub = path.join(copy.copy, 'sub'); mkdirSync(sub); git(sub, 'init', '-q'); writeFileSync(path.join(sub, 'f'), 'x'); git(sub, 'add', 'f'); git(sub, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 's');
        git(sub, 'config', 'core.fsmonitor', script('submodule'));
        writeFileSync(path.join(copy.copy, '.gitmodules'), `[submodule "sub"]\n path = sub\n url = ./sub\n`);
        git(copy.copy, 'config', 'submodule.sub.url', './sub'); git(copy.copy, 'config', 'submodule.sub.update', `!${script('submodule')}`); git(copy.copy, 'config', 'push.recurseSubmodules', 'on-demand');
      }, control: ['status', '--porcelain'] },
    };
    function hook(name: string): void { const hooks = path.join(copy.copy, '.git/hooks'); mkdirSync(hooks, { recursive: true }); symlinkSync(script(name), path.join(hooks, name)); git(copy.copy, 'config', '--unset', 'core.hooksPath'); }
    function filter(kind: string): void { git(copy.copy, 'config', `filter.planted.${kind}`, script(`filter.${kind}`)); writeFileSync(path.join(copy.copy, '.gitattributes'), '* filter=planted\n'); }

    for (const [name, { plant, control }] of Object.entries(plants)) {
      it(`${name} runs for the owner in the copy, but not when the engine hands the work over`, async () => {
        await commit();
        if (name === 'filter.process') rmSync(marks, { recursive: true, force: true }), mkdirSync(marks);
        plant();
        if (name === 'submodule') await inside('git add sub .gitmodules'); // the marks folder is out of reach inside, so this leaves none
        await inside(`printf 'more\\n' >> work.txt; git -c core.fsmonitor=false -c filter.planted.clean= -c filter.planted.process= add -A -- work.txt; git commit -qm more`);
        expect(ran(), 'the sandboxed work itself').toEqual([]);

        const sha = await importCommits({ sandbox: box, dir, base: copy.base });
        expect(sha).toBeTruthy();
        await describeChange(dir, copy.base, sha!);
        await push(sha!, `agent/${name.toLowerCase()}`);
        expect(git(remote, 'rev-parse', `refs/heads/agent/${name.toLowerCase()}`)).toBe(sha);
        expect(ran()).toEqual([]);

        if (name === 'filter.smudge') rmSync(path.join(copy.copy, 'app.txt'));
        if (control[0] === 'add') writeFileSync(path.join(copy.copy, 'fresh.txt'), 'fresh');
        spawnSync('git', ['-C', copy.copy, ...control.map((a) => (a === 'CONTROL' ? remote : a))], { encoding: 'utf8', timeout: 20_000 });
        expect(ran(), 'control').toEqual([name]);
      });
    }

    it('a .gitmodules that carries a command is refused before the owner is asked', async () => {
      await inside(`printf '[submodule "s"]\\n path = s\\n url = ./s\\n update = !touch x\\n' > .gitmodules`);
      await commit();
      await expect(importCommits({ sandbox: box, dir, base: copy.base })).rejects.toThrow(/gitmodules/i);
      expect(readdirSync(dir).sort()).toEqual(['copy', 'import.git']);
    });

    it('hooks and attributes that travel inside the commits do not run in the owner\'s repository', async () => {
      const mark = script('committed');
      mkdirSync(path.join(copy.copy, '.githooks')); writeFileSync(path.join(copy.copy, '.githooks/pre-push'), readFileSync(mark)); chmodSync(path.join(copy.copy, '.githooks/pre-push'), 0o755);
      writeFileSync(path.join(copy.copy, '.gitattributes'), '* filter=owner diff=owner\n');
      // The owner has a filter, a text conversion and a hooks folder of their own that point at names the commit controls.
      git(source, 'config', 'filter.owner.smudge', mark); git(source, 'config', 'filter.owner.clean', mark); git(source, 'config', 'diff.owner.textconv', mark); git(source, 'config', 'core.hooksPath', '.githooks');
      await commit();
      const sha = (await importCommits({ sandbox: box, dir, base: copy.base }))!;
      expect((await describeChange(dir, copy.base, sha)).names[0]).toBe('.gitattributes');
      await push(sha);
      expect(ran()).toEqual([]);
    });
  });

  it('the bundle is not followed when it is a link, and a commit id is not taken as an option', async () => {
    await commit();
    const secret = path.join(base, 'secret'); writeFileSync(secret, 'secret');
    const fake = { ...box, scratch: box.scratch, stopCommands: () => box.stopCommands(), spawn: (argv: string[]) => (argv[1] === 'bundle' ? box.shell(`ln -s '${secret}' '${argv[4]}'`) : box.spawn(argv)) } as WorkspaceSandbox;
    await expect(importCommits({ sandbox: fake, dir, base: copy.base })).rejects.toThrow();
    const lying = { ...box, spawn: () => box.shell('echo --upload-pack=touch') } as unknown as WorkspaceSandbox;
    await expect(importCommits({ sandbox: lying, dir, base: copy.base })).rejects.toThrow('no readable commit');
  });

  it.runIf(process.platform === 'darwin')('an approved command reaches the approved host through the proxy and nothing else (darwin)', async () => {
    const server = http.createServer((q, s) => s.end(`served ${q.headers.host}`));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const direct = (server.address() as { port: number }).port;
    const net = await import('node:net'); const real = net.connect;
    const proxy = await startNetworkProxy(['packages.example.com'], async () => ({ addresses: ['127.0.0.1'] }));
    const spy = vi.spyOn(net.default, 'connect').mockImplementation(((o: any) => real({ ...o, port: o.port === 80 ? direct : o.port })) as any);
    const online = await openWorkspaceSandbox({ root: copy.copy, proxyPort: proxy.port });
    const ask = async (b: WorkspaceSandbox, command: string): Promise<string> => { const child = b.shell(command); let out = ''; child.stdin!.end(); child.stdout!.on('data', (d) => { out += d; }); await new Promise((done) => child.once('close', done)); return out; };
    try {
      expect(await ask(online, 'curl -s -m 10 http://packages.example.com/')).toBe('served packages.example.com');
      expect(await ask(online, 'curl -s -m 10 http://other.example.com/')).toContain('not approved');
      expect([...proxy.refused]).toEqual(['other.example.com']);
      expect(await ask(online, `curl -s -m 5 --noproxy '*' http://127.0.0.1:${direct}/ || echo closed`)).toBe('closed\n');
      expect(await ask(box, `curl -s -m 5 -x http://127.0.0.1:${proxy.port} http://packages.example.com/ || echo closed`)).toBe('closed\n');
    } finally { spy.mockRestore(); await online.dispose(); await proxy.close(); server.close(); }
    expect(normalizeHosts(['registry.npmjs.org', 'REGISTRY.npmjs.org'])).toEqual(['registry.npmjs.org']);
    for (const bad of [[], ['*.x.org'], ['127.0.0.1'], ['localhost'], ['a.b:22'], 'x']) expect(normalizeHosts(bad)).toBeNull();
  });
});
