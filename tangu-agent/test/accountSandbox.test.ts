/**
 * An account's sandbox: opening, saving, restoring and closing, against a local sandbox service that really runs the
 * commands and an in-memory host. Everything goes through the real client, the real helper and real files.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// @ts-expect-error plain JS helper shared with scripts
import { startFakeE2b } from '../scripts/lib/fake-e2b.mjs';
import { AccountMachine, AccountSandboxError, type Times } from '../src/accountSandbox/machine.js';
import { localFiles } from '../src/accountSandbox/localFiles.js';
import { fileStateStore } from '../src/accountSandbox/stateStore.js';
import { digestOf, keepEarlier, ManifestError, parseManifest } from '../src/accountSandbox/manifest.js';
import { createHttpHost, HostError, hostFromEnv, HOST_TOKEN_ENV, HOST_URL_ENV } from '../src/accountSandbox/host.js';
import { AccountBox } from '../src/accountSandbox/box.js';
import { memoryHost, newUser, startObjects, type MemoryHost, type Objects } from './helpers/accountSandboxHost.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
// A sandbox is always Linux; the local service needs bash.
const suite = describe.skipIf(process.platform === 'win32');

let fake: any, storage: Objects, cloud: MemoryHost, root: string;
beforeAll(async () => { fake = await startFakeE2b(); storage = await startObjects(); });
afterAll(async () => { await fake?.stop(); await storage?.stop(); });
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'acct-')); cloud = memoryHost(fake, storage, () => Date.now() + clock.offset); Object.assign(storage.state, { failPuts: 0, failGets: 0, corruptGets: false, puts: 0, gets: 0 }); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const home = (user: string) => path.join(root, user);
const clock = { offset: 0 };
const minutes = (n: number) => { clock.offset += n * 60_000; };
beforeEach(() => { clock.offset = 0; });
function machine(user: string, over: { times?: Partial<Times>; onLimit?: () => void; connect?: (m: any) => AccountBox; engine?: { id: string; startedAt: number; attempt: number } } = {}) {
  return new AccountMachine({ user, host: cloud.host, engine: over.engine, store: fileStateStore(path.join(home(user), 'account-sandbox.json')), now: () => Date.now() + clock.offset,
    local: localFiles([{ dir: path.join(home(user), 'workspace'), to: '' }, { dir: path.join(home(user), 'uploads'), to: 'uploads' }]), times: () => ({ pollMs: 5, waitMs: 500, closeWindowSec: 0.3, closeSettleSec: 0.4, ...over.times }), onLimit: over.onLimit, connect: over.connect });
}
const local = (user: string, files: Record<string, string>) => { for (const [name, text] of Object.entries(files)) { const f = path.join(home(user), name); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); } };
const boxRoot = (user: string): string => fake.sandboxes.get(cloud.account(user).box!.id).root;
const work = (user: string, ...p: string[]): string => path.join(boxRoot(user), 'work', ...p);
/** What a command in the sandbox would do. */
const edit = (m: AccountMachine, change: () => void) => m.use(async () => { change(); }, { changes: true });
const failure = async (p: Promise<unknown>): Promise<any> => { try { await p; } catch (e) { return e; } throw new Error('expected it to fail'); };

suite('opening and saving', () => {
  it('fills the sandbox from this machine once, saves that as revision 1, and brings everything back later', async () => {
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/notes/a.txt': 'one', 'workspace/run.sh': 'echo', 'uploads/s1/photo.png': 'png' });
    await m.ensureOpen();
    expect(cloud.saved(user)).toEqual({ 'notes/a.txt': 'one', 'run.sh': 'echo', 'uploads/s1/photo.png': 'png' });
    expect(cloud.account(user).latest).toBe(1);
    await edit(m, () => {
      writeFileSync(work(user, 'notes/a.txt'), 'two'); chmodSync(work(user, 'run.sh'), 0o755); mkdirSync(work(user, 'empty'));
      symlinkSync('notes/a.txt', work(user, 'link')); writeFileSync(work(user, '名字 with "quotes"\nand a line.txt'), 'odd'); rmSync(work(user, 'uploads'), { recursive: true });
      writeFileSync(work(user, 'copy.txt'), 'two');
    });
    expect(m.view().unsavedSince).not.toBeNull();
    expect(await m.close('idle')).toBe(true);
    expect(cloud.account(user).box).toBeNull();
    const again = machine(user);
    await again.ensureOpen();
    expect(cloud.account(user).latest).toBe(2);
    expect(readFileSync(work(user, 'link'), 'utf8')).toBe('two');
    expect(readFileSync(work(user, '名字 with "quotes"\nand a line.txt'), 'utf8')).toBe('odd');
    expect(cloud.saved(user)).toEqual({ 'notes/a.txt': 'two', 'copy.txt': 'two', 'run.sh': 'echo', empty: '/', link: '-> notes/a.txt', '名字 with "quotes"\nand a line.txt': 'odd' });
    const { mode } = (await import('node:fs')).statSync(work(user, 'run.sh'));
    expect(mode & 0o111).toBe(0o111);
    expect(existsSync(work(user, 'uploads'))).toBe(false);
    expect(readFileSync(path.join(home(user), 'workspace/notes/a.txt'), 'utf8')).toBe('one'); // never written here
    // Nothing changed: no new revision
    await again.use(async () => {}, { changes: true });
    await again.save('task');
    expect(cloud.account(user).latest).toBe(2);
    expect(again.saved).toBe(true);
    await again.close('idle');
  });

  it('leaves out what can be installed again, only when it is certain, and says so', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    await edit(m, () => {
      const put = (p: string, text = 'x') => { mkdirSync(path.dirname(work(user, p)), { recursive: true }); writeFileSync(work(user, p), text); };
      put('app/package.json'); put('app/node_modules/dep/index.js'); put('lonely/node_modules/mine.js'); put('env/pyvenv.cfg'); put('env/bin/python');
      put('src/__pycache__/a.pyc'); put('target/CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55\n'); put('fake/CACHEDIR.TAG', 'not one'); put('dist/out.js'); put('.git/HEAD', 'ref');
    });
    await m.save('task');
    expect(Object.keys(cloud.saved(user)).sort()).toEqual(['.git/HEAD', 'app/package.json', 'dist/out.js', 'fake/CACHEDIR.TAG', 'lonely/node_modules/mine.js', 'src']);
    expect(m.saved).toBe(true);
    await m.close('idle'); await m.ensureOpen(); // and such a list can be restored
    expect(cloud.account(user).box).not.toBeNull();
    await m.close('idle');
  });

  it('two accounts never see each other, and a command in one does not reach the other', async () => {
    const a = newUser(), b = newUser(), ma = machine(a), mb = machine(b);
    local(a, { 'workspace/secret.txt': 'of a' }); local(b, { 'workspace/secret.txt': 'of b' });
    await Promise.all([ma.ensureOpen(), mb.ensureOpen()]);
    expect(cloud.account(a).box!.id).not.toBe(cloud.account(b).box!.id);
    await edit(ma, () => writeFileSync(work(a, 'only-a'), '1'));
    await Promise.all([ma.save('task'), mb.save('task')]);
    expect(cloud.saved(a)).toEqual({ 'secret.txt': 'of a', 'only-a': '1' });
    expect(cloud.saved(b)).toEqual({ 'secret.txt': 'of b' });
    await Promise.all([ma.close('idle'), mb.close('idle')]);
  });

  it('needs the token for inbound traffic on every request', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    const box = fake.sandboxes.get(cloud.account(user).box!.id);
    const bare = new AccountBox({ sandboxId: box.id, domain: fake.domain, accessToken: box.token, trafficToken: '', sandboxUrl: fake.sandboxUrl });
    expect((await failure(bare.check())).message).toContain('403');
    await m.close('idle');
  });
});

suite('nothing is lost silently', () => {
  it('a folder that cannot be read fails the whole save; the old revision stays', async () => {
    if (process.getuid?.() === 0) return;
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/keep/a': '1', 'workspace/b': '2' });
    await m.ensureOpen();
    await edit(m, () => { writeFileSync(work(user, 'b'), 'changed'); chmodSync(work(user, 'keep'), 0); });
    try {
      expect((await failure(m.save('task'))).message).toContain('unreadable folder');
      expect(cloud.saved(user)).toEqual({ 'keep/a': '1', b: '2' });
      expect(m.saved).toBe(false);
      expect(m.view()).toMatchObject({ failure: { message: expect.stringContaining('unreadable folder') }, unsavedSince: expect.any(String) });
      expect(await m.close('idle')).toBe(false); // and it stays open
    } finally { chmodSync(work(user, 'keep'), 0o755); }
    await m.save('task');
    expect(cloud.saved(user)).toEqual({ 'keep/a': '1', b: 'changed' });
    expect(m.saved).toBe(true);
    await m.close('idle');
  });

  it.each(['the work folder was swapped for an empty one', 'the record of the work folder is gone'])('%s: nothing is saved', async (how) => {
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/a': '1' });
    await m.ensureOpen();
    await edit(m, () => { if (how.includes('empty')) { renameSync(work(user), `${work(user)}-moved`); mkdirSync(work(user)); } else rmSync(path.join(boxRoot(user), 's/mark.json')); });
    await failure(m.save('task'));
    expect(cloud.account(user).latest).toBe(1);
    expect(cloud.saved(user)).toEqual({ a: '1' });
    expect(m.saved).toBe(false);
    fake.sandboxes.clear();
  });

  it('files that cannot be included are named, and the save does not count as complete', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    const { execFileSync } = await import('node:child_process');
    await edit(m, () => { writeFileSync(work(user, 'good'), '1'); execFileSync('mkfifo', [work(user, 'pipe')]); execFileSync('truncate', ['-s', String(201 * 1024 * 1024), work(user, 'huge.bin')]); });
    await m.save('task');
    expect(cloud.saved(user)).toEqual({ good: '1' });
    expect(m.saved).toBe(false);
    expect(m.view().leftOut).toEqual([{ path: 'huge.bin', why: 'too large' }, { path: 'pipe', why: 'special' }]);
    expect(await m.close('idle')).toBe(true); // they never fit: waiting would not help
  });

  it('a file that cannot be read keeps its earlier contents in the revision, and it stays open until the file is saved', async () => {
    if (process.getuid?.() === 0) return;
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/dir/a': 'old', 'workspace/b': '1' });
    await m.ensureOpen();
    await edit(m, () => { writeFileSync(work(user, 'dir/a'), 'new'); chmodSync(work(user, 'dir/a'), 0); writeFileSync(work(user, 'b'), '2'); });
    await m.save('task');
    expect(cloud.saved(user)).toEqual({ 'dir/a': 'old', b: '2' });
    expect(m.view()).toMatchObject({ leftOut: [{ path: 'dir/a', why: 'unreadable' }], failure: { message: '1 files could not be read' }, unsavedSince: expect.any(String) });
    const since = m.view().failure!.since;
    minutes(1); expect(await m.close('idle')).toBe(false);
    expect(m.view().failure!.since).toBe(since); // the 60 minutes do not start again with every try
    // the next engine knows the earlier contents too
    const next = machine(user);
    await next.ensureOpen();
    expect(cloud.saved(user)).toEqual({ 'dir/a': 'old', b: '2' });
    chmodSync(work(user, 'dir/a'), 0o644);
    expect(await next.close('idle')).toBe(true);
    expect(cloud.saved(user)).toEqual({ 'dir/a': 'new', b: '2' });
  });

  it('a folder that is left out from now on keeps what was saved of it; a deleted one does not', async () => {
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/data/x': '1', 'workspace/data/deep/y': '2', 'workspace/gone/z': '3' });
    await m.ensureOpen();
    await edit(m, () => { writeFileSync(work(user, 'data/CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n'); rmSync(work(user, 'gone'), { recursive: true }); });
    expect(await m.close('idle')).toBe(true);
    expect(cloud.saved(user)).toEqual({ 'data/x': '1', 'data/deep/y': '2' });
    await m.ensureOpen();
    expect(readFileSync(work(user, 'data/deep/y'), 'utf8')).toBe('2');
    await m.close('idle');
  });

  it('a project folder that was made a Python environment itself: only the installed packages are left out', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    await edit(m, () => {
      for (const [p, text] of [['proj/pyvenv.cfg', 'v'], ['proj/main.py', 'mine'], ['proj/lib/helper.py', 'mine too'], ['proj/lib/python3.12/site-packages/x.py', 'theirs'], ['plain/pyvenv.cfg', 'v'], ['plain/bin/python', 'p']]) { mkdirSync(path.dirname(work(user, p)), { recursive: true }); writeFileSync(work(user, p), text); }
    });
    await m.close('idle');
    expect(cloud.saved(user)).toEqual({ 'proj/pyvenv.cfg': 'v', 'proj/main.py': 'mine', 'proj/lib/helper.py': 'mine too' });
  });

  it('one file that can still be saved is noticed behind hundreds that never can', async () => {
    if (process.getuid?.() === 0) return;
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    const { execFileSync } = await import('node:child_process');
    await edit(m, () => { execFileSync('mkfifo', Array.from({ length: 230 }, (_, i) => work(user, `p${i}`))); writeFileSync(work(user, 'z'), '1'); chmodSync(work(user, 'z'), 0); });
    expect(await m.close('idle')).toBe(false);
    expect([m.view().leftOut.length, m.view().leftOutCount]).toEqual([200, 231]);
    chmodSync(work(user, 'z'), 0o644);
    expect(await m.close('idle')).toBe(true);
  });

  it('a command that is still running: a save in between does not make it all saved', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    await m.use(async () => { writeFileSync(work(user, 'a'), '1'); await m.save('interval'); expect(m.view().unsavedSince).not.toBeNull(); expect(m.saved).toBe(false); }, { changes: true });
    await m.save('task');
    expect(m.saved).toBe(true);
    await m.close('idle');
  });

  it('an answer that leaves out numbers is not taken for "nothing was left out"', async () => {
    const user = newUser(), m = machine(user, { connect: (x) => { const box = new AccountBox(x), call = (box as any).call.bind(box); (box as any).call = async (op: string, ...a: unknown[]) => { const out = await call(op, ...a); if (op === 'scan' && ready) delete out.unsavedCount; return out; }; return box; } });
    let ready = false;
    await m.ensureOpen(); ready = true;
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    expect((await failure(m.save('task'))).message).toContain('left out');
    expect(cloud.account(user).latest).toBe(1);
    ready = false; await m.close('idle');
  });

  it('files from this machine are compared before revision 1 is registered; what is never saved does not stand in the way', async () => {
    const user = newUser(); let bad = true;
    const m = machine(user, { connect: (x) => { const box = new AccountBox(x), put = box.put.bind(box); box.put = async (p, f) => { await put(p, f); if (bad && p === 'a') writeFileSync(work(user, 'a'), 'cut'); }; return box; } });
    local(user, { 'workspace/a': 'whole', 'workspace/src/__pycache__/x.pyc': 'c' });
    await failure(m.ensureOpen());
    expect(cloud.account(user).latest).toBe(0);
    bad = false;
    await m.ensureOpen();
    expect(cloud.saved(user)).toEqual({ a: 'whole', src: '/' });
    await m.close('idle');
  });

  it('uploads fail: the old revision stays, the view says so, and the next save repairs it', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), 'new'));
    storage.state.failPuts = 1000;
    await failure(m.save('task'));
    expect(cloud.saved(user)).toEqual({});
    expect(m.view().failure).not.toBeNull();
    expect(m.saved).toBe(false);
    storage.state.failPuts = 0;
    await m.save('task');
    expect(cloud.saved(user)).toEqual({ a: 'new' });
    expect(m.view().failure).toBeNull();
    await m.close('idle');
  });

  it('the storage lost a file the helper believes was sent: it is read and sent again', async () => {
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/a': 'first' });
    await m.ensureOpen();
    for (const k of [...storage.objects.keys()]) if (k.startsWith(user)) storage.objects.delete(k);
    await edit(m, () => writeFileSync(work(user, 'b'), 'second'));
    await m.save('task');
    expect(cloud.saved(user)).toEqual({ a: 'first', b: 'second' });
    await m.close('idle');
  });

  it('the answers to a commit are lost: it is asked again, and counted once', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    cloud.state.loseCommitAnswers = 2;
    await m.save('task');
    expect([cloud.account(user).latest, m.view().revision, m.saved]).toEqual([2, 2, true]);
    // Never answered at all: unknown, so not "saved"; the next save finds out first instead of running into a conflict
    await edit(m, () => writeFileSync(work(user, 'a'), '2'));
    cloud.state.loseCommitAnswers = 4;
    await failure(m.save('task'));
    expect([cloud.account(user).latest, m.view().revision, m.saved]).toEqual([3, 2, false]);
    await edit(m, () => writeFileSync(work(user, 'a'), '3'));
    await m.save('task');
    expect([cloud.account(user).latest, m.view().revision, m.saved]).toEqual([4, 4, true]);
    expect(cloud.saved(user)).toEqual({ a: '3' });
    await m.close('idle');
  });

  it('the host fails after registering a revision: that revision is asked for, not registered again', async () => {
    const user = newUser(), m = machine(user), commit = cloud.host.commit;
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    cloud.host.commit = async (...a) => { await commit(...a); throw new HostError('SANDBOX_FAILED', 'the request failed', 500); };
    await failure(m.save('task'));
    expect([cloud.account(user).latest, m.saved]).toEqual([2, false]);
    // Turned away for another reason: that says nothing about the first try. The old contents must not pass for saved.
    await edit(m, () => rmSync(work(user, 'a')));
    cloud.host.commit = async () => { throw new HostError('RATE_LIMITED', 'too many requests', 429); };
    await failure(m.save('task'));
    expect(m.saved).toBe(false);
    cloud.host.commit = commit;
    await m.save('task');
    expect([cloud.account(user).latest, cloud.saved(user), m.saved]).toEqual([3, {}, true]);
    await edit(m, () => writeFileSync(work(user, 'a'), '2'));
    await m.save('task');
    expect([cloud.account(user).latest, cloud.saved(user)]).toEqual([4, { a: '2' }]);
    await m.close('idle');
  });

  it.each(['C', 'A'])('a commit without an answer is carried out after asking again failed; the next save has %s', async (next) => {
    const user = newUser(), m = machine(user), commit = cloud.host.commit;
    await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), 'A')); await m.save('task');
    await edit(m, () => writeFileSync(work(user, 'a'), 'B'));
    let n = 0, land = async () => {};
    cloud.host.commit = async (...a) => { if (++n === 1) { land = async () => { await commit(...a); }; throw new HostError('UNREACHABLE', 'timed out', 502); } throw new HostError('SANDBOX_STORAGE_UNAVAILABLE', 'storage', 503); };
    await failure(m.save('task')); await land();
    expect(cloud.saved(user)).toEqual({ a: 'B' });
    cloud.host.commit = commit;
    await edit(m, () => writeFileSync(work(user, 'a'), next));
    await m.save('task');
    expect([m.saved, cloud.saved(user), m.view().revision]).toEqual([true, { a: next }, cloud.account(user).latest]);
    await m.close('idle');
  });

  it('the commit lands between asking about it and the next save: asked once more, no endless conflict', async () => {
    const user = newUser(), m = machine(user), { commit, beginSave } = cloud.host;
    await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), 'B'));
    let land: (() => Promise<unknown>) | null = null;
    cloud.host.commit = async (...a) => { land ??= () => commit(...a); throw new HostError('UNREACHABLE', 'timed out', 502); };
    await failure(m.save('task'));
    cloud.host.beginSave = async (...a) => { if (land) { await land(); land = null; cloud.host.commit = commit; } return beginSave(...a); };
    await edit(m, () => writeFileSync(work(user, 'a'), 'C'));
    await m.save('task');
    expect([m.saved, cloud.saved(user)]).toEqual([true, { a: 'C' }]);
    cloud.host.beginSave = beginSave; await m.close('idle');
  });

  it('the list of files is refused because the account was taken off: that does not mean the sandbox is gone', async () => {
    const user = newUser(), first = machine(user), manifest = cloud.host.manifest;
    await first.ensureOpen();
    await edit(first, () => { mkdirSync(work(user, 'app/node_modules/x'), { recursive: true }); writeFileSync(work(user, 'app/package.json'), '{}'); writeFileSync(work(user, 'a'), '1'); });
    await first.save('task');
    const m = machine(user); await m.ensureOpen(); // does not have the list yet
    (m as any).live.last = null;
    cloud.host.manifest = async () => { throw new HostError('SANDBOX_NOT_AVAILABLE', 'no', 404); };
    await edit(m, () => writeFileSync(work(user, 'a'), '2'));
    await failure(m.save('task'));
    expect(m.view()).toMatchObject({ phase: 'open', lost: null, failure: { message: expect.any(String) } });
    cloud.host.manifest = manifest;
    await m.save('task'); expect(cloud.saved(user)).toEqual({ a: '2', 'app/package.json': '{}' });
    await m.close('idle');
  });

  it('what is sent is what was hashed, even when files keep changing during a save', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    await m.use(async (box) => { await box.sandbox.run(`(for i in $(seq 1 400); do for f in a b c; do echo "$i $RANDOM" >> '/work/'$f; done; done) >/dev/null 2>&1 &`, { cwd: '/work', timeoutMs: 10_000 }); }, { changes: true });
    for (let i = 0; i < 4; i++) await m.save('task');
    const { createHash } = await import('node:crypto');
    for (const [, man] of cloud.account(user).revisions) for (const e of man.entries) if (e.kind === 'f') {
      const data = storage.objects.get(`${user}/${e.sha256}-${e.md5}-${e.size}`)!;
      expect(createHash('sha256').update(data).digest('hex')).toBe(e.sha256);
    }
    await m.close('idle').catch(() => {});
    fake.sandboxes.clear();
  });
});

suite('restoring', () => {
  const prepared = async (): Promise<string> => {
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/a': '1', 'workspace/b': '2' });
    await m.ensureOpen(); await m.close('idle');
    return user;
  };

  it('a download that fails for a moment is repeated; one that keeps failing opens nothing', async () => {
    const user = await prepared(), m = machine(user);
    storage.state.failGets = 2;
    await m.ensureOpen();
    expect(readFileSync(work(user, 'b'), 'utf8')).toBe('2');
    await m.close('idle');
    storage.state.failGets = 10_000;
    const e = await failure(m.ensureOpen());
    expect(e).toBeInstanceOf(AccountSandboxError);
    expect([e.problem, m.view().phase, cloud.account(user).box]).toEqual(['open-failed', 'closed', null]);
    expect(cloud.state.calls.filter((c) => c === 'restored').length).toBe(2);
    storage.state.failGets = 0;
    await m.ensureOpen(); await m.close('idle');
    expect(cloud.saved(user)).toEqual({ a: '1', b: '2' });
  });

  it('contents that do not match are never accepted', async () => {
    const user = await prepared(), m = machine(user);
    storage.state.corruptGets = true;
    expect((await failure(m.ensureOpen())).problem).toBe('open-failed');
    expect(cloud.account(user).latest).toBe(1);
    storage.state.corruptGets = false;
    await m.ensureOpen(); await m.close('idle');
  });

  it('the engine died while the files were coming back: that sandbox is replaced, never saved', async () => {
    const user = await prepared();
    const first = machine(user, { connect: (m) => { const box = new AccountBox(m); box.place = async () => { throw new Error('killed here'); }; return box; } });
    const close = cloud.host.close;
    cloud.host.close = async () => { throw new Error('dead engines close nothing'); };
    await failure(first.ensureOpen());
    cloud.host.close = close;
    const left = cloud.account(user).box!.id;
    expect(cloud.account(user).restored).toBeNull();
    const next = machine(user);
    await next.ensureOpen();
    expect(cloud.account(user).box!.id).not.toBe(left);
    expect(fake.sandboxes.has(left)).toBe(false);
    expect([cloud.account(user).latest, readFileSync(work(user, 'a'), 'utf8')]).toEqual([1, '1']);
    await next.close('idle');
  });
});

suite('engines come and go', () => {
  it('the next engine finds the same sandbox, saves it first, and the old one can no longer save', async () => {
    const user = newUser(), old = machine(user);
    await old.ensureOpen();
    await edit(old, () => writeFileSync(work(user, 'a'), 'not saved yet'));
    const id = cloud.account(user).box!.id;
    const next = machine(user);
    await next.ensureOpen();
    expect(cloud.account(user).box!.id).toBe(id);
    expect(cloud.saved(user)).toEqual({ a: 'not saved yet' });
    expect(next.view().lost).toBeNull();
    const e = await failure(old.save('task'));
    expect(e.problem).toBe('lost');
    expect(old.view()).toMatchObject({ phase: 'closed', lost: null }); // the files are with the newer engine
    expect(cloud.account(user).latest).toBe(2);
    await next.close('idle');
  });

  it('a running sandbox that cannot be reached for a moment is left alone, with its work', async () => {
    const user = newUser(), first = machine(user);
    await first.ensureOpen();
    await edit(first, () => writeFileSync(work(user, 'a'), 'precious'));
    const blocked = machine(user, { connect: (m) => { const box = new AccountBox(m); box.install = async () => { throw new Error('network'); }; return box; } });
    expect((await failure(blocked.ensureOpen())).problem).toBe('unknown');
    expect(fake.sandboxes.has(cloud.account(user).box!.id)).toBe(true);
    const next = machine(user);
    await next.ensureOpen();
    expect(cloud.saved(user)).toEqual({ a: 'precious' });
    await next.close('idle');
  });

  it('the sandbox is gone with unsaved work: the view says since when, also after a restart, and the saved files come back', async () => {
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/a': 'saved' });
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), 'lost'));
    fake.sandboxes.delete(cloud.account(user).box!.id);
    await failure(m.use((box) => box.check(), { changes: false }));
    expect(m.view()).toMatchObject({ phase: 'closed', unsavedSince: null, lost: { since: expect.any(String), savedAt: expect.any(String) } });
    const next = machine(user);
    expect(next.view().lost).not.toBeNull();
    await next.ensureOpen();
    expect(readFileSync(work(user, 'a'), 'utf8')).toBe('saved');
    await next.close('idle');
  });

  it('ended while no engine was running: the next one knows there was unsaved work', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), 'x'));
    fake.sandboxes.delete(cloud.account(user).box!.id);
    const next = machine(user);
    await next.ensureOpen();
    expect(next.view().lost).not.toBeNull();
    await next.close('idle');
  });

  it('the first copy was interrupted: it is done again from the start', async () => {
    const user = newUser();
    local(user, { 'workspace/a': '1', 'workspace/b': '2', 'workspace/c': '3' });
    let puts = 0;
    const cut = machine(user, { connect: (m) => { const box = new AccountBox(m), put = box.put.bind(box); box.put = async (...a) => { if (++puts > 1) throw new Error('killed'); return put(...a); }; return box; } });
    const close = cloud.host.close; cloud.host.close = async () => { throw new Error('dead'); };
    await failure(cut.ensureOpen());
    expect(cloud.account(user).latest).toBe(0);
    cloud.host.close = close;
    rmSync(path.join(home(user), 'workspace/a')); // what the first try had copied must not come back with the rest
    const next = machine(user);
    await next.ensureOpen();
    expect(cloud.saved(user)).toEqual({ b: '2', c: '3' });
    expect(next.view().lost).toBeNull(); // the files are all here, nothing got lost
    await next.close('idle');
  });

  it('files changed here while the account had no sandbox go into a folder of their own', async () => {
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/a': '1', 'workspace/same': 's' });
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), 'in the sandbox'));
    await m.close('idle');
    local(user, { 'workspace/a': 'changed here', 'uploads/s/new': 'n' });
    utimesSync(path.join(home(user), 'workspace/a'), new Date(), new Date(Date.now() + 5000));
    cloud.account(user).enrollment = 2;
    await m.ensureOpen();
    const expected = cloud.saved(user), late = Object.keys(expected).find((p) => p.endsWith('/uploads/s/new'))!.split('/')[0];
    expect(late).toMatch(/^Files changed while it was off \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/); // to the second: twice on one day must not meet
    expect(expected).toEqual({ a: 'in the sandbox', same: 's', [`${late}/a`]: 'changed here', [`${late}/uploads/s/new`]: 'n' });
    await m.close('idle'); await m.ensureOpen(); await m.close('idle');
    expect(cloud.saved(user)).toEqual(expected); // once
  });

  it('a folder of the account that is a link is not followed', async () => {
    const user = newUser(), other = newUser(), m = machine(user);
    local(other, { 'workspace/secret': 'of someone else' });
    mkdirSync(home(user), { recursive: true }); symlinkSync(path.join(home(other), 'workspace'), path.join(home(user), 'workspace'));
    await failure(m.ensureOpen());
    expect(cloud.account(user).latest).toBe(0);
  });

  it('twice in the same second: the second folder gets another name', async () => {
    const user = newUser(), fixed = localFiles([{ dir: path.join(home(user), 'workspace'), to: '' }]);
    const m = new AccountMachine({ user, host: cloud.host, store: fileStateStore(path.join(home(user), 'account-sandbox.json')), local: { list: fixed.list, lateFolder: () => 'late' }, times: () => ({ pollMs: 5, closeWindowSec: 0.3, closeSettleSec: 0.4 }) });
    await m.ensureOpen();
    for (const n of [2, 3]) { await m.close('idle'); local(user, { 'workspace/a': `${n}` }); cloud.account(user).enrollment = n; await m.ensureOpen(); }
    expect(cloud.saved(user)).toEqual({ 'late/a': '2', 'late (2)/a': '3' });
    await m.close('idle');
  });

  it('the host cannot be asked: tools fail, the folder here is not touched', async () => {
    const user = newUser(), m = machine(user);
    local(user, { 'workspace/a': '1' });
    cloud.state.down = true;
    let ran = false;
    expect((await failure(m.use(async () => { ran = true; }, { changes: true }))).problem).toBe('unknown');
    expect([ran, readFileSync(path.join(home(user), 'workspace/a'), 'utf8')]).toEqual([false, '1']);
  });
});

suite('only what was really lost is called lost', () => {
  const down = () => new HostError('UNREACHABLE', 'no answer', 502);
  const gone = async (user: string) => { await fetch(`${fake.apiUrl}/sandboxes/${cloud.account(user).box!.id}`, { method: 'DELETE', headers: { 'X-API-KEY': fake.apiKey } }); };

  it('everything was saved, the host stays away until the sandbox has run out', async () => {
    const user = newUser(), m = machine(user), extend = cloud.host.extend;
    await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1')); await m.save('task');
    expect(m.saved).toBe(true);
    cloud.host.extend = async () => { throw down(); };
    for (let i = 0; i < 4; i++) { minutes(11); await m.tick(); }
    expect(m.phase).toBe('open');
    await gone(user); cloud.host.extend = extend;
    minutes(11); await m.tick();
    expect(m.view()).toMatchObject({ phase: 'closed', lost: null, unsavedSince: null });
  });

  it('closed without an answer, let go, and then the engine restarts', async () => {
    const user = newUser(), m = machine(user), close = cloud.host.close;
    await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    let n = 0; cloud.host.close = async (...a) => { if (!n++) await close(...a); throw down(); };
    expect(await m.close('idle')).toBe(false);
    cloud.host.close = close;
    const next = machine(user);
    await next.ensureOpen();
    expect(next.view().lost).toBeNull();
    expect(readFileSync(work(user, 'a'), 'utf8')).toBe('1');
    await next.close('idle');
  });

  it('closing was turned down while a program runs in the background: what it writes afterwards counts as work', async () => {
    const user = newUser(), m = machine(user), close = cloud.host.close;
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    const command = 'while true; do date > log; sleep 0.2; done';
    await m.use((box) => box.tool('start', { id: randomUUID(), command, sha256: createHash('sha256').update(command).digest('hex'), cwd: '/work', session: 's', background: true, wait: 0.3, timeout: null }), { changes: true });
    cloud.host.close = async () => { throw new HostError('REVISION_CONFLICT', 'no', 409); };
    try { expect(await m.close('idle')).toBe(false); } finally { cloud.host.close = close; }
    await fetch(`${fake.apiUrl}/sandboxes/${cloud.account(user).box!.id}`, { method: 'DELETE', headers: { 'X-API-KEY': fake.apiKey } });
    minutes(1); await failure(m.use((box) => box.tool('stat', { path: '/work' }), { changes: false }));
    expect(m.view().lost).not.toBeNull();
    await m.close('idle');
  });

  it('a sandbox runs that this engine does not hold yet: the saved list is not given as what is there', async () => {
    const user = newUser(), a = machine(user, { engine: { id: 'one', startedAt: 1, attempt: 0 } });
    await edit(a, () => writeFileSync(work(user, 'a'), '1')); await a.save('task');
    const b = machine(user, { engine: { id: 'two', startedAt: 2, attempt: 0 } });
    expect(await b.savedFiles()).toBeNull();
    await b.ensureOpen(); await b.close('idle');
    expect((await b.savedFiles())?.entries.map((e) => e.path)).toEqual(['a']);
  });

  it('used after the last save: that is lost, and it says since when', async () => {
    const user = newUser(), m = machine(user), extend = cloud.host.extend;
    await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1')); await m.save('task');
    minutes(1); const at = Date.now() + clock.offset;
    await edit(m, () => writeFileSync(work(user, 'b'), '2'));
    cloud.host.extend = async () => { throw down(); };
    await gone(user); cloud.host.extend = extend;
    await failure(m.save('interval'));
    expect(m.view().phase).toBe('closed');
    expect(Math.abs(Date.parse(m.view().lost!.since) - at)).toBeLessThan(5000);
  });

  it('the engine slept between the last save and closing: it does not close on processes that run again', async () => {
    const user = newUser(), m = machine(user), extend = cloud.host.extend;
    await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    cloud.host.extend = async (...a) => { minutes(12); return extend(...a); };
    expect(await m.close('idle')).toBe(false);
    expect(cloud.state.calls).not.toContain('close');
    cloud.host.extend = extend; expect(await m.close('idle')).toBe(true);
  });

  it('slept while the request to close was on its way and it was carried out: what may have been written meanwhile is noted', async () => {
    const user = newUser(), m = machine(user), close = cloud.host.close;
    await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    cloud.host.close = async (...a) => { await close(...a); minutes(12); };
    await m.close('idle');
    expect(m.view()).toMatchObject({ phase: 'closed', lost: { since: expect.any(String) } });
  });

  it('someone works again after closing failed: saved every five minutes, not every minute', async () => {
    const user = newUser(), m = machine(user), close = cloud.host.close;
    await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '0'));
    cloud.host.close = async () => { throw new HostError('UNIT_AUTH_INVALID', 'not now', 401); };
    expect(await m.close('idle')).toBe(false);
    cloud.host.close = close;
    const done = await m.beginTask(), n = cloud.state.calls.filter((c) => c === 'save').length;
    for (let i = 1; i <= 10; i++) { await edit(m, () => writeFileSync(work(user, 'a'), String(i))); minutes(1); await m.tick(); }
    expect(cloud.state.calls.filter((c) => c === 'save').length - n).toBeLessThanOrEqual(2);
    expect(m.view().failure).toBeNull();
    await done(); await m.close('idle');
  });
});

suite('one engine at a time', () => {
  const engine = (startedAt: number) => ({ id: `engine-${startedAt}`, startedAt, attempt: 0 });

  it('taken over by another engine: it does not open again and does not push the other one out', async () => {
    const user = newUser(), a = machine(user, { engine: engine(1) });
    await a.ensureOpen(); await edit(a, () => writeFileSync(work(user, 'a'), '1'));
    const b = machine(user, { engine: engine(2) });
    await b.ensureOpen();
    minutes(1);
    const n = cloud.state.opens.length;
    expect((await failure(edit(a, () => writeFileSync(work(user, 'a'), 'from the old engine')))).problem).toBe('lost');
    for (let i = 0; i < 3; i++) expect((await failure(a.beginTask())).problem).toBe('unknown');
    expect(readFileSync(work(user, 'a'), 'utf8')).toBe('1');
    expect(cloud.state.opens.length).toBe(n + 1); // asked once, turned down, and not again
    await edit(b, () => writeFileSync(work(user, 'a'), '2')); await b.save('task');
    expect(cloud.saved(user)).toEqual({ a: '2' });
    await b.close('idle');
  });

  it('the newer engine lost its sandbox and the older one opened first: the newer one gets it back, and says what is gone', async () => {
    const user = newUser(), a = machine(user, { engine: engine(1) }), b = machine(user, { engine: engine(2) });
    await b.ensureOpen(); await edit(b, () => writeFileSync(work(user, 'kept'), '1')); await b.save('task');
    minutes(1); await edit(b, () => writeFileSync(work(user, 'unsaved'), '1'));
    await fetch(`${fake.apiUrl}/sandboxes/${cloud.account(user).box!.id}`, { method: 'DELETE', headers: { 'X-API-KEY': fake.apiKey } });
    cloud.account(user).box = null; // the host found out when it was asked by the older one
    await a.ensureOpen();
    minutes(1);
    await failure(b.use(async () => {}, { changes: false }));
    await edit(b, () => writeFileSync(work(user, 'again'), '2'));
    expect(b.view().lost).not.toBeNull();
    await b.save('task');
    expect(cloud.saved(user)).toEqual({ kept: '1', again: '2' });
    minutes(1);
    await failure(a.use(async () => {}, { changes: false }));
    expect((await failure(a.beginTask())).problem).toBe('unknown');
    await b.close('idle');
  });

  it('its own late request took effect: it opens again instead of locking itself out', async () => {
    const user = newUser(), me = engine(1), m = machine(user, { engine: me });
    await m.ensureOpen();
    await cloud.host.open(user, { engine: me.id, startedAt: 1, attempt: ++me.attempt }); // an earlier request, carried out now
    minutes(1);
    await failure(m.use(async () => {}, { changes: false }));
    await edit(m, () => writeFileSync(work(user, 'a'), '1')); await m.save('task');
    expect(cloud.saved(user)).toEqual({ a: '1' });
    await m.close('idle');
  });

  it('a host that does not say who holds it: opened again as before', async () => {
    const user = newUser(), m = machine(user, { engine: engine(1) });
    cloud.state.namesEngine = false;
    await m.ensureOpen(); await cloud.host.open(user);
    minutes(1);
    await failure(m.use(async () => {}, { changes: false }));
    await m.use(async () => {}, { changes: false });
    await m.close('idle');
  });

  it('every request to open carries a higher number', async () => {
    const user = newUser(), m = machine(user, { engine: engine(7) }), open = cloud.host.open; let n = 0;
    cloud.host.open = async (...a) => { if (++n < 3) { cloud.state.opens.push(a[1]); throw new HostError(n === 1 ? 'SANDBOX_STARTING' : 'OPEN_SUPERSEDED', 'x', 409); } return open(...a); };
    await m.ensureOpen(); await m.close('idle'); await m.ensureOpen();
    expect(cloud.state.opens).toEqual([1, 2, 3, 4].map((attempt) => ({ engine: 'engine-7', startedAt: 7, attempt })));
    await m.close('idle');
  });

  it('the record of a newer engine is never written over, and without a record nothing is changed', async () => {
    const user = newUser(), file = path.join(home(user), 'account-sandbox.json'), a = machine(user, { engine: engine(1) });
    await a.ensureOpen(); await edit(a, () => writeFileSync(work(user, 'a'), '1'));
    const b = machine(user, { engine: engine(2) }); await b.ensureOpen();
    const record = readFileSync(file, 'utf8');
    await failure(a.save('task')); await failure(edit(a, () => {}));
    expect(readFileSync(file, 'utf8')).toBe(record);
    await b.save('task'); expect(b.saved).toBe(true);
    if (process.getuid?.() !== 0) {
      chmodSync(home(user), 0o500);
      try { let ran = false; await failure(b.use(async () => { ran = true; }, { changes: true })); expect(ran).toBe(false); } finally { chmodSync(home(user), 0o755); }
    }
    await b.close('idle');
  });
});

suite('before a task and before each use', () => {
  const down = () => new HostError('UNREACHABLE', 'no answer', 502);

  it('an open sandbox is asked about before a task; no answer means no task', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen(); cloud.state.down = true; minutes(0.1);
    expect((await failure(m.beginTask())).problem).toBe('unknown');
    cloud.state.down = false; await (await m.beginTask())(); await m.close('idle');
  });

  it('in the middle of a task a short silence is bridged, a long one is not', async () => {
    const user = newUser(), m = machine(user), done = await m.beginTask();
    cloud.state.down = true; minutes(1);
    await m.use(async () => {}, { changes: false });
    minutes(2);
    expect((await failure(m.use(async () => {}, { changes: false }))).problem).toBe('unknown');
    cloud.state.down = false; await done(); await m.close('idle');
  });

  it('the old one cannot be replaced: no new task goes into it', async () => {
    const user = newUser(), m = machine(user), close = cloud.host.close;
    await m.ensureOpen(); cloud.host.close = async () => { throw new HostError('UNIT_AUTH_INVALID', 'not now', 401); };
    minutes(5 * 60 + 1);
    expect((await failure(m.beginTask())).problem).toBe('closing');
    cloud.host.close = close; await (await m.beginTask())(); await m.close('idle');
  });

  it('nothing could be saved for an hour: a task starts only if saving works now', async () => {
    const user = newUser(), m = machine(user), done = await m.beginTask();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    storage.state.failPuts = 1000; await failure(m.save('interval')); minutes(61); await done();
    expect((await failure(m.beginTask())).problem).toBe('unsaved');
    storage.state.failPuts = 0; const again = await m.beginTask();
    expect(cloud.saved(user)).toEqual({ a: '1' });
    await again(); await m.close('idle');
  });

  it('the time is used up and the extra minutes are over: nothing more runs in it, also after reconnecting', async () => {
    const user = newUser(), m = machine(user), done = await m.beginTask();
    cloud.state.budget.reached = 'daily'; minutes(11); await m.tick();
    await m.use(async () => {}, { changes: false });
    minutes(11);
    expect((await failure(m.use(async () => {}, { changes: false }))).problem).toBe('limit');
    await done();
    const next = machine(user);
    await next.ensureOpen();
    expect((await failure(next.use(async () => {}, { changes: false }))).problem).toBe('limit');
    cloud.state.budget.reached = null; await next.close('idle');
  });
});

suite('files of this machine', () => {
  it('swapped for a link after they were listed: not read', async () => {
    const user = newUser(), other = path.join(root, 'other'); mkdirSync(path.join(other, 'sub'), { recursive: true });
    writeFileSync(path.join(other, 'secret'), 'of someone else'); writeFileSync(path.join(other, 'sub/x'), 'of someone else');
    local(user, { 'workspace/plain': 'mine', 'workspace/secret': 'mine', 'workspace/sub/x': 'mine' });
    const dir = path.join(home(user), 'workspace'), files = await localFiles([{ dir, to: '' }]).list();
    rmSync(path.join(dir, 'secret')); symlinkSync(path.join(other, 'secret'), path.join(dir, 'secret'));
    rmSync(path.join(dir, 'sub'), { recursive: true }); symlinkSync(path.join(other, 'sub'), path.join(dir, 'sub'));
    const read = async (name: string) => { const t = path.join(root, 'taken'); await files.find((x) => x.path === name)!.take(t); return readFileSync(t, 'utf8'); };
    expect(await read('plain')).toBe('mine');
    await failure(read('secret')); await failure(read('sub/x'));
  });
});

suite('what time brings', () => {

  it('extends while in use, saves every few minutes if something changed, closes when idle', async () => {
    const user = newUser(), m = machine(user);
    const done = await m.beginTask();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    minutes(6); await m.tick();
    expect(cloud.saved(user)).toEqual({ a: '1' });
    const saves = () => cloud.state.calls.filter((c) => c === 'save').length, n = saves();
    minutes(6); await m.tick();
    expect(saves()).toBe(n); // nothing changed since
    expect(cloud.state.extends).toEqual(['use']);
    minutes(60); await m.tick();
    expect(m.phase).toBe('open'); // a task is running
    await done();
    minutes(9); await m.tick();
    expect(m.phase).toBe('open');
    minutes(2); await m.tick();
    expect([m.phase, cloud.account(user).box]).toEqual(['closed', null]);
  });

  it('is extended while a save is still running, and so is one that closes', async () => {
    const user = newUser(); let go: () => void = () => {}, wait = false;
    const m = machine(user, { connect: (x) => { const box = new AccountBox(x), scan = box.scan.bind(box); box.scan = async (o) => { if (wait) await new Promise<void>((r) => { go = r; }); return scan(o); }; return box; } });
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    wait = true; const closing = m.close('idle');
    minutes(11); await m.tick();
    minutes(11); await m.tick();
    expect(m.phase).toBe('closing');
    expect(cloud.state.extends).toEqual(['save', 'save']);
    wait = false; go();
    expect(await closing).toBe(false); // the other processes had been running again for a while
    expect(await m.close('idle')).toBe(true);
    expect(cloud.saved(user)).toEqual({ a: '1' });
  });

  describe('closing without an answer', () => {
    /** A machine whose processes are watched: when they were let go, counted from the answer that gave the time. */
    function watched(user: string, times: Partial<Times> = {}) {
      const seen = { asked: 0, released: 0, wrote: false };
      const extend = cloud.host.extend;
      cloud.host.extend = async (...a) => { const r = await extend(...a); seen.asked = performance.now(); return r; };
      const m = machine(user, { times: { closeWindowSec: 0.6, closeSettleSec: 0.8, ...times }, connect: (x) => { const box = new AccountBox(x), release = box.release.bind(box); box.release = async () => {
        await release(); seen.released = performance.now();
        try { writeFileSync(work(user, 'background'), 'written after the pause'); seen.wrote = true; } catch { /* the sandbox is gone */ }
      }; return box; } });
      return { m, seen, wait: () => seen.released - seen.asked };
    }
    const later = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
    const down = () => new HostError('UNREACHABLE', 'no answer', 502);

    it('every request hangs until after its time: none of them removes what was written later', async () => {
      const user = newUser(), { m, seen, wait } = watched(user), close = cloud.host.close; const answers: string[] = [];
      await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
      cloud.host.close = async (...a) => { await later(1000); await close(...a).catch((e) => { answers.push(e.code); throw e; }); };
      expect(await m.close('idle')).toBe(false);
      expect(wait()).toBeGreaterThanOrEqual(790);
      await later(600);
      expect([answers[0], seen.wrote]).toEqual(['CLOSE_TOO_LATE', true]);
      cloud.host.close = close;
      minutes(11); await m.tick();
      expect(m.view()).toMatchObject({ phase: 'closed', lost: null });
      expect(cloud.saved(user)).toEqual({ a: '1', background: 'written after the pause' });
    });

    it('the first request gets no answer and is carried out late, the second is turned away: nothing moves before the time is over', async () => {
      const user = newUser(), { m, seen, wait } = watched(user), close = cloud.host.close; let n = 0;
      await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
      cloud.host.close = async (...a) => { if (++n > 1) throw new HostError('RATE_LIMITED', 'too many', 429); setTimeout(() => { void close(...a); }, 300); throw down(); };
      expect(await m.close('idle')).toBe(false);
      expect(wait()).toBeGreaterThanOrEqual(790);
      expect(seen.wrote).toBe(false); // it was removed while everything stood still
      cloud.host.close = close;
      const n0 = cloud.state.calls.length;
      await edit(m, () => writeFileSync(work(user, 'b'), '2')); // asks first, learns that it is gone and opens a new one
      expect(cloud.state.calls.slice(n0, n0 + 2)).toEqual(['extend', 'open']);
      expect(m.view().lost).toBeNull();
      expect(readFileSync(work(user, 'a'), 'utf8')).toBe('1');
      await m.close('idle');
    });

    it('the same with a refusal that is no proof either', async () => {
      const user = newUser(), { m, wait } = watched(user), close = cloud.host.close; let n = 0;
      await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
      cloud.host.close = async () => { throw ++n > 1 ? new HostError('UNIT_AUTH_INVALID', 'not now', 401) : down(); };
      expect(await m.close('idle')).toBe(false);
      expect(wait()).toBeGreaterThanOrEqual(790);
      cloud.host.close = close; await m.close('idle');
    });

    it.each([['turned away every time', 'UNIT_AUTH_INVALID', 401], ['refused under the lock', 'CLOSE_TOO_LATE', 409]])('%s: goes on at once', async (_n, code, status) => {
      const user = newUser(), { m, wait } = watched(user, { closeWindowSec: 5, closeSettleSec: 6 }), close = cloud.host.close;
      await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
      cloud.host.close = async () => { throw new HostError(code, 'no', status); };
      expect(await m.close('idle')).toBe(false);
      expect(wait()).toBeLessThan(2000);
      expect(m.view()).toMatchObject({ phase: 'open', unsavedSince: expect.any(String), failure: { message: expect.any(String) } });
      cloud.host.close = close; expect(await m.close('idle')).toBe(true);
    });

    it('the time cannot be asked: no request to close is sent', async () => {
      const user = newUser(), m = machine(user), extend = cloud.host.extend;
      await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
      cloud.host.extend = async () => { throw down(); };
      expect(await m.close('idle')).toBe(false);
      expect(cloud.state.calls).not.toContain('close');
      cloud.host.extend = extend; expect(await m.close('idle')).toBe(true);
    });

    it('removed, and the host stays away for another round: nothing is reported as lost', async () => {
      const user = newUser(), m = machine(user), { close, extend } = cloud.host;
      await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
      let first = true, isDown = false;
      cloud.host.close = async (...a) => { if (first) { first = false; await close(...a); isDown = true; } throw down(); };
      cloud.host.extend = async (...a) => { if (isDown) throw down(); return extend(...a); };
      expect(await m.close('idle')).toBe(false);
      expect((await failure(m.use(async () => {}, { changes: false }))).problem).toBe('unknown'); // no tool goes in before the host was asked
      for (let i = 0; i < 2; i++) { minutes(1.1); await m.tick(); }
      expect(m.phase).toBe('open');
      isDown = false; cloud.host.close = close;
      minutes(1.1); await m.tick();
      expect(m.view()).toMatchObject({ phase: 'closed', lost: null, unsavedSince: null });
      expect(cloud.saved(user)).toEqual({ a: '1' });
    });

    it('everything is saved, only closing keeps failing: after 60 minutes without use it is no longer extended', async () => {
      const user = newUser(), m = machine(user, { times: { closeWindowSec: 0.02, closeSettleSec: 0.03 } }), close = cloud.host.close;
      await m.ensureOpen(); await edit(m, () => writeFileSync(work(user, 'a'), '1'));
      cloud.host.close = async () => { throw new HostError('SANDBOX_FAILED', 'the request failed', 500); };
      const at: number[] = [];
      for (let t = 5; t <= 95; t += 5) { minutes(5); const n = cloud.state.extends.length; await m.tick(); if (cloud.state.extends.length > n) at.push(t); }
      expect(at.at(-1)).toBeGreaterThanOrEqual(60);
      expect(at.at(-1)).toBeLessThanOrEqual(75); // first tried after 10
      // someone comes back: it counts from that use
      await edit(m, () => writeFileSync(work(user, 'a'), '2'));
      const n = cloud.state.extends.length; minutes(11); await m.tick();
      expect(cloud.state.extends.length).toBeGreaterThan(n);
      cloud.host.close = close; expect(await m.close('idle')).toBe(true);
    });
  });

  it('something in the sandbox cannot be stopped: it is saved, but not removed', async () => {
    const user = newUser(); let stopped = false;
    const m = machine(user, { connect: (x) => { const box = new AccountBox(x), scan = box.scan.bind(box); box.scan = async (o) => ({ ...await scan(o), stopped }) as any; return box; } });
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    expect(await m.close('idle')).toBe(false);
    expect([m.phase, cloud.saved(user), m.saved]).toEqual(['open', { a: '1' }, false]);
    stopped = true;
    expect(await m.close('idle')).toBe(true);
  });

  it('the sandbox ends while a save is running: what was noted about the loss stays', async () => {
    const user = newUser(); let go = () => {}, reached = () => {}, wait = false; const there = new Promise<void>((r) => { reached = r; });
    const m = machine(user, { connect: (x) => { const box = new AccountBox(x), clean = box.clean.bind(box); box.clean = async () => { if (wait) { reached(); await new Promise<void>((r) => { go = r; }); } await clean(); }; return box; } });
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    wait = true; const saving = failure(m.save('task')); await there;
    await edit(m, () => writeFileSync(work(user, 'a'), '2'));
    fake.sandboxes.delete(cloud.account(user).box!.id);
    minutes(11); await m.tick(); go();
    expect((await saving).problem).toBe('lost');
    expect(m.view()).toMatchObject({ phase: 'closed', lost: { since: expect.any(String) } });
    expect(m.saved).toBe(false);
  });

  it('files that cannot be saved do not end a sandbox someone works in; the 60 minutes run from the last use', async () => {
    const user = newUser(), m = machine(user), begin = cloud.host.beginSave;
    const done = await m.beginTask();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    cloud.host.beginSave = async () => { throw new HostError('SANDBOX_STORAGE_UNAVAILABLE', 'down', 503); };
    const extended = async (after: number) => { const n = cloud.state.extends.length; minutes(after); await m.tick(); return cloud.state.extends.length > n; };
    await extended(6);
    expect([await extended(90), await extended(11)]).toEqual([true, true]);
    await done();
    expect([await extended(30), await extended(25), await extended(11)]).toEqual([true, true, false]);
    cloud.host.beginSave = begin; await m.close('idle');
  });

  it('only opened, never used: closes after 3 minutes', async () => {
    const m = machine(newUser());
    await m.ensureOpen();
    minutes(2); await m.tick(); expect(m.phase).toBe('open');
    minutes(1.5); await m.tick(); expect(m.phase).toBe('closed');
  });

  it('cannot be saved: kept for 60 minutes with a retry every minute, then no longer extended', async () => {
    const user = newUser(), m = machine(user);
    await m.ensureOpen();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    storage.state.failPuts = 1e9;
    minutes(11); await m.tick();
    expect(m.phase).toBe('open');
    const saves = () => cloud.state.calls.filter((c) => c === 'save').length;
    let n = saves();
    await m.tick(); expect(saves()).toBe(n);
    minutes(1.1); await m.tick(); expect(saves()).toBeGreaterThan(n);
    minutes(40); await m.tick();
    expect(cloud.state.extends.at(-1)).toBe('save');
    n = cloud.state.extends.length;
    minutes(30); await m.tick();
    expect(cloud.state.extends.length).toBe(n);
    fake.sandboxes.clear();
    minutes(10); await m.tick();
    expect(m.view()).toMatchObject({ phase: 'closed', lost: { since: expect.any(String) } });
  });

  it('time is used up: no new task, the running one is stopped after 10 minutes, then everything is saved and closed', async () => {
    const user = newUser(); let stopped = 0;
    const m = machine(user, { onLimit: () => { stopped++; } });
    const done = await m.beginTask();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    cloud.state.budget = { reached: 'daily', dayLeftSec: 0, monthLeftSec: 1, dailyMinutes: 120 };
    minutes(11); await m.tick(); expect(stopped).toBe(0);
    expect((await failure(m.beginTask())).problem).toBe('limit');
    minutes(11); await m.tick(); expect(stopped).toBe(1);
    await done(); await m.tick();
    expect([m.phase, cloud.saved(user)]).toEqual(['closed', { a: '1' }]);
    const e = await failure(m.beginTask());
    expect([e.problem, e.budget.reached]).toEqual(['limit', 'daily']);
  });

  it('an old sandbox is saved and replaced before the next task', async () => {
    const user = newUser(), m = machine(user);
    await (await m.beginTask())();
    await edit(m, () => writeFileSync(work(user, 'a'), '1'));
    const id = cloud.account(user).box!.id;
    minutes(5 * 60 + 1);
    const done = await m.beginTask();
    expect(cloud.account(user).box!.id).not.toBe(id);
    expect(readFileSync(work(user, 'a'), 'utf8')).toBe('1');
    await done(); await m.close('idle');
  });

  it('something is using it: it does not close underneath', async () => {
    const user = newUser(), m = machine(user);
    let release!: () => void;
    const using = m.use(() => new Promise<void>((r) => { release = r; }), { changes: true });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(await m.close('replace')).toBe(false);
    release(); await using;
    expect(await m.close('replace')).toBe(true);
  });
});

describe('lists and records', () => {
  const f = (p: string, over: unknown[] = []) => { const e: unknown[] = ['f', p, 0, 1, 'a'.repeat(64), 'b'.repeat(32)]; over.forEach((v, i) => { if (v !== undefined) e[i] = v; }); return JSON.stringify(e); };
  const parse = (lines: string[], over: object = {}) => { const text = lines.map((l) => `${l}\n`).join(''); return parseManifest(text, { entries: lines.length, digest: digestOf(text), ...over }); };
  it('keeping earlier contents never drops them silently: over the limit it throws', () => {
    const list = (paths: string[]) => { const text = paths.sort().map((p) => `${f(p)}\n`).join(''); return parseManifest(text, { entries: paths.length, digest: digestOf(text) }); };
    const before = list(Array.from({ length: 20_000 }, (_, i) => `a/${String(i).padStart(5, '0')}`));
    expect(keepEarlier(list([]), before, [], ['a']).files).toBe(20_000);
    expect(() => keepEarlier(list(['b']), before, [], ['a'])).toThrow(ManifestError);
  });
  it('accepts a good list', () => { expect(parse([f('a'), JSON.stringify(['d', 'b']), JSON.stringify(['l', 'c', '../x'])]).files).toBe(1); });
  it.each<[string, () => unknown]>([
    ['fewer entries than declared', () => parse([f('a')], { entries: 2 })], ['no count', () => parse([f('a')], { entries: undefined })], ['another digest', () => parse([f('a')], { digest: 'x' })],
    ['cut inside the last line', () => { const text = f('a'); return parseManifest(text, { entries: 1, digest: digestOf(text) }); }],
    ['a missing field', () => parse([JSON.stringify(['f', 'a', 0, 1, 'a'.repeat(64)])])], ['an unknown kind', () => parse([JSON.stringify(['x', 'a'])])], ['a line that is not JSON', () => parse(['nope'])],
    ['not sorted', () => parse([f('b'), f('a')])], ['a path twice', () => parse([f('a'), f('a')])], ['inside a file', () => parse([f('a'), f('a/b')])], ['inside a link', () => parse([JSON.stringify(['l', 'a', '/etc']), f('a/b')])],
    ...['../a', '/a', 'a//b', 'a/./b', 'a/', '', 'a\0b'].map((p): [string, () => unknown] => [`path ${JSON.stringify(p)}`, () => parse([f(p)])]),
    ['spaces between the fields', () => parse([f('a').replaceAll(',', ', ')])], ['a negative size', () => parse([f('a', [, , , -1])])],
  ])('rejects %s', (_name, run) => { expect(run).toThrow(ManifestError); });

  it('a damaged record counts as unsaved work, a missing one does not', () => {
    const file = path.join(root, 'r.json');
    expect(fileStateStore(file).load().changedAt).toBeNull();
    writeFileSync(file, '{"version":1,"chang');
    expect(fileStateStore(file).load()).toMatchObject({ changedAt: expect.any(Number), imported: null });
  });

  it('takes the host credential out of the environment', () => {
    const env: any = { [HOST_URL_ENV]: 'http://127.0.0.1:1', [HOST_TOKEN_ENV]: 'x'.repeat(32), OTHER: '1' };
    expect(hostFromEnv(env)).not.toBeNull();
    expect(env).toEqual({ OTHER: '1' });
    expect(hostFromEnv({})).toBeNull();
    expect(() => hostFromEnv({ [HOST_URL_ENV]: 'http://elsewhere.example.com', [HOST_TOKEN_ENV]: 'x'.repeat(32) })).toThrow();
  });
  it('no answer from the host is not an answer', async () => {
    await expect(createHttpHost('http://127.0.0.1:1', 'x'.repeat(32)).status('u')).rejects.toMatchObject({ code: 'UNREACHABLE' });
    let answer = '{}';
    const server = (await import('node:http')).createServer((_q, res) => { res.setHeader('Content-Type', 'application/json'); res.end(answer); });
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => r()); });
    try {
      const host = createHttpHost(`http://127.0.0.1:${(server.address() as any).port}`, 'x'.repeat(32));
      for (const ask of [host.commit('u', 1, 's'), host.close('u', 1, 1, 'x'), host.open('u'), host.extend('u', 1, 'use'), host.status('u')]) await expect(ask).rejects.toMatchObject({ code: 'UNREACHABLE' }); // 200, but it says nothing
      for (const part of ['{"expiresAt":"2026-01-01T00:00:00Z","budget":{}}']) { answer = part; await expect(host.extend('u', 1, 'use')).rejects.toMatchObject({ code: 'UNREACHABLE' }); } // without the time of the host nothing can be closed
      answer = '{"revision":3,"savedAt":"2026-01-01T00:00:00Z","removed":0}';
      expect((await host.commit('u', 1, 's') as any).revision).toBe(3);
    } finally { server.closeAllConnections(); server.close(); }
  });
});
