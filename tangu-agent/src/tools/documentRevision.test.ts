import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTanguProfile } from '../profiles/tangu.js';
import { listCheckpoints, restoreCodeCheckpoint, snapshotBeforeWrite } from '../services/checkpoints.js';
import { executeTool } from './registry.js';
import { DOCUMENT_REVISION_TOOLS, documentRevisionProvider } from './hostExec.js';
import type { ToolContext } from './toolTypes.js';
import { writeTargetsOf, WRITE_TOOLS } from './writeTargets.js';

let cwd: string;
const file = (name: string) => path.join(cwd, name);
const original = '---\r\ntitle: Test\n---\r\n# Header\n\nBody here\r\n\r\n[[Link]] ^anchor\n![[photo.png]]\r\n<!-- comment -->';
const item = (name: string) => ({
  path: name + '.md', to: name + '-new.md',
  changes: [{ before: 'Body here', basis: 'quote', line: 6, style: 'bold' }],
});
const run = async (saving: boolean, items: unknown[], extra: Partial<ToolContext> = {}) => {
  const tool = DOCUMENT_REVISION_TOOLS[saving ? 'save_document_revision' : 'preview_document_revision'];
  const ctx = { userId: 'u', sessionId: 's', appId: 'app', cwd, execMode: 'host', userConfirmedCall: saving, ...extra } as ToolContext;
  return JSON.parse(await tool.execute({ items }, ctx)).results;
};

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'revision-test-'));
  await fs.writeFile(file('a.md'), original);
});
afterEach(() => fs.rm(cwd, { recursive: true, force: true }));

describe('document revisions', () => {
  it('previews without writing and saves only the approved selection byte-for-byte', async () => {
    const [preview] = await run(false, [item('a')]);
    expect(preview.changes[0]).toMatchObject({ field: 'bodyStyle', locator: { line: 6 }, after: '**Body here**' });
    const approved = { ...item('a'), previewId: preview.previewId };
    expect(existsSync(file(approved.to))).toBe(false);
    for (const extra of [{ userConfirmedCall: false }, { sessionId: 'other' }, { userTurnSignal: AbortSignal.abort() }]) {
      expect((await run(true, [approved], extra))[0].status).not.toBe('saved');
    }
    expect((await run(true, [{ ...approved, to: 'changed.md' }]))[0].status).toBe('skipped');
    expect((await run(true, [approved]))[0].status).toBe('saved');
    expect(await fs.readFile(file(approved.to), 'utf8')).toBe(original.replace('Body here', '**Body here**'));
    expect(await fs.readFile(file('a.md'), 'utf8')).toBe(original);
  });

  it('protects front matter, headings, references, comments, unsupported files and originals', async () => {
    const changes = [2, 4, 8, 9, 10].map(line => ({
      ...item('a'), changes: [{ line, basis: 'quote', before: original.split(/\r?\n/)[line - 1], after: 'Rewritten' }],
    }));
    const list = [...changes, { ...item('a'), to: 'a.md' }, { ...item('a'), path: 'a.canvas' }, item('missing')];
    expect((await run(false, list)).every((r: any) => r.status === 'skipped')).toBe(true);
    expect(await fs.readdir(cwd)).toEqual(['a.md']);
  });

  it('checks every digest and destination, and retries only remaining items', async () => {
    for (const key of ['b', 'c']) await fs.writeFile(file(key + '.md'), original);
    const items = ['a', 'b', 'c'].map(item);
    const preview = await run(false, items);
    const plans = items.map((it, i) => ({ ...it, previewId: preview[i].previewId }));
    await fs.writeFile(file('b.md'), original.replace('Header', 'Edited'));
    await fs.writeFile(file('c-new.md'), 'user data');
    const batch = await run(true, plans);
    expect(batch.map((r: any) => r.status)).toEqual(['saved', 'skipped', 'conflict']);
    expect(existsSync(file('b-new.md'))).toBe(false);
    expect(await fs.readFile(file('c-new.md'), 'utf8')).toBe('user data');
    await fs.rename(file('c-new.md'), file('keep.md'));
    expect((await run(true, plans)).map((r: any) => r.status)).toEqual(['skipped', 'skipped', 'saved']);
  });

  it.each(['signal', 'userTurnSignal'] as const)('honors %s during the last directory lookup before creation', async key => {
    const [preview] = await run(false, [item('a')]);
    const plan = { ...item('a'), previewId: preview.previewId };
    const abort = new AbortController();
    const realpath = fs.realpath;
    const spy = vi.spyOn(fs, 'realpath').mockImplementationOnce(realpath).mockImplementationOnce(async target => {
      const parent = await realpath(target);
      abort.abort();
      return parent;
    });
    try {
      const results = await run(true, [plan, plan], { [key]: abort.signal });
      expect(results.map((r: any) => r.status)).toEqual(['cancelled', 'cancelled']);
      expect(await fs.readdir(cwd)).toEqual(['a.md']);
      expect(await fs.readFile(file('a.md'), 'utf8')).toBe(original);
    } finally { spy.mockRestore(); }
    expect((await run(true, [plan]))[0].status).toBe('saved');
  });

  it('closes without writing or removing a user replacement if stopped while opening', async () => {
    const [preview] = await run(false, [item('a')]);
    const plan = { ...item('a'), previewId: preview.previewId };
    const abort = new AbortController();
    const open = fs.open;
    const spy = vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const handle = await open(...args);
      await fs.rename(file(plan.to), file('opened.md'));
      await fs.writeFile(file(plan.to), 'replacement');
      abort.abort();
      return handle;
    });
    try {
      const result = await run(true, [plan], { signal: abort.signal });
      expect(result[0].status).toBe('incomplete');
      expect(await fs.readFile(file('opened.md'), 'utf8')).toBe('');
      expect(await fs.readFile(file(plan.to), 'utf8')).toBe('replacement');
      expect(await fs.readFile(file('a.md'), 'utf8')).toBe(original);
    } finally { spy.mockRestore(); }
  });

  it('rewinds only committed revisions, preserving racing creates, skipped targets and subsequent edits', async () => {
    vi.stubEnv('TANGU_HOME', file('home'));
    const profile = createTanguProfile({ sandboxMode: 'none' });
    profile.toolLoadout.providers = [documentRevisionProvider];
    const ctx = { userId: 'u', sessionId: 's', appId: 'app', runId: 'r', cwd, execMode: 'host', profile,
      userConfirmedCall: true, hostSandbox: { mode: 'off', network: 'deny' } } as ToolContext;
    const items = ['saved.md', 'race.md', 'edited.md', 'skip.md', 'recreated.md'].map(to => ({ ...item('a'), to }));
    const preview = await run(false, items);
    const plans = items.map((it, i) => ({ ...it, previewId: preview[i].previewId }));
    plans[3].previewId = 'invalid';
    const open = fs.open;
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      if (args[0] === file('race.md')) await fs.writeFile(file('race.md'), 'user created');
      if (args[0] === file('edited.md')) await fs.writeFile(file('skip.md'), 'also user created');
      const handle = await open(...args);
      if (args[0] === file('edited.md')) {
        const close = handle.close.bind(handle);
        vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
          await close();
          await fs.writeFile(file('edited.md'), 'user edited');
        });
      }
      return handle;
    });
    try {
      await fs.writeFile(file('recreated.md'), 'before this run');
      await snapshotBeforeWrite('s', 'r', [file('recreated.md')]);
      await fs.unlink(file('recreated.md'));
      const reply = await executeTool({ id: 'save', type: 'function', function: {
        name: 'save_document_revision', arguments: JSON.stringify({ items: plans }),
      } }, ctx);
      expect(reply.isError, reply.result).toBe(false);
      expect(JSON.parse(reply.result).results.map((r: any) => r.status)).toEqual(['saved', 'conflict', 'saved', 'skipped', 'saved']);
      const checkpoints = await listCheckpoints('s');
      const report = await restoreCodeCheckpoint('s', 'r');
      expect(await fs.readFile(file('race.md'), 'utf8')).toBe('user created');
      expect(await fs.readFile(file('skip.md'), 'utf8')).toBe('also user created');
      expect(await fs.readFile(file('edited.md'), 'utf8')).toBe('user edited');
      expect(await fs.readFile(file('a.md'), 'utf8')).toBe(original);
      expect(existsSync(file('saved.md'))).toBe(false);
      expect(await fs.readFile(file('recreated.md'), 'utf8')).toBe('before this run');
      expect(checkpoints[0].files).toEqual([file('recreated.md'), file('saved.md'), file('edited.md')]);
      expect(report.deleted).toEqual([file('saved.md')]);
      expect(report.conflicts).toEqual([file('edited.md')]);
    } finally { spy.mockRestore(); vi.unstubAllEnvs(); }
  });

  it('offers text line links, preserves a BOM and mixed newlines, and localizes preservation limits', async () => {
    const text = '\uFEFFStart\r\nOld\rAfter\n';
    await fs.writeFile(file('lines.txt'), text);
    const plan = { path: 'lines.txt', to: 'draft.txt', changes: [{ line: 2, before: 'Old', after: 'New', basis: 'quote' }] };
    const zh = { uiSettings: { locale: { value: 'zh', allowed: ['zh', 'en'] } } };
    const [p] = await run(false, [plan], zh);
    expect(p.changes[0].link).toBe(`[[${file('lines.txt')}#L2]]`);
    expect(p.preservation).toContain('纯文本');
    expect((await run(true, [{ ...plan, previewId: p.previewId }], zh))[0].status).toBe('saved');
    expect(await fs.readFile(file('draft.txt'), 'utf8')).toBe(text.replace('Old', 'New'));
  });

  it('reports an incomplete save and never overwrites the partial file on retry', async () => {
    const change = item('a');
    const [preview] = await run(false, [change]);
    const plan = { ...change, previewId: preview.previewId };
    const open = fs.open;
    const spy = vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const handle = await open(...args);
      vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(new Error('disk full'));
      return handle;
    });
    try {
      expect((await run(true, [plan]))[0]).toMatchObject({ status: 'incomplete', reason: 'disk full' });
      expect((await run(true, [plan]))[0].status).toBe('conflict');
      expect(await fs.readFile(file('a.md'), 'utf8')).toBe(original);
    } finally { spy.mockRestore(); }
  });

  it('declares mandatory approval and enumerates every destination for checkpoints', () => {
    const name = 'save_document_revision';
    expect(DOCUMENT_REVISION_TOOLS[name].capabilities).toMatchObject({ approval: 'always', sideEffect: 'write' });
    expect(WRITE_TOOLS.has(name)).toBe(true);
    expect(writeTargetsOf({ function: { name, arguments: JSON.stringify({ items: [item('a'), item('b')] }) } } as any))
      .toEqual(['a-new.md', 'b-new.md']);
  });
});
