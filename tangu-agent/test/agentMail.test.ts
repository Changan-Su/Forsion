import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { localMail } from '../src/services/agentMailbox.js';
import { agentMailProvider } from '../src/tools/builtin/agentMail.js';

let home: string;
let owner = 'one';
const execute = agentMailProvider.tools()[0].execute;
vi.mock('../src/agents/agentRegistry.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/agents/agentRegistry.js')>(),
  listAgents: async () => [{ slug:'xyra' }, { slug:'aria' }],
}));
beforeEach(async () => {
  owner = 'one';
  home = await mkdtemp(join(tmpdir(), 'mail-'));
  vi.stubEnv('TANGU_HOME', home);
  for (const slug of ['xyra','aria']) await mkdir(join(home,'agents',slug), { recursive:true });
  const { host, db } = createSqliteHost({ dataDir:'memory', localToken:'x', userId:'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain:{ amadeus:{ accountNamespace: () => owner } } as any,
    billing:{} as any, profile:createTanguProfile({ sandboxMode:'none' }) });
  await runMigration();
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(home,{ recursive:true, force:true }); });

describe('agent mail', () => {
  it('keeps agent receipts separate, non-forwarding and idempotent even after archive', async () => {
    const mail = await localMail('u1');
    const [x,a] = mail.boxes;
    const ctx:any = { userId:'u1', agentSlug:x.slug, agentMailboxKey:x.key, runOrigin:'local', toolCallId:'1' };
    const send = () => mail.send(x.key, 'human','Test','Hello','retry');
    const { id } = await send();
    expect((await send()).id).toBe(id);
    await expect(mail.send(x.key, 'human','Different','Hello','retry')).rejects.toThrow();
    expect((await mail.read(x.key,id)).read_at).toBeNull();
    await expect(mail.read(a.key,id)).rejects.toThrow();
    expect(await execute({action:'ack',id},{ ...ctx,agentSlug:a.slug,agentMailboxKey:a.key })).toMatch(/^Error/);
    expect(await execute({action:'read',id},{ ...ctx,runOrigin:'remote' })).toMatch(/^Error/);
    expect((await mail.directory())[0].unread).toBe(1);
    expect(await execute({action:'ack',id},ctx)).toBe('OK');
    expect((await mail.directory())[0].unread).toBe(0);
    expect(await execute({action:'archive',id},ctx)).toBe('OK');
    expect(await mail.list(x.key,false)).toHaveLength(0);
    expect((await send()).id).toBe(id);
    expect(await mail.list(x.key,true)).toHaveLength(1);
    expect(await execute({action:'restore',id},ctx)).toBe('OK');
    await execute({ action:'send',recipient:a.key.slice(0,12),title:'Forward',body:'Note' },ctx);
    expect(await mail.list(a.key,false)).toMatchObject([{ sender:'agent:xyra:' + x.key, read_at:null }]);
    expect(await query('SELECT * FROM inbox_messages')).toEqual([]);
  });
  it('denies stale account, foreign user, and reused slug', async () => {
    const mail = await localMail('u1');
    const key = mail.boxes[0].key;
    const { id } = await mail.send(key,'plugin:calendar','Due','Note','retry');
    await expect((await localMail('other')).read(key,id)).rejects.toThrow();
    owner = 'two';
    await expect(mail.read(key,id)).rejects.toThrow();
    await expect((await localMail('u1')).read(key,id)).rejects.toThrow();
    owner = 'one';
    const old = join(home, 'agents', 'xyra');
    await rename(old, old+'-retired');
    await mkdir(old);
    const fresh = await localMail('u1');
    expect(fresh.boxes[0].key).not.toBe(key);
    await expect(fresh.send(key,'plugin:calendar','Due','Note','retry')).rejects.toThrow();
    expect(await execute({ action:'list' }, { userId:'u1', agentSlug:'xyra',agentMailboxKey:key,runOrigin:'local' } as any)).toMatch(/^Error/);
    await expect(fresh.read(key,id)).rejects.toThrow();
    expect(await fresh.list(fresh.boxes[0].key,false)).toEqual([]);
  });
});
