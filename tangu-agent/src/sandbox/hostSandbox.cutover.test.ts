import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { hostSandboxBackend, prepareHostCommand, spawnHostShell } from './hostSandbox.js';

const state = vi.hoisted(() => ({ roots: [] as string[], track: vi.fn(() => vi.fn()) }));
vi.mock('../services/amadeusWorkLifecycle.js', () => ({
  amadeusWorkLifecycle: () => ({ commandRoots: () => state.roots, trackCommand: state.track }),
}));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
  state.roots = [];
  state.track.mockClear();
  vi.mocked(spawn).mockReset();
});

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tangu-cutover-shell-'));
  dirs.push(dir);
  const protectedRoot = path.join(dir, 'Work');
  const project = path.join(dir, 'Project');
  for (const p of [protectedRoot, project]) mkdirSync(p);
  const file = path.join(protectedRoot, 'Meeting Notes.md');
  writeFileSync(file, 'original');
  return { dir, protectedRoot, project, file };
}

it.skipIf(process.platform !== 'darwin')('G4c review 8 prepares a write-only denial for quoted reads and relative writes from another cwd', () => {
  const { protectedRoot, dir } = fixture();
  state.roots = [protectedRoot];
  vi.mocked(spawn).mockImplementation(() => new EventEmitter() as never);
  const physical = realpathSync(protectedRoot);
  const reads = 'cat "Meeting Notes.md"';
  const writes = 'printf "changed" > "Work/Meeting Notes.md"';
  spawnHostShell({ cwd: protectedRoot, runId: 'online-run' }, reads);
  spawnHostShell({ cwd: dir, runId: 'other-run' }, writes);
  for (const [index, source] of [reads, writes].entries()) {
    const [file, args] = vi.mocked(spawn).mock.calls[index] as unknown as [string, string[]];
    expect(file).toBe('/usr/bin/sandbox-exec');
    expect(args.slice(-4)).toEqual(['--', '/bin/sh', '-c', source]);
    expect(args[1]).toContain(`(deny file-write* (subpath ${JSON.stringify(physical)}))`);
    expect(args[1]).toContain(`(deny file-write-unlink (literal ${JSON.stringify(path.dirname(physical))}))`);
    expect(args[1]).not.toContain('deny file-read');
  }
  expect(state.track).toHaveBeenCalledTimes(2);
});

const backend = hostSandboxBackend();
let native = false;
if (process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
  try {
    execFileSync('/usr/bin/sandbox-exec', ['-p', '(version 1) (allow default)', '--', '/usr/bin/true'], { stdio: 'ignore' });
    native = true;
  } catch { /* The surrounding sandbox may disallow sandbox_apply. */ }
} else if (process.platform === 'linux' && backend.executable) {
  native = spawnSync(backend.executable, ['--unshare-all', '--share-net', '--ro-bind', '/', '/', '--', '/usr/bin/true']).status === 0;
}

it.skipIf(!native)('G4c review 8 native sandbox allows a quoted read and denies parent-relative mutation', () => {
  const { dir, protectedRoot, project, file } = fixture();
  const run = (cwd: string, shell: string) => {
    const cmd = prepareHostCommand({ cwd }, ['/bin/sh', '-c', shell], [protectedRoot]);
    try { return spawnSync(cmd.file, cmd.args, { ...cmd.options, encoding: 'utf8' } as any); }
    finally { cmd.cleanup(); }
  };
  expect(run(protectedRoot, 'cat "Meeting Notes.md"').stdout).toBe('original');
  expect(run(dir, 'echo changed > "Work/Meeting Notes.md"').status).not.toBe(0);
  expect(readFileSync(file, 'utf8')).toBe('original');
  expect(run(project, 'echo saved > output.txt').status).toBe(0);
});

it.skipIf(process.platform !== 'linux' || !native)('an overlapping workspace stays read-only during cutover while an independent grant stays writable', () => {
  const { dir, protectedRoot, project } = fixture();
  const run = (shell: string, roots: string[]) => {
    const cmd = prepareHostCommand({ cwd: dir, extraRoots: [project] }, ['/bin/sh', '-c', shell], roots);
    try { return spawnSync(cmd.file, cmd.args, { ...cmd.options, encoding: 'utf8' } as any); }
    finally { cmd.cleanup(); }
  };
  expect(run('echo blocked > workspace.txt', [protectedRoot]).status).not.toBe(0);
  expect(run('echo allowed > Project/output.txt', [protectedRoot]).status).toBe(0);
  expect(run('echo saved > workspace.txt', []).status).toBe(0);
  expect(readFileSync(path.join(dir, 'workspace.txt'), 'utf8').trim()).toBe('saved');
});
