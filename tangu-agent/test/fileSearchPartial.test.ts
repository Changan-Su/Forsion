import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileSearchProvider, readRgDiagnostics } from '../src/tools/builtin/fileSearch.js';
import { runBoundedProcess } from '../src/utils/boundedProcess.js';
import type { ToolContext } from '../src/tools/toolTypes.js';

/** Windows has no chmod-style read denial, and root ignores mode bits: the real-permission cases cannot be set up there. */
const noModeBits = process.platform === 'win32' || process.getuid?.() === 0;
const hasRg = spawnSync('rg', ['--version']).status === 0;

let dir: string;
let work: string;
let locked: string[];
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tangu-search-partial-')));
  work = path.join(dir, 'work');
  locked = [];
  await mkdir(path.join(work, 'src'), { recursive: true });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const p of locked) await chmod(p, 0o755).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});
const lock = async (p: string, mode = 0o000) => { locked.push(p); await chmod(p, mode); };
const search = async (args: Record<string, unknown>) => {
  const tools = await fileSearchProvider.tools();
  return tools.find(tool => tool.name === 'search_files')!
    .execute(args, { cwd: work, execMode: 'host', userId: 'test', appId: 'test', sessionId: 'test' } as ToolContext);
};
const withoutRg = () => vi.stubEnv('PATH', path.join(dir, 'missing-bin'));
/** Stand-in for rg that replays recorded output, so the cases do not depend on the installed version. */
const fakeRg = async (stdout: string, stderr: string, code: number) => {
  const bin = path.join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'rg'), `#!${process.execPath}
process.stdout.write(${JSON.stringify(stdout)}, () => process.stderr.write(${JSON.stringify(stderr)}, () => process.exit(${code})));
`);
  await chmod(path.join(bin, 'rg'), 0o755);
  vi.stubEnv('PATH', bin);
};
const DENIED = 'Permission denied (os error 13)';

describe.skipIf(noModeBits)('unreadable paths on a real file system', () => {
  for (const engine of ['rg', 'node'] as const) {
    describe.skipIf(engine === 'rg' && !hasRg)(engine, () => {
      beforeEach(() => { if (engine === 'node') withoutRg(); });

      it('keeps the matches and says which paths are missing', async () => {
        await writeFile(path.join(work, 'src', 'a.txt'), 'needle\n');
        await writeFile(path.join(work, 'src', 'shut.txt'), 'needle\n');
        await mkdir(path.join(work, 'locked'));
        await lock(path.join(work, 'src', 'shut.txt'));
        await lock(path.join(work, 'locked'));
        const out = await search({ pattern: 'needle' });
        expect(out).toMatch(/src\/a\.txt/);
        const note = out.split('\n').at(-1)!;
        expect(note).toMatch(/^\[Incomplete: could not read /);
        expect(note).toContain('locked (permission denied)');
        expect(note).toContain('src/shut.txt (permission denied)');
        expect(out).not.toContain('regular expression');
      });

      it('does not report unread paths as "no matches"', async () => {
        await writeFile(path.join(work, 'src', 'a.txt'), 'other\n');
        await mkdir(path.join(work, 'locked'));
        await lock(path.join(work, 'locked'));
        const out = await search({ pattern: 'needle' });
        expect(out).toMatch(/^Search incomplete: /);
        expect(out).toContain('locked (permission denied)');
        expect(out).not.toContain('(no matches');
      });

      it('fails when the working directory itself cannot be listed', async () => {
        await writeFile(path.join(work, 'src', 'a.txt'), 'needle\n');
        await lock(work, 0o311);
        expect(await search({ pattern: 'needle' })).toBe('Error: the working directory could not be read (permission denied), so nothing was searched.');
      });

      it('leaves a complete search unchanged', async () => {
        await writeFile(path.join(work, 'src', 'a.txt'), 'other\n');
        expect(await search({ pattern: 'needle' })).toBe('(no matches)');
      });

      it('never names a credential path it could not read', async () => {
        const home = path.join(work, 'engine-home');
        await mkdir(home);
        await writeFile(path.join(home, 'provider-auth.json'), 'needle\n');
        await writeFile(path.join(work, 'src', 'a.txt'), 'needle\n');
        await mkdir(path.join(work, 'locked'));
        await lock(path.join(home, 'provider-auth.json'));
        await lock(path.join(work, 'locked'));
        vi.stubEnv('TANGU_HOME', home);
        const out = await search({ pattern: 'needle' });
        expect(out).toContain('src/a.txt');
        expect(out).toContain('locked (permission denied)');
        expect(out).not.toContain('provider-auth');
      });
    });
  }
});

describe.skipIf(process.platform === 'win32')('rg exit codes', () => {
  it('exit 2 with matches: the note is the last line, after the count', async () => {
    await fakeRg('./src/a.txt:1:needle\n', `rg: ./locked: ${DENIED}\n`, 2);
    expect(await search({ pattern: 'needle' })).toBe(
      './src/a.txt:1:needle\n1 matching line(s)\n[Incomplete: could not read locked (permission denied). Any matches there are missing from this result.]');
  });

  it('exit 2 with matches but no diagnostics still marks the result incomplete', async () => {
    await fakeRg('./src/a.txt:1:needle\n', '', 2);
    expect(await search({ pattern: 'needle' })).toMatch(/1 matching line\(s\)\n\[Incomplete: ripgrep failed partway \(exit code 2\)\./);
  });

  it('a pattern rejected by rg is reported with the reason', async () => {
    await fakeRg('', 'rg: regex parse error:\n    (?:(?<=a)b)\n       ^^^^\nerror: look-around, including look-ahead and look-behind, is not supported\n\nConsider enabling PCRE2 with the --pcre2 flag.\n', 2);
    const out = await search({ pattern: '(?<=a)b' });
    expect(out).toMatch(/^Error: ripgrep rejected the regular expression: look-around, including look-ahead and look-behind, is not supported/);
    expect(out).not.toContain('could not read');
  });

  it('a rejected include glob is not blamed on the pattern', async () => {
    await fakeRg('', "rg: error parsing glob '{a': unclosed alternate group; missing '}'\n", 2);
    const out = await search({ pattern: 'needle', include: '{a' });
    expect(out).toMatch(/^Error: ripgrep rejected the include glob/);
    expect(out).not.toContain('regular expression');
  });

  it('exit 2 with nothing recognizable is an error, not an empty result', async () => {
    await fakeRg('', 'rg: something new\n', 2);
    const out = await search({ pattern: 'needle' });
    expect(out).toMatch(/^Error: ripgrep failed \(exit code 2\)/);
    expect(out).not.toContain('something new');
  });

  it('other exit codes stay failures', async () => {
    await fakeRg('./src/a.txt:1:needle\n', '', 101);
    expect(await search({ pattern: 'needle' })).toMatch(/^Error: ripgrep failed \(exit code 101\)/);
  });

  it('credential paths are dropped from both the matches and the note', async () => {
    const home = path.join(work, 'engine-home');
    await mkdir(home);
    await writeFile(path.join(home, 'provider-auth.json'), 'needle\n');
    vi.stubEnv('TANGU_HOME', home);
    await fakeRg('./engine-home/provider-auth.json:1:needle\n', `rg: ./engine-home/provider-auth.json: ${DENIED}\n`, 2);
    const out = await search({ pattern: 'needle' });
    expect(out).toMatch(/^Search incomplete: /);
    expect(out).toContain('could not read some paths');
    expect(out).not.toContain('provider-auth');
    await fakeRg('./src/a.txt:1:needle\n', `rg: ./engine-home/provider-auth.json: ${DENIED}\nrg: ./locked: ${DENIED}\n`, 2);
    const partial = await search({ pattern: 'needle' });
    expect(partial).toContain('could not read locked (permission denied) and other paths.');
    expect(partial).not.toContain('provider-auth');
  });

  it('a flood of diagnostics neither eats the match budget nor grows the note', async () => {
    const matches = Array.from({ length: 20 }, (_, i) => `./src/a.txt:${i + 1}:needle\n`).join('');
    const noise = Array.from({ length: 600 }, (_, i) => `rg: ./locked-${i}/${'d'.repeat(300)}: ${DENIED}\n`).join('');
    await fakeRg(matches, noise, 2); // noise alone is over twice the 80 KB cap on matches
    const out = await search({ pattern: 'needle' });
    expect(out).toContain('20 matching line(s)');
    const note = out.split('\n').at(-1)!;
    expect(note).toMatch(/^\[Incomplete: could not read locked-0\/.* and other paths\./);
    expect(note.length).toBeLessThan(1500);
  });
});

describe('readRgDiagnostics', () => {
  const paths = (stderr: string) => readRgDiagnostics(stderr).unreadable;
  it('reads the path and reason from every known line shape', () => {
    expect(paths(`rg: ./locked: ${DENIED}\n`)).toEqual([{ path: 'locked', reason: 'permission denied' }]);
    expect(paths(`./locked: ${DENIED}\n`)).toEqual([{ path: 'locked', reason: 'permission denied' }]); // rg 13 and older: no prefix
    expect(paths(`rg: ./locked: IO error for operation on ./locked: ${DENIED}\n`)).toEqual([{ path: 'locked', reason: 'permission denied' }]); // single-threaded walk
    expect(paths('rg: .\\src\\shut: Access is denied. (os error 5)\r\n')).toEqual([{ path: 'src/shut', reason: 'access is denied' }]);
    expect(paths(`rg: .: ${DENIED}\n`)).toEqual([{ path: '.', reason: 'permission denied' }]);
  });
  it('keeps a path that contains the separator whole', () => {
    expect(paths(`rg: ./a: b/lock: x: ${DENIED}\n`)).toEqual([{ path: 'a: b/lock: x', reason: 'permission denied' }]);
    expect(paths(`rg: ./a: IO error for operation on ./x: ${DENIED}\n`)).toEqual([{ path: 'a: IO error for operation on ./x', reason: 'permission denied' }]);
  });
  it('keeps the reason short and free of paths', () => {
    expect(paths('rg: ./notes: denied for /home/me/.forsion/auth.json (os error 13)\n')).toEqual([{ path: 'notes', reason: 'read error' }]);
    expect(paths(`rg: ./notes: ${'x'.repeat(5000)} (os error 13)\n`)).toEqual([{ path: 'notes', reason: 'read error' }]);
    expect(paths('rg: .\\notes: 拒绝访问。 (os error 5)\r\n')).toEqual([{ path: 'notes', reason: '拒绝访问' }]);
  });
  it('counts a failure it cannot attribute to a path without quoting it', () => {
    expect(paths(`rg: /elsewhere/secret: ${DENIED}\n`)).toEqual([{ reason: 'permission denied' }]);
  });
  it('separates pattern, glob and unknown failures', () => {
    expect(readRgDiagnostics('rg: compiled regex exceeds size limit of 104857600\n')).toEqual({ unreadable: [], patternError: 'compiled regex exceeds size limit of 104857600' });
    expect(readRgDiagnostics('rg: the literal "\\n" is not allowed in a regex\n\nConsider enabling multiline mode\n').patternError).toBe('the literal "\\n" is not allowed in a regex');
    expect(readRgDiagnostics("rg: error parsing glob '{a': unclosed\n")).toEqual({ unreadable: [], globError: true });
    expect(readRgDiagnostics('')).toEqual({ unreadable: [] });
  });
});

describe('runBoundedProcess stderr budget', () => {
  it('drops stderr past its own cap without stopping the process or using the stdout cap', async () => {
    const script = "process.stderr.write('e'.repeat(50000), () => process.stdout.write('o'.repeat(900)))";
    const base = { timeoutMs: 20_000, maxOutputBytes: 1000 };
    const own = await runBoundedProcess(process.execPath, ['-e', script], { ...base, maxStderrBytes: 100 });
    expect(own).toMatchObject({ code: 0, stdout: 'o'.repeat(900), stderr: 'e'.repeat(100) });
    expect(own.reason).toBeUndefined();
    const shared = await runBoundedProcess(process.execPath, ['-e', script], base);
    expect(shared.reason).toBe('output-limit');
  });
});
