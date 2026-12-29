/**
 * What has to be known after the engine restarts: whether there was unsaved work, and which files of this machine were
 * already copied in. One small file in the account's folder, replaced as a whole.
 *
 * Missing = nothing happened yet. Unreadable = unknown: then unsaved work is assumed, and every local file counts as
 * changed (they are copied into a folder of their own, nothing is overwritten).
 */
import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface SandboxMemory {
  /** The first change since the last save. */
  changedAt: number | null;
  /** The first use since the last complete save. Null while `changedAt` is set = the engine was only unsure. */
  usedAt: number | null;
  /** The number of the opening that wrote this. A lower one never replaces a higher one. */
  seq: number | null;
  savedAt: number | null;
  lost: { since: number; savedAt: number | null } | null;
  /** The enrollment whose files were copied in, and each file's size and time then. null = none, or not known. */
  enrollment: number | null;
  imported: Record<string, string> | null;
}
export interface StateStore { load(): SandboxMemory; save(m: SandboxMemory): void }

const NOTHING: SandboxMemory = { changedAt: null, usedAt: null, seq: null, savedAt: null, lost: null, enrollment: null, imported: null };
const unknown = (): SandboxMemory => ({ ...NOTHING, changedAt: Date.now(), usedAt: Date.now() });
const time = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Math.abs(v) <= 8.64e15);

export function fileStateStore(file: string, log: (m: string) => void = () => {}): StateStore {
  return {
    load() {
      let text: string;
      try { text = readFileSync(file, 'utf8'); }
      catch (e: any) { if (e?.code === 'ENOENT') return { ...NOTHING }; log(`the sandbox record cannot be read (${e?.code})`); return unknown(); }
      try {
        const m = { usedAt: undefined, seq: null, ...JSON.parse(text) };
        if (m.usedAt === undefined) m.usedAt = m.changedAt; // written before the two were told apart
        if (m?.version !== 1 || !time(m.changedAt) || !time(m.usedAt) || !time(m.seq) || !time(m.savedAt) || !time(m.enrollment) || (m.lost !== null && (!m.lost || m.lost.since === null || !time(m.lost.since) || !time(m.lost.savedAt)))
          || (m.imported !== null && (typeof m.imported !== 'object' || Array.isArray(m.imported)))) throw new Error('shape');
        const { version: _v, ...memory } = m;
        return memory;
      } catch {
        log('the sandbox record is damaged, a copy is kept');
        try { copyFileSync(file, `${file}.damaged`); } catch { /* the log line has to do */ }
        return unknown();
      }
    },
    save(m) {
      mkdirSync(dirname(file), { recursive: true });
      let there: unknown = null;
      try { there = JSON.parse(readFileSync(file, 'utf8'))?.seq; } catch { /* missing, or damaged: load() kept a copy */ }
      if (typeof there === 'number' && there > (m.seq ?? -1)) throw new Error('a newer engine has written it');
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, ...m }), { mode: 0o600, flush: true });
      renameSync(tmp, file);
    },
  };
}
