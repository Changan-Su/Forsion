// Test-only experiment. Never open a user database or run a repair.
import { it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function inspectCopy(path: string, deadline: number, busyMs = 10): string {
  const check = spawnSync(process.execPath, ['-e', `
    const Database = require('better-sqlite3')
    try {
      const db = new Database(process.argv[1], { readonly: true, fileMustExist: true, timeout: Number(process.argv[2]) })
      const result = db.pragma('quick_check(1)', { simple: true })
      db.close()
      process.stdout.write(result === 'ok' ? 'ok' : 'corrupt')
    } catch (error) {
      process.stdout.write(error.code === 'SQLITE_BUSY' ? 'busy'
        : ['SQLITE_CORRUPT', 'SQLITE_NOTADB'].includes(error.code) ? 'corrupt' : 'unknown')
    }
  `, path, String(busyMs)], { timeout: deadline, encoding: 'utf8' });
  if ((check.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') return 'timeout';
  return check.status === 0 ? check.stdout : 'unknown';
}

it('distinguishes busy, timeout, damage and missing files on synthetic copies without modifying them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-copy-'));
  const fixture = join(dir, 'seed.db'), copy = join(dir, 'copy.db');
  try {
    const seed = new Database(fixture);
    seed.exec("CREATE TABLE messages(body TEXT); INSERT INTO messages VALUES ('hello')");
    seed.close();
    const before = readFileSync(fixture);
    expect(inspectCopy(copy, 3000)).toBe('unknown');
    copyFileSync(fixture, copy);
    expect(inspectCopy(copy, 3000)).toBe('ok');
    const locker = new Database(copy);
    try {
      locker.exec('BEGIN EXCLUSIVE');
      expect(inspectCopy(copy, 3000)).toBe('busy');
      expect(inspectCopy(copy, 300, 5000)).toBe('timeout');
    } finally { locker.close(); }
    expect(readFileSync(copy)).toEqual(before);
    const broken = Buffer.from(before);
    broken.fill(0xff, 0, 16);
    writeFileSync(copy, broken);
    expect(inspectCopy(copy, 3000)).toBe('corrupt');
    expect(readFileSync(copy)).toEqual(broken);
    expect(readFileSync(fixture)).toEqual(before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 15000);
