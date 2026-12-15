import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureHumanFolder, isUserMdTemplate, USER_MD_TEMPLATE } from '../core/tanguHome.js';
import type { AgentFileContent, AgentFilesBrain } from '../seams/cloudBrain.js';
import { agentSyncScope, setContentSyncOwnership } from './cloudSyncAccount.js';
import { runAgentFilesSync, setPhoneHumanSync, syncPhoneHumanWithinBudget } from './agentFileSync.js';
import { expirePhoneHumanOriginals } from './phoneHumanRecovery.js';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';

const uid = 'phone-fixture';
let home: string;

function fixture() {
  const files = new Map<string, AgentFileContent>();
  const legacy = new Map<string, AgentFileContent>();
  let seq = 0;
  const putIn = (target: Map<string, AgentFileContent>, name: string, content: string, deleted = false): void => {
    target.set(name, { content, seq: ++seq, mtimeMs: seq, deleted, isBinary: false, hash: createHash('sha256').update(content).digest('hex') });
  };
  const put = (name: string, content: string, deleted = false) => putIn(files, name, content, deleted);
  const putLegacy = (content: string) => putIn(legacy, 'USER.md', content);
  const manifestOf = (entries: Map<string, AgentFileContent>) => [...entries].map(([relPath, file]) =>
    ({ ...file, relPath, size: Buffer.byteLength(file.content ?? '') }));
  const cloud: AgentFilesBrain = {
    getManifest: vi.fn(async () => Object.assign([
      { slug: '__human__', files: manifestOf(files) },
      { slug: '__user__', files: manifestOf(legacy) },
    ], { paths: ['human-folder', 'widget-data'], legacy: ['user-md'] })),
    getFile: vi.fn(async (_user, slot, name) => (slot === '__user__' ? legacy : files).get(name) ?? null),
    putFile: vi.fn(async (_user, slot, name, body) => {
      putIn(slot === '__user__' ? legacy : files, name, body.content ?? '');
      return { seq, mtimeMs: seq };
    }),
    deleteFile: vi.fn(async () => {}),
  };
  return { cloud, files, put, putLegacy, run: () => runAgentFilesSync(cloud, uid, { onlySlug: 'local-agent' }) };
}

describe('phone human sync', () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'tangu-phone-human-'));
    mkdirSync(join(home, 'human'));
    mkdirSync(join(home, 'agents', 'local-agent'), { recursive: true });
    vi.stubEnv('TANGU_HOME', home);
    vi.stubEnv('TANGU_PHONE', '1');
    vi.stubEnv('TANGU_PHONE_HUMAN_SYNC', undefined);
  });

  afterEach(() => {
    // Restore the live switch before removing the phone mode environment.
    setPhoneHumanSync(true);
    vi.unstubAllEnvs();
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  });

  it('pulls before consent and skips the local agent even with onlySlug', async () => {
    const f = fixture();
    f.put('AGENT.md', 'Cloud requirements');
    expect((await f.run()).ok).toBe(true);
    expect(readFileSync(join(home, 'human', 'AGENT.md'), 'utf8')).toBe('Cloud requirements');
    expect(existsSync(join(home, 'agents', '.cloudsync-default.json'))).toBe(false);
    expect(f.cloud.getFile).not.toHaveBeenCalledWith(uid, 'local-agent', expect.anything(), expect.anything());
  });

  it('leaves the human manifest alone when another channel owns it', async () => {
    const f = fixture();
    setContentSyncOwnership(agentSyncScope(f.cloud, uid)!, { human: true });
    expect((await f.run()).ok).toBe(true);
    expect(f.cloud.getManifest).not.toHaveBeenCalled();
  });

  it('cancels an in-flight pull when disabled and picks up cloud changes after it is enabled', async () => {
    const f = fixture();
    f.put('AGENT.md', 'Cloud requirements');
    const getFile = f.cloud.getFile;
    let release!: () => void;
    let started!: () => void;
    const reading = new Promise<void>((resolve) => { started = resolve; });
    const block = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(getFile).mockImplementationOnce(async () => { started(); await block; return f.files.get('AGENT.md')!; });
    const pending = f.run();
    await reading;
    setPhoneHumanSync(false);
    release();
    expect((await pending).ok).toBe(false);
    const count = vi.mocked(f.cloud.getManifest).mock.calls.length;
    await f.run();
    expect(f.cloud.getManifest).toHaveBeenCalledTimes(count);
    expect(existsSync(join(home, 'human', 'AGENT.md'))).toBe(false);
    setPhoneHumanSync(true);
    expect((await f.run()).ok).toBe(true);
    expect(readFileSync(join(home, 'human', 'AGENT.md'), 'utf8')).toBe('Cloud requirements');
  });

  it('repairs local deletion, ignores cloud deletion, and never uploads blank templates', async () => {
    const f = fixture();
    const doc = join(home, 'human', 'AGENT.md');
    f.put('AGENT.md', 'Cloud requirements');
    writeFileSync(join(home, 'human', 'HUMAN.md'), USER_MD_TEMPLATE);
    expect(isUserMdTemplate(USER_MD_TEMPLATE)).toBe(true);
    expect((await f.run()).ok).toBe(true);
    expect(f.files.has('HUMAN.md')).toBe(false);
    rmSync(doc);
    expect((await f.run()).ok).toBe(true);
    expect(readFileSync(doc, 'utf8')).toBe('Cloud requirements');
    expect(f.cloud.deleteFile).not.toHaveBeenCalled();
    f.put('AGENT.md', '', true);
    expect((await f.run()).ok).toBe(true);
    expect(f.files.get('AGENT.md')?.content).toBe('Cloud requirements');
    const recovery = join(home, 'sync-recovery', 'human');
    const folders = readdirSync(recovery);
    expect(folders).toHaveLength(1);
    const meta = JSON.parse(readFileSync(join(recovery, folders[0], 'meta.json'), 'utf8'));
    expect(meta).toMatchObject({ version: 1, reason: 'remote-tombstone', items: [{ path: 'AGENT.md', side: 'local' }] });
    expect(readFileSync(join(recovery, folders[0], meta.items[0].stored), 'utf8')).toBe('Cloud requirements');
    expirePhoneHumanOriginals(home, () => {}, Date.now() + 31 * 86_400_000);
    expect(readdirSync(recovery)).toEqual([]);
  });

  it('keeps both originals during first contact; refuses to merge when recovery cannot be written', async () => {
    const f = fixture();
    const doc = join(home, 'human', 'AGENT.md');
    const localLegacy = join(home, 'USER.md');
    writeFileSync(localLegacy, '# Local legacy\n');
    f.putLegacy('# Cloud legacy\n');
    writeFileSync(doc, '# Local requirements\n\nUse metric units.\n');
    f.put('AGENT.md', '# Cloud requirements\n\nConfirm every deletion.\n');
    writeFileSync(join(home, 'sync-recovery'), 'blocks archive directory');
    expect((await f.run()).ok).toBe(false);
    expect(readFileSync(doc, 'utf8')).toContain('Use metric units');
    expect(readFileSync(localLegacy, 'utf8')).toBe('# Local legacy\n');
    expect(f.files.get('AGENT.md')?.content).not.toContain('metric');
    rmSync(join(home, 'sync-recovery'));
    expect((await f.run()).ok).toBe(true);
    const rescue = join(home, 'sync-recovery', 'human');
    const entry = join(rescue, readdirSync(rescue)[0]);
    const meta = JSON.parse(readFileSync(join(entry, 'meta.json'), 'utf8'));
    expect(meta.reason).toBe('first-contact');
    expect(meta.items.map((item: { side: string }) => item.side)).toEqual(['local', 'cloud']);
    expect(readFileSync(doc, 'utf8')).toContain('Use metric units');
    expect(readFileSync(doc, 'utf8')).toContain('Confirm every deletion');
  });

  it('does not restore deleted rows when the established cloud calendar now has no events', async () => {
    const f = fixture();
    const empty = {
      name: 'Calendar', version: 2,
      columns: [
        { id: 'name', type: 'text', name: 'Name' },
        { id: 'date', type: 'calendarDate', name: 'Date' },
        { id: 'done', type: 'checkbox', name: 'Done' },
      ], rows: [],
    };
    f.put('CALENDAR.db', JSON.stringify({ ...empty, rows: [{ id: 'event', cells: { name: 'Old event', date: '2099-01-01' } }] }));
    expect((await f.run()).ok).toBe(true);
    f.put('CALENDAR.db', JSON.stringify(empty));
    expect((await f.run()).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(home, 'human', 'CALENDAR.db'), 'utf8')).rows).toEqual([]);
    expect(JSON.parse(f.files.get('CALENDAR.db')!.content!).rows).toEqual([]);
  });

  it('unblocks the phone when a cloud request exceeds the three-second budget', async () => {
    vi.useFakeTimers();
    const f = fixture();
    configureTangu({
      brain: { agentFiles: f.cloud } as Parameters<typeof configureTangu>[0]['brain'],
      host: {} as Parameters<typeof configureTangu>[0]['host'],
      billing: {} as Parameters<typeof configureTangu>[0]['billing'],
      profile: createTanguProfile({ sandboxMode: 'none' }),
    });
    let requestSignal: AbortSignal | undefined;
    vi.mocked(f.cloud.getManifest).mockImplementationOnce(async (_user, opts) => {
      requestSignal = opts?.signal;
      await new Promise<void>((resolve) => requestSignal?.addEventListener('abort', () => resolve(), { once: true }));
      return [];
    });
    const syncing = syncPhoneHumanWithinBudget(uid);
    await vi.advanceTimersByTimeAsync(2999);
    expect(requestSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await syncing;
    expect(requestSignal?.aborted).toBe(true);
  });

  it('does not initialize a missing synced note from a stale USER.md mirror', async () => {
    const f = fixture();
    const note = join(home, 'human', 'MEMORY.md');
    f.put('MEMORY.md', '# Cloud notes\n\nLatest note.\n');
    expect((await f.run()).ok).toBe(true);
    writeFileSync(join(home, 'USER.md'), '# Legacy notes\n\nOlder copy.\n');
    rmSync(note);
    ensureHumanFolder();
    expect(existsSync(note)).toBe(false);
    expect((await f.run()).ok).toBe(true);
    expect(readFileSync(note, 'utf8')).toContain('Latest note.');
    expect(f.files.get('MEMORY.md')?.content).toContain('Latest note.');
  });

  it('does not reapply a stale legacy pull over a blank note repaired in the same round', async () => {
    const f = fixture();
    const note = join(home, 'human', 'MEMORY.md');
    const latest = '# Cloud notes\n\nLatest note.\n';
    f.put('MEMORY.md', latest);
    expect((await f.run()).ok).toBe(true);
    f.putLegacy('# Old mirror\n\nOlder copy.\n');
    writeFileSync(note, '\n');
    expect((await f.run()).ok).toBe(true);
    expect(readFileSync(note, 'utf8')).toBe(latest);
    expect(readFileSync(join(home, 'USER.md'), 'utf8')).toBe(latest);
  });

  it('merges independent updates from an intact primary note and an older client', async () => {
    const f = fixture();
    const initial = '# Notes\n\nPreference A.\n\nPreference B.\n';
    f.put('MEMORY.md', initial);
    f.putLegacy(initial);
    expect((await f.run()).ok).toBe(true);
    f.put('MEMORY.md', initial.replace('Preference A.', 'Edit from the newer client.'));
    f.putLegacy(initial.replace('Preference B.', 'Edit from the older client.'));
    expect((await f.run()).ok).toBe(true);
    const note = readFileSync(join(home, 'human', 'MEMORY.md'), 'utf8');
    expect(note).toContain('Edit from the newer client.');
    expect(note).toContain('Edit from the older client.');
    expect(readFileSync(join(home, 'USER.md'), 'utf8')).toBe(note);
  });

  it('refuses a cloud file response that has lost the manifest CAS version', async () => {
    const f = fixture();
    f.put('AGENT.md', '# Cloud content\n');
    const doc = join(home, 'human', 'AGENT.md');
    writeFileSync(doc, '# Local content\n');
    vi.mocked(f.cloud.getFile).mockImplementationOnce(async () => ({ ...f.files.get('AGENT.md')!, seq: undefined }));
    expect((await f.run()).error).toContain('cloud file revision changed');
    expect(readFileSync(doc, 'utf8')).toBe('# Local content\n');
    expect(f.files.get('AGENT.md')?.content).toBe('# Cloud content\n');
  });
});
