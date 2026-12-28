/**
 * The file panel of an account whose files are in its sandbox: the whole work folder. While the sandbox runs it is asked,
 * and looking does not keep it running; while it is closed, the last saved revision is shown. Changing something opens it.
 */
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { currentAccountId } from '../core/accountScope.js';
import type { SandboxAccess } from './access.js';
import { BoxRefusal, WORK_DIR, type AccountBox } from './box.js';
import { enterAccountSandbox, sandboxWhere } from './gate.js';
import { contentKey, type Manifest } from './manifest.js';
import { AccountSandboxError } from './machine.js';

export interface PanelFile { path: string; size: number; updatedAt: number | null }
export class PanelError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
const MAX_LISTED = 5000;
/** Files that were just attached to a conversation, by the name the page gave them. */
const uploadDir = (session: string): string => `${WORK_DIR}/uploads/${session.toLowerCase()}`;

function inside(root: string, raw: string): string {
  const rel = raw.replace(/\\/g, '/').replace(/^\/+/, ''), full = posix.normalize(`${root}/${rel}`);
  if (!rel || /[\0]/.test(rel) || rel.split('/').includes('..') || !full.startsWith(`${root}/`)) throw new PanelError(400, 'INVALID_PATH', 'invalid path');
  return full.replace(/\/+$/, '');
}
const file = (m: Manifest, path: string) => m.entries.find((e) => e.kind === 'f' && `${WORK_DIR}/${e.path}` === path);

export class SandboxPanel {
  constructor(private readonly access: SandboxAccess, private readonly session: string) {}

  /** null = ask the sandbox: nothing was ever saved and the files still have to be brought in, or one is running that this engine does not hold yet, and it may have newer files. */
  private async saved(): Promise<Manifest | null> { return this.access.machine.savedFiles(); }

  async list(): Promise<PanelFile[]> {
    const ask = async (box: AccountBox): Promise<PanelFile[]> => (await box.tool<{ files: Array<[string, number, number]> }>('tree', { path: WORK_DIR, max: MAX_LISTED }, { maxBytes: 8_000_000 })).files.map(([path, size, at]) => ({ path: `/${path}`, size, updatedAt: at }));
    const now = await this.access.machine.look(ask);
    if (now) return now.value;
    const m = await this.saved();
    if (!m) return this.access.use(ask, { changes: false });
    return m.entries.flatMap((e) => (e.kind === 'f' ? [{ path: `/${e.path}`, size: e.size, updatedAt: null }] : [])).slice(0, MAX_LISTED);
  }

  /** null = no such file. `recent` = attached in this conversation and not sent yet: its name is meant below the attachments. */
  async read(raw: string, max: number, recent: boolean): Promise<Buffer | null> {
    const paths = recent ? [inside(uploadDir(this.session), raw), inside(WORK_DIR, raw)] : [inside(WORK_DIR, raw), inside(uploadDir(this.session), raw)];
    const ask = async (box: AccountBox): Promise<Buffer | null> => {
      for (const path of paths) {
        try {
          const st = await box.tool<{ kind: string; size: number }>('stat', { path });
          if (st.kind !== 'file') continue;
          if (st.size > max) throw new PanelError(413, 'TOO_LARGE', 'The file is too large for this');
          return await box.sandbox.read(path, { maxBytes: max, timeoutMs: 120_000 });
        } catch (e) { if (!(e instanceof BoxRefusal && (e.code === 'ENOENT' || e.code === 'ENOTDIR'))) throw e; }
      }
      return null;
    };
    const now = await this.access.machine.look(ask);
    if (now) return now.value;
    const m = await this.saved();
    if (!m) return this.access.use(ask, { changes: false });
    const e = paths.map((p) => file(m, p)).find(Boolean);
    if (!e || e.kind !== 'f') return null;
    if (e.size > max) throw new PanelError(413, 'TOO_LARGE', 'The file is too large for this');
    const res = await fetch(await this.access.machine.savedFileUrl(contentKey(e)), { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    const data = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    if (!data || data.length !== e.size || createHash('sha256').update(data).digest('hex') !== e.sha256) throw new PanelError(503, 'SANDBOX_UNKNOWN', 'The saved file could not be read');
    return data;
  }

  /** The path that was removed, or null when there is no such file. */
  async remove(raw: string, recent: boolean): Promise<string | null> {
    const path = recent ? inside(uploadDir(this.session), raw) : inside(WORK_DIR, raw);
    return this.access.use(async (box) => {
      try {
        if ((await box.tool<{ kind: string }>('stat', { path, follow: false })).kind === 'dir') return null;
        await box.tool('delete', { path, work: WORK_DIR, fileOnly: true });
        return path;
      } catch (e) { if (e instanceof BoxRefusal && ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(e.code)) return null; throw e; }
    }, { changes: true });
  }

  async save(raw: string, data: Buffer): Promise<string> {
    const path = inside(uploadDir(this.session), raw);
    await this.access.use((box) => box.tool('write', { path, data: data.toString('base64'), sha256: createHash('sha256').update(data).digest('hex'), parents: true }, { answerMs: 120_000 }), { changes: true });
    return path;
  }
}

/**
 * panel null = the files of this account are on this machine, and stay there until `leave` is called: a sandbox filled
 * meanwhile would miss what is being written. Throws when that cannot be told.
 */
export async function sandboxPanel(session: string): Promise<{ panel: SandboxPanel | null; leave: () => void }> {
  if (!currentAccountId()) return { panel: null, leave: () => {} };
  const leave = await enterAccountSandbox(), where = sandboxWhere();
  if (where.kind === 'sandbox') return { panel: new SandboxPanel(where.access, session), leave };
  if (where.kind === 'local') return { panel: null, leave };
  leave();
  throw new PanelError(503, 'SANDBOX_UNKNOWN', 'It cannot be checked right now where the files of this account are');
}
/** What the page gets to know about an error of the sandbox. */
export function panelError(e: unknown): PanelError {
  if (e instanceof PanelError) return e;
  if (e instanceof AccountSandboxError) return new PanelError(e.problem === 'limit' ? 429 : 503, e.problem === 'limit' ? 'SANDBOX_LIMIT' : 'SANDBOX_UNKNOWN', e.message);
  return new PanelError(503, 'SANDBOX_UNKNOWN', 'The cloud computer did not answer');
}
