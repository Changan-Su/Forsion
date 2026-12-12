/**
 * Reopened chats bring back which cards each user message carried (#1097 IUI-10): agent_runs.input.uiState → receipt.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import { listMessagesPage } from '../routes/sessions.js';
import { receiptOfRunInput, uiStateSeenFor } from './uiStateSeen.js';
import { chatHistoryPage } from './chatHistoryPage.js';

const TS = 1_795_000_000_000;
let home: string;

const session = (id: string, extra: { parent?: string; fork?: string; title?: string } = {}) => query(
  `INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, parent_session_id, fork_message_id) VALUES (?, 'u1', 'tangu', ?, 'm1', 'user', ?, ?)`,
  [id, extra.title ?? id, extra.parent ?? null, extra.fork ?? null],
);
const msg = (id: string, sessionId: string, role: 'user' | 'model', content: string, ts: number) => query(
  `INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, ?, ?, ?, ?)`, [id, sessionId, role, content, ts],
);

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-ui-seen-'));
  process.env.TANGU_HOME = home;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: [] }),
    brain: {
      llm: {
        resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test', contextWindow: 128_000 }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
        buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
        streamProviderCompletion: async () => ({ content: '## Goal\nThe user asked a question and stopped the answer halfway.', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: 'stop' }),
      },
      users: { getUserById: async () => ({ id: 'u1', username: 'u' }) }, memory: { getMemory: async () => ({ content: '' }) }, models: { hasDirectModel: () => false },
    } as any,
    billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} } as any,
  });
  await runMigration();
});
afterEach(() => { delete process.env.TANGU_HOME; rmSync(home, { recursive: true, force: true }); });

const card = (callId: string, extra: Record<string, unknown> = {}) => ({
  v: 1, callId, documentId: 'week', title: 'Review week', inputs: [], state: [],
  checklists: [
    { blockId: 'day1', title: 'Day 1', items: [{ id: 'a', label: 'Eigenvalues: definition', done: true }, { id: 'b', label: 'Two exercises', done: true }, { id: 'c', label: 'Summary', done: false }] },
    { blockId: 'day2', title: 'Day 2', items: [{ id: 'd', label: 'Diagonalisation', done: false }], omitted: 2 },
  ],
  ...extra,
});
const run = (id: string, input: unknown, session = 'S') => query(
  `INSERT INTO agent_runs (id, session_id, user_id, status, assistant_message_id, input) VALUES (?, ?, 'u1', 'done', ?, ?)`,
  [id, session, `a-${id}`, JSON.stringify(input)],
);

describe('ui state receipts on reopen', () => {
  it('summarises what each user message carried, as it was when sent', async () => {
    await session('S');
    await msg('u1', 'S', 'user', 'make a plan', TS);
    await msg('a1', 'S', 'model', 'here', TS + 1);
    await msg('u2', 'S', 'user', 'schedule the rest, only 20 minutes tomorrow', TS + 2);
    await msg('a2', 'S', 'model', 'done', TS + 3);
    await run('r1', { message: 'make a plan', userMessageId: 'u1' });
    await run('r2', { message: 'schedule the rest', userMessageId: 'u2', uiState: [card('call1')] });
    const rows = await listMessagesPage('S', 50);
    expect(await uiStateSeenFor('S', rows)).toEqual([{ user_message_id: 'u2', cards: [{
      callId: 'call1', documentId: 'week', title: 'Review week', lists: 2, done: 2, total: 6, doneLabels: ['Eigenvalues: definition', 'Two exercises'],
    }] }]);
    // The paged window carries the receipt for every user row in it, also when no row changed.
    const tail = await chatHistoryPage('S', 50, {});
    expect(tail.uiStateSeen.map(r => r.user_message_id)).toEqual(['u2']);
    expect((await chatHistoryPage('S', 50, { known: tail.page.versions })).uiStateSeen).toHaveLength(1);
  });
  it('claims only rows of this session and skips what cannot be read', async () => {
    await session('S'); await session('T');
    await msg('u1', 'S', 'user', 'hi', TS);
    await run('r1', { userMessageId: 'u1', uiState: [card('call1')] }, 'T');
    await run('r2', { userMessageId: 'u1', uiState: 'not a list' });
    expect(await uiStateSeenFor('S', [{ id: 'u1', role: 'user' }])).toEqual([]);
  });
  it('counts what went into the context, not what was sent', () => {
    // Normalising keeps three cards; the receipt names them newest first.
    const cards = receiptOfRunInput([card('c1'), card('c2'), card('c3'), card('c4')]);
    expect(cards.map(c => c.callId)).toEqual(['c1', 'c2', 'c3']);
    expect(receiptOfRunInput([])).toEqual([]);
    expect(receiptOfRunInput([card('c1', { checklists: [], inputs: [{ id: 'n', label: 'People', value: '4' }] })])[0]).toMatchObject({ lists: 0, done: 0, total: 0, doneLabels: [] });
  });
  it('reconstructs the included field ids without copying the answers into history receipts', () => {
    const inputs = [
      ...Array.from({ length: 8 }, (_, i) => ({ id: 'p'.repeat(38) + i, label: 'P'.repeat(160), value: Array(8).fill('A'.repeat(160)).join(' · ') })),
      ...Array.from({ length: 6 }, (_, i) => ({ id: 'form:' + 'f'.repeat(38) + i, label: 'F'.repeat(160), value: 'answer'.repeat(83) + '-' + i })),
    ];
    const [receipt] = receiptOfRunInput([card('call', { title: 'T'.repeat(150), inputs, checklists: [] })]);
    expect(receipt.inputIds).toEqual(inputs.slice(0, 12).map(i => i.id));
    expect(receipt.pendingInputs).toBe(2);
    expect(JSON.stringify(receipt)).not.toContain('answer');
  });
});
