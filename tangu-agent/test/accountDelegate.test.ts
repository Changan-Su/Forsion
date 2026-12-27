import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('runs a built-in child in the current account and keeps its transcript private', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'account-child-')));
  const env = { ...process.env };
  try {
    for (const key of ['TANGU_DATABASE_URL', 'DATABASE_URL', 'TANGU_EMBED', 'TANGU_DATA_DIR', 'TANGU_BUNDLE_DIRS']) delete process.env[key];
    Object.assign(process.env, { TANGU_MULTI_ACCOUNT: '1', TANGU_HOME: root, TANGU_LOCAL_TOKEN: 'account-child-test-0123456789' });
    const { bootMultiAccount, runToEnd, steps } = await import('./helpers/multiAccountHarness.js');
    const e = await bootMultiAccount();
    try {
      for (const who of ['alice', 'bob']) {
        const response = await e.client.call(who, 'POST', '/agent/agents', { body: {
          slug: 'peer', name: 'Peer', systemPrompt: 'Account persona for ' + who,
        } });
        expect(response.status).toBe(200);
      }
      const parent = randomUUID();
      const delegate = async (who: string, args: Record<string, unknown>, sessionId?: string) => {
        const script = e.fake.script(who, 'child', steps([{ calls: [{ name: 'delegate', args }] }], 'done'));
        const result = await runToEnd(e.client, who, script, { sessionId, text: 'Ask a peer', autoAnswer: 'allow' });
        expect(result.runId).toBeTruthy();
        return script.results.find(r => r.name === 'delegate')?.output;
      };
      const replies = await Promise.all(['alice', 'bob'].map(who => delegate(who, { task: 'Report a result', agentSlug: 'peer' }, who === 'alice' ? parent : undefined)));
      for (const reply of replies) expect(reply).toMatch(/subagent id:/i);
      for (const who of ['alice', 'bob']) {
        const child = e.fake.outbound.filter(row => row.text.includes('Account persona for ' + who));
        expect(child.length).toBeGreaterThan(0);
        for (const request of child) {
          expect(request.ctxAccount).toBe(who);
          expect(request.tools).not.toContain('delegate');
          expect(request.tools).not.toContain('run_bash');
        }
      }
      for (const args of [{ engine: 'external' }, { grantTools: ['manage_agent'] }]) {
        expect(await delegate('alice', { ...args, task: 'Report a result' })).toMatch(/not available/i);
      }
      const handle = /subagent id: ([a-z0-9]+)/i.exec(replies[0]!)![1];
      const followUp = { task: 'Continue', resume: handle };
      expect(await delegate('bob', followUp)).toMatch(/no subagent/i);
      expect(await delegate('alice', followUp)).toMatch(/no subagent/i);
      expect(await delegate('alice', followUp, parent)).toContain('[subagent id: ' + handle + ' —');
      const db = new Database(join(root, 'accounts', 'alice', 'state.db'), { readonly: true, fileMustExist: true });
      const children = () => (db.prepare("SELECT id FROM chat_sessions WHERE kind = 'delegate' AND parent_session_id = ?").all(parent) as { id: string }[]).map(r => r.id);
      try {
        const [child] = children();
        expect(child.slice(0, 8)).toBe(handle);
        expect((await e.client.call('alice', 'PUT', '/agent/sessions/' + child + '/config', {
          body: { delegatedFrom: null, subAgentGrants: ['manage_agent'] },
        })).status).toBe(200);
        const before = e.fake.outbound.length;
        const direct = e.fake.script('alice', 'direct-child', steps([{ calls: [
          { name: 'delegate', args: { task: 'Nested' } },
        ] }], 'done'));
        await runToEnd(e.client, 'alice', direct, { sessionId: child, text: 'Continue', autoAnswer: 'allow',
          agentConfig: { delegatedFrom: '', subAgentGrants: ['manage_agent'] } });
        const directCalls = e.fake.outbound.slice(before);
        expect(directCalls.length).toBeGreaterThan(0);
        for (const req of directCalls) {
          expect(req.tools).not.toContain('delegate');
          expect(req.tools).not.toContain('manage_agent');
        }
        expect(direct.results.find(r => r.name === 'delegate')?.output).toMatch(/not available|not allowed|denied|cannot/i);
        expect(db.prepare('SELECT id FROM chat_sessions WHERE parent_session_id = ?').all(child)).toHaveLength(0);

        const { accountUsageBytes, totalUsageBytes, __resetAccountStorageForTests } = await import('../src/services/accountStorage.js');
        const { LIMITS_FILE_NAME, reloadMultiAccountLimits } = await import('../src/core/multiAccountLimits.js');
        const { runWithAccount } = await import('../src/core/accountScope.js');
        const { createDelegateTranscript, openDelegateTurn } = await import('../src/services/delegateTranscript.js');
        const oversized = 'x'.repeat(256 * 1024);
        for (const mode of ['account', 'engine']) {
          __resetAccountStorageForTests();
          const cap = mode === 'account'
            ? { accountStorageMB: (await accountUsageBytes('alice') + 8192) / 1024 ** 2 }
            : { totalStorageGB: (await totalUsageBytes() + 8192) / 1024 ** 3 };
          writeFileSync(join(root, LIMITS_FILE_NAME), JSON.stringify(cap));
          reloadMultiAccountLimits();
          const parentCtx = { sessionId: parent, userId: 'alice' } as Parameters<typeof createDelegateTranscript>[1];
          const code = mode === 'account' ? 'STORAGE_LIMIT' : 'ENGINE_STORAGE_FULL';
          await expect(runWithAccount('alice', () => createDelegateTranscript(randomUUID(), parentCtx, 'Test', 'model', oversized, {}))).rejects.toMatchObject({ code });
          await expect(runWithAccount('alice', () => openDelegateTurn(child, randomUUID(), 'model', oversized))).rejects.toMatchObject({ code });
          expect(children()).toEqual([child]);
        }
        writeFileSync(join(root, LIMITS_FILE_NAME), '{}');
        reloadMultiAccountLimits();
      } finally { db.close(); }
      expect(await delegate('bob', { task: 'Report', agentSlug: 'missing-agent' })).toMatch(/unavailable/i);
    } finally { await e.dispose(); }
  } finally {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
