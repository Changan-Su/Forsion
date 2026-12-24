/**
 * 写工具落盘后的行尾:apply_patch / edit_file / multi_edit 改 CRLF 文件,盘上逐字节核对。
 * 纯匹配逻辑在 applyPatch.test.ts;这里走真工具,含 host、云端会话目录、云端直写三条写路径。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cloud = vi.hoisted(() => ({ dir: null as string | null, files: new Map<string, Buffer>() }));
vi.mock('../src/sandbox/sessionSandbox.js', async (orig) => ({
  ...(await orig<object>()),
  getSessionDir: async () => { if (!cloud.dir) throw new Error('no session dir'); return cloud.dir; },
  markSessionDirty: () => {},
}));
vi.mock('../src/tools/fileWorkspace.js', async (orig) => ({
  ...(await orig<object>()),
  readWorkspaceFileRaw: async (_u: string, _a: string, _s: unknown, p: string) => (cloud.files.has(p) ? { content: cloud.files.get(p)!, mimeType: 'text/plain' } : null),
  writeFile: async (_u: string, _a: string, _s: unknown, p: string, c: string) => { cloud.files.set(p, Buffer.from(c, 'utf-8')); return `wrote ${p}`; },
}));

import { HOST_TOOLS } from '../src/tools/hostExec.js';
import { applyPatchProvider } from '../src/tools/builtin/applyPatch.js';

let dir: string;
const applyPatch = applyPatchProvider.tools()[0] as any;
const host = () => ({ cwd: dir, sessionId: 'eol', userId: 'u', appId: 'a', execMode: 'host' as const }) as any;
const sandbox = () => ({ sessionId: 'eol', userId: 'u', appId: 'a', execMode: 'sandbox' as const }) as any;
const put = (f: string, s: string) => writeFileSync(path.join(dir, f), s);
const disk = (f: string) => readFileSync(path.join(dir, f)).toString('utf-8');
const patch = (...l: string[]) => ({ patch: ['*** Begin Patch', ...l, '*** End Patch'].join('\n') });
const PY = 'if x:\r\n    y = 1\r\ny = 1\r\nprint(y)\r\n';
const PY_OK = 'if x:\r\n    y = 1\r\ny = 2\r\nprint(y)\r\n';
const FIX_PY = ['*** Update File: a.py', '@@', '-y = 1', '+y = 2'];

beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'tangu-eol-')); cloud.dir = null; cloud.files.clear(); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('apply_patch 写盘', () => {
  it('host:CRLF 改对行、行尾不变', async () => {
    put('a.py', PY);
    expect(await applyPatch.execute(patch(...FIX_PY), host())).toMatch(/updated a\.py/);
    expect(disk('a.py')).toBe(PY_OK);
  });
  it('云端会话目录与云端直写:结果与 host 相同', async () => {
    put('a.py', PY); cloud.dir = dir;
    expect(await applyPatch.execute(patch(...FIX_PY), sandbox())).toMatch(/updated a\.py/);
    expect(disk('a.py')).toBe(PY_OK);
    cloud.dir = null; cloud.files.set('a.py', Buffer.from('\uFEFF' + PY));
    expect(await applyPatch.execute(patch(...FIX_PY), sandbox())).toMatch(/updated a\.py/);
    expect(cloud.files.get('a.py')!.equals(Buffer.from('\uFEFF' + PY_OK))).toBe(true);
  });
  it('Move to:新文件保留 BOM、CRLF 与无末尾换行', async () => {
    put('a.txt', '\uFEFFa\r\nb\r\nc');
    expect(await applyPatch.execute(patch('*** Update File: a.txt', '*** Move to: b.txt', '@@', ' a', '-b', '+B'), host())).toMatch(/moved/);
    expect(existsSync(path.join(dir, 'a.txt'))).toBe(false);
    expect(disk('b.txt')).toBe('\uFEFFa\r\nB\r\nc');
  });
  it('第二个文件的修改有歧义:整份补丁不写,第一个文件逐字节不变', async () => {
    const two = 'if a:\r\n    z = 1\r\nif b:\r\n    z = 1\r\n';
    put('a.py', PY); put('b.py', two);
    const r = await applyPatch.execute(patch(...FIX_PY, '*** Update File: b.py', '@@', '-z = 1', '+z = 2'), host());
    expect(r).toMatch(/^Error: .*lines 2, 4.*b\.py/s);
    expect([disk('a.py'), disk('b.py')]).toEqual([PY, two]);
  });
});

describe('edit_file / multi_edit 写盘', () => {
  const edit = async (before: string, old_string: string, new_string: string): Promise<[string, string]> => {
    put('t.txt', before);
    const one = await HOST_TOOLS.edit_file.execute({ path: 't.txt', old_string, new_string }, host()) as string;
    const after = disk('t.txt');
    put('t.txt', before);
    await HOST_TOOLS.multi_edit.execute({ path: 't.txt', edits: [{ old_string, new_string }] }, host());
    expect(disk('t.txt')).toBe(after); // 两个工具口径一致
    return [one, after];
  };
  it('CRLF:多行 old_string 能匹配,新行写成 CRLF', async () => {
    expect((await edit('a\r\nb\r\nc\r\n', 'a\nb', 'a\nB'))[1]).toBe('a\r\nB\r\nc\r\n');
    expect((await edit('a\r\nb\r\nc\r\n', 'b', 'b1\nb2'))[1]).toBe('a\r\nb1\r\nb2\r\nc\r\n');
    expect((await edit('a\r\nb\r\nc\r\n', 'b\n', ''))[1]).toBe('a\r\nc\r\n');
    expect((await edit('a\r\nb', 'b', 'b\nc'))[1]).toBe('a\r\nb\r\nc');
  });
  it('混合行尾:只动改过的地方', async () => {
    expect((await edit('a\r\nb\nc\r\nd\n', 'a\nb\nc', 'A\nb\nC'))[1]).toBe('A\r\nb\nC\r\nd\n');
    expect((await edit('a\r\nb\nc\r\nd', 'b\nc', 'B\nC\nD'))[1]).toBe('a\r\nB\nC\r\nD\r\nd');
    expect((await edit('a\r\nb\nc\r\nd\n', 'b', 'b\nx'))[1]).toBe('a\r\nb\nx\nc\r\nd\n');
  });
  it('混合行尾里只差行尾的两处算歧义,不猜', async () => {
    const f = 'a\r\nb\r\na\nb\n';
    const [r, after] = await edit(f, 'a\nb', 'X');
    expect(r).toMatch(/matches 2 places/);
    expect(after).toBe(f);
  });
  it('显式写了 \\r 的参数、以及纯 LF 文件:逐字照写', async () => {
    expect((await edit('a\r\nb\r\n', 'a\r\nb', 'a\nb'))[1]).toBe('a\nb\r\n');
    expect((await edit('a\nb\n', 'a\nb', 'a\r\nb'))[1]).toBe('a\r\nb\n');
    expect((await edit('a\nb\n', 'b', 'b\nc'))[1]).toBe('a\nb\nc\n');
  });
  it('BOM 保留', async () => {
    expect((await edit('\uFEFFa\r\nb\r\n', 'a\nb', 'A\nb'))[1]).toBe('\uFEFFA\r\nb\r\n');
  });
});
