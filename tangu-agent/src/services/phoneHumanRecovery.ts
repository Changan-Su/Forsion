import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assertSyncPath, atomicSyncWrite } from './agentSyncPaths.js';

export type RecoveryReason = 'first-contact' | 'conflict' | 'remote-tombstone';
export interface Original { side: 'local' | 'cloud'; bytes: Buffer }
const RECOVERY_DAYS_MS = 30 * 86_400_000;
const recoveryRoot = (home: string) => join(home, 'sync-recovery', 'human');

export function savePhoneHumanOriginals(home: string, path: string, reason: RecoveryReason, entries: Original[],
  remote: { seq?: number; hash?: string | null } | undefined, guard: () => void): void {
  if (!entries.length) return;
  const createdAt = new Date().toISOString();
  const folder = join(recoveryRoot(home), `${createdAt.replace(/:/g, '-')}-${reason}-${randomUUID()}`);
  const items = entries.map(({ side, bytes }, index) => {
    const stored = `items/${index}`;
    atomicSyncWrite(home, join(folder, stored), bytes, guard);
    return { path, side, stored };
  });
  atomicSyncWrite(home, join(folder, 'meta.json'), JSON.stringify({
    version: 1, createdAt, reason, cloudSeq: remote?.seq ?? null, cloudHash: remote?.hash ?? null, items,
  }, null, 2), guard);
}

export function expirePhoneHumanOriginals(home: string, guard: () => void, now = Date.now()): void {
  const root = assertSyncPath(home, recoveryRoot(home));
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d\.\d{3}Z)-(?:first-contact|conflict|remote-tombstone)-[0-9a-f-]{36}$/.exec(entry.name);
    if (!match || !(Date.parse(`${match[1]}:${match[2]}:${match[3]}`) <= now - RECOVERY_DAYS_MS)) continue;
    guard();
    rmSync(assertSyncPath(home, join(root, entry.name)), { recursive: true, force: true });
  }
}
