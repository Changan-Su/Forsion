/**
 * The program inside a sandbox that the engine's tools talk to, through the real client. Runs in a local folder; with
 * ACCOUNT_SANDBOX_IMAGE (scripts/account-sandbox-image) everything runs in a Linux container instead.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
// @ts-expect-error plain JS helper shared with scripts
import { startFakeE2b } from '../scripts/lib/fake-e2b.mjs';
import { AccountBox } from '../src/accountSandbox/box.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const image = process.env.ACCOUNT_SANDBOX_IMAGE;
const suite = describe.skipIf(process.platform === 'win32');
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const failure = async (p: Promise<unknown>): Promise<any> => { try { await p; } catch (e) { return e; } throw new Error('expected it to fail'); };

let fake: any, box: AccountBox;
beforeAll(async () => {
  if (process.platform === 'win32') return;
  fake = await startFakeE2b(image ? { container: image } : {});
  const made: any = await (await fetch(`${fake.apiUrl}/sandboxes`, { method: 'POST', headers: { 'X-API-KEY': fake.apiKey }, body: JSON.stringify({ templateID: 't', timeout: 900 }) })).json();
  box = new AccountBox({ sandboxId: made.sandboxID, domain: fake.domain, accessToken: made.envdAccessToken, trafficToken: '', sandboxUrl: fake.sandboxUrl });
  await box.install();
  expect((await box.sandbox.run('mkdir -p /work', { timeoutMs: 10_000 })).exitCode).toBe(0);
});
afterAll(async () => { await fake?.stop(); });

const start = (command: string, over: Record<string, unknown> = {}) => box.tool('start', { id: randomUUID(), command, sha256: sha(command), cwd: '/work', session: 's1', wait: 10, timeout: 60, ...over });
const write = (path: string, text: string, over = {}) => box.tool('write', { path, data: Buffer.from(text).toString('base64'), sha256: sha(text), parents: true, ...over });
const read = async (path: string) => Buffer.from((await box.tool('read', { path, limit: 1 << 20 })).data, 'base64').toString();
const alive = async (pattern: string) => (await box.sandbox.run(`pgrep -f ${pattern} | wc -l`, { timeoutMs: 10_000 })).stdout.trim() !== '0';

suite('commands', () => {
  it('gives back both streams and the exit code, and is not changed on the way', async () => {
    const command = 'echo "to $((1+1)) 名字"; printf \'%s\' "a\\"b" >&2; exit 3';
    const r = await start(command);
    expect(r.status).toMatchObject({ state: 'exited', code: 3, timedOut: false });
    expect([r.out.text, r.err.text, r.sha256]).toEqual(['to 2 名字\n', 'a"b', sha(command)]);
    expect((await failure(start('echo hi', { sha256: sha('echo ho') }))).code).toBe('CHANGED');
    expect((await failure(start('echo hi', { cwd: '/work/nowhere' }))).code).toBe('ENOENT');
  });

  it('starts once per id, also when the answer got lost', async () => {
    const id = randomUUID();
    fake.behaviour.dropCommands = /tools\.py' 'start'/; fake.behaviour.dropAfterMs = 700;
    const run = start('echo x >> once.txt; sleep 1; echo done', { id });
    await new Promise((r) => { setTimeout(r, 900); });
    fake.behaviour.dropCommands = null;
    expect((await run).out.text).toBe('done\n');
    await start('echo x >> once.txt', { id });
    expect(await read('/work/once.txt')).toBe('x\n');
  });

  it('a call that stops waiting leaves the command running, and it can be asked for again', async () => {
    const id = randomUUID();
    const first = await start('sleep 1.5; echo late', { id, wait: 0.2 });
    expect(first.status.state).toBe('running');
    const then = await box.tool('wait', { id, wait: 10 });
    expect([then.status.state, then.out.text]).toEqual(['exited', 'late\n']);
  });

  it('time runs out: everything the command started is gone, and the output so far is there', async () => {
    const mark = `8${Math.floor(Math.random() * 1e6)}.5`;
    const r = await start(`echo before; sleep ${mark} & sleep ${mark}`, { timeout: 1 });
    expect(r.status).toMatchObject({ state: 'exited', timedOut: true, leftover: false });
    expect(r.out.text).toBe('before\n');
    expect(await alive(`"[s]leep ${mark}"`)).toBe(false);
  });

  it('the end of a command does not wait for what it left in the background', async () => {
    const at = Date.now();
    const r = await start('sleep 5 & echo ready');
    expect([r.status.state, r.status.code, r.status.leftover, r.out.text]).toEqual(['exited', 0, true, 'ready\n']);
    expect(Date.now() - at).toBeLessThan(4500);
  });

  it('background processes: listed per conversation, output from a position, input, stopping', async () => {
    const id = randomUUID();
    await start('echo hello; while read -r l; do echo "got $l"; done', { id, background: true, merge: true, stdin: true, timeout: null, wait: 0.3 });
    expect((await box.tool('list', { session: 's1' })).commands.map((c: any) => c.id)).toEqual([id]);
    expect((await box.tool('list', { session: 's2' })).commands).toEqual([]);
    await box.tool('stdin', { id, session: 's1', text: 'one\n' });
    const seen = await box.tool('output', { id, session: 's1', offset: 6, limit: 1000, wait: 3 });
    expect(seen.data).toMatchObject({ text: 'got one\n', from: 6, to: 14 });
    expect((await failure(box.tool('stop', { id, session: 's2' }))).code).toBe('NO_COMMAND');
    expect((await box.tool('stop', { id, session: 's1' })).gone).toBe(true);
    expect((await box.tool('list', { session: 's1' })).commands[0].status).toMatchObject({ state: 'exited', stopped: true });
    expect((await failure(box.tool('stdin', { id, session: 's1', text: 'x' }))).code).toBe('ENDED');
  });

  it('keeps the end of a very long output and says how much went', async () => {
    const r = await start('head -c 9000000 /dev/zero | tr "\\0" a; echo; echo the end', { merge: true });
    expect(r.out.total).toBeGreaterThan(9_000_000);
    expect(r.status.dropped[0]).toBeGreaterThan(4_000_000);
    expect(r.out.tail.endsWith('\nthe end\n')).toBe(true);
  });

  it('a process left running counts as a change to save', async () => {
    const id = randomUUID();
    const empty = { manifest: '', digest: sha(''), maxFile: 1 };
    await box.sandbox.run('rm -rf /work/* /work/.[!.]*', { timeoutMs: 10_000 });
    await (box as any).call('place', empty, 30_000);
    await start('sleep 30', { id, background: true, wait: 0.2 });
    expect((await box.scan({ seconds: 5 }) as any).background).toBe(true);
    await box.tool('stop', { id, session: 's1' });
    // The `sleep` an earlier test left behind counts just as well, until it has ended.
    await vi.waitFor(async () => { expect((await box.scan({ seconds: 5 }) as any).background).toBe(false); }, { timeout: 15_000, interval: 500 });
  });
});

suite('files', () => {
  it('writes only over what the engine last saw', async () => {
    await write('/work/d/a.txt', 'one', { expect: null });
    expect(await read('/work/d/a.txt')).toBe('one');
    expect((await failure(write('/work/d/a.txt', 'two', { expect: null }))).code).toBe('CHANGED');
    await start('echo changed > d/a.txt');
    expect((await failure(write('/work/d/a.txt', 'two', { expect: sha('one') }))).code).toBe('CHANGED');
    expect(await read('/work/d/a.txt')).toBe('changed\n');
    await write('/work/d/a.txt', 'two', { expect: sha('changed\n') });
    expect(await read('/work/d/a.txt')).toBe('two');
    expect((await failure(box.tool('delete', { path: '/work/d/a.txt', work: '/work', expect: sha('one') }))).code).toBe('CHANGED');
    expect((await box.tool('readdir', { path: '/work/d' })).entries.map((e: any) => e.name)).toEqual(['a.txt']); // no half files left
  });

  it('several at the same time: only one of them replaces what they all had read', async () => {
    await write('/work/r.txt', 'start', { expect: null });
    const tries = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => write('/work/r.txt', `${i}`.repeat(2_000_000), { expect: sha('start') })));
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    for (const t of tries) if (t.status === 'rejected') expect(t.reason.code).toBe('CHANGED');
    expect((await box.tool('readdir', { path: '/work' })).entries.filter((e: any) => e.name.endsWith('.tmp'))).toEqual([]);
  });

  it('what is meant as a file is never deleted as a folder', async () => {
    await write('/work/dir/in.txt', 'x', { parents: true });
    expect((await failure(box.tool('delete', { path: '/work/dir', work: '/work', fileOnly: true }))).code).toBe('EISDIR');
    expect(await read('/work/dir/in.txt')).toBe('x');
  });

  it('a write asked for twice is done once, and a large one goes through', async () => {
    const big = 'x'.repeat(300_000);
    fake.behaviour.dropCommands = /tools\.py' 'write'/; fake.behaviour.dropAfterMs = 600;
    const w = write('/work/big.txt', big, { expect: null });
    await new Promise((r) => { setTimeout(r, 700); });
    fake.behaviour.dropCommands = null;
    await w; // the second asking finds its own work, not a file that should not be there
    expect((await box.tool('stat', { path: '/work/big.txt' })).size).toBe(300_000);
  });

  it('keeps the mode and writes through a link', async () => {
    await start('echo a > run.sh; chmod 755 run.sh; ln -s run.sh link');
    await write('/work/link', 'echo b\n');
    const r = await start('cat run.sh; test -x run.sh && test -L link && echo same');
    expect(r.out.text).toBe('echo b\nsame\n');
  });

  it('moves, copies and deletes, but never the work folder or what is above it', async () => {
    await write('/work/m/x.txt', 'x'); await write('/work/m/sub/y.txt', 'y');
    await box.tool('copy', { from: '/work/m', to: '/work/n', work: '/work' });
    await box.tool('move', { from: '/work/m/x.txt', to: '/work/n/sub', work: '/work' });
    expect(await read('/work/n/sub/x.txt')).toBe('x');
    expect((await failure(box.tool('copy', { from: '/work/n/sub/x.txt', to: '/work/n/x.txt', work: '/work' }))).code).toBe('EXISTS');
    await box.tool('copy', { from: '/work/n/sub/x.txt', to: '/work/n/x.txt', work: '/work', overwrite: true });
    expect((await failure(box.tool('move', { from: '/work/n', to: '/work/n/sub/z', work: '/work' }))).message).toContain('into itself');
    for (const path of ['/work', '/work/', '/work/n/..']) expect((await failure(box.tool('delete', { path, work: '/work' }))).message).toContain('refusing');
    expect((await failure(box.tool('move', { from: '/work', to: '/work2', work: '/work' }))).message).toContain('refusing');
    await box.tool('delete', { path: '/work/n', work: '/work' });
    expect((await failure(box.tool('stat', { path: '/work/n' }))).code).toBe('ENOENT');
  });

  it('refuses what is not a plain file, and what is too large', async () => {
    await start('mkfifo pipe; head -c 5000 /dev/zero > five');
    expect((await failure(box.tool('read', { path: '/work/pipe', limit: 100 }))).message).toContain('not a regular file');
    expect((await failure(box.tool('read', { path: '/work', limit: 100 }))).code).toBe('EISDIR');
    expect((await failure(box.tool('read', { path: '/work/five', limit: 100 }))).code).toBe('TOO_LARGE');
  });

  it('searches text and names, without what can be installed again', async () => {
    await write('/work/s/one.py', 'def Alpha():\n  return 1\n'); await write('/work/s/two.md', 'alpha\n'); await write('/work/s/node_modules/x.js', 'alpha');
    const all = await box.tool('search', { path: '/work/s', pattern: 'alpha', max: 10, seconds: 10 });
    expect(all.hits).toEqual([['one.py', 1, 'def Alpha():'], ['two.md', 1, 'alpha']]);
    expect((await box.tool('search', { path: '/work/s', pattern: '(?<w>alpha)', caseSensitive: true, include: '\\.md$', max: 10, seconds: 10 })).hits).toHaveLength(1);
    expect((await box.tool('search', { path: '/work/s', pattern: 'a', max: 1, seconds: 10 })).capped).toBe(true);
    expect((await box.tool('glob', { path: '/work/s', include: '\\.(py|md)$', max: 10 })).files).toEqual(['one.py', 'two.md']);
  });

  it.skipIf(!image)('reads documents', async () => {
    await start(`python3 - <<'X'
import docx, openpyxl, pptx
from reportlab.pdfgen import canvas
d = docx.Document(); d.add_paragraph('a word'); d.save('a.docx')
b = openpyxl.Workbook(); b.active['A1'] = 'cell'; b.save('a.xlsx')
p = pptx.Presentation(); s = p.slides.add_slide(p.slide_layouts[0]); s.shapes.title.text = 'slide'; p.save('a.pptx')
c = canvas.Canvas('a.pdf'); c.drawString(72, 700, 'page one'); c.showPage(); c.drawString(72, 700, 'page two'); c.save()
X`);
    const text = async (name: string) => JSON.stringify((await box.tool('document', { path: `/work/${name}`, limit: 1 << 24 })).pages);
    expect(await text('a.docx')).toContain('a word'); expect(await text('a.xlsx')).toContain('cell'); expect(await text('a.pptx')).toContain('slide');
    expect(await text('a.pdf')).toMatch(/\[1,"page one.*\[2,"page two/);
  });
});
