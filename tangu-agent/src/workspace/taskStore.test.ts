/** What reaches the disk, and in which order: a task that was reported must still be there after a power cut. */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';

const log = vi.hoisted(() => ({ lines: [] as string[], open: new Map<number, string>() }));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    openSync: (file: string, ...rest: any[]) => { const fd = (real.openSync as any)(file, ...rest); log.open.set(fd, String(file)); return fd; },
    fsyncSync: (fd: number) => { log.lines.push(`sync ${log.open.get(fd)}`); real.fsyncSync(fd); },
    renameSync: (from: string, to: string) => { log.lines.push(`rename ${to}`); real.renameSync(from, to); },
  };
});
const { mkdtempSync, rmSync } = await import('node:fs');
const home = mkdtempSync(path.join(os.tmpdir(), 'tangu-tstore-'));
vi.stubEnv('TANGU_HOME', home);
const { createTask, readTask, saveTask, taskDir, taskId } = await import('./taskStore.js');
beforeEach(() => { log.lines = []; });
afterAll(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

it.skipIf(process.platform === 'win32')('a saved record is on disk with its name: the file first, then the folder it was renamed in', () => {
  const id = taskId('org', 'a'); const dir = taskDir(id);
  expect(createTask({ id, kind: 'org', state: 'offered', unsent: [], sandboxes: [] } as any)).toBe(true);
  const saved = [`sync ${dir}/task.json.tmp`, `rename ${dir}/task.json`, `sync ${dir}`];
  expect(log.lines).toEqual([`sync ${path.dirname(dir)}`, ...saved]);
  log.lines = [];
  saveTask(readTask(id)!);
  expect(log.lines).toEqual(saved);
});
