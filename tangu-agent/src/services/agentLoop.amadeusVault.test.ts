import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { settleActivityWrites } from './userActivity.js';
import { readdirSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu, deps } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import type { EngineManager, EngineRunCtx } from '../engines/manager.js';
import { AmadeusNotFoundError, type AmadeusNotes } from '../seams/cloudBrain.js';
import { vaultHash, type VaultWorkRemote } from '../core/amadeusWorkProtocol.js';
import { withAmadeusWorkspace } from '../contracts/sessionDefaults.js';
import { resolveApproval } from './approvals.js';
import { subscribe } from './eventBus.js';
import { createRun, listEventsFrom } from './runStore.js';
import { abortRun, enqueueRun, sessionHasActiveRun, waitForRunSettlement } from './agentLoop.js';
import { resolveInquiry } from './inquiries.js';
import { startAmadeusWorkLifecycle, stopAmadeusWorkLifecycle } from './amadeusWorkLifecycle.js';
import { AmadeusWorkingCopy } from './amadeusWorkingCopy.js';
import { pinAmadeusVault } from '../core/amadeusVault.js';
import { LlmError } from '../core/types.js';
import { hostShell } from '../tools/hostShell.js';
import { executeTool } from '../tools/registry.js';
import type { ToolContext } from '../tools/toolTypes.js';

const runId = 'amadeus-loop-test';
const account = '1'.repeat(64);
let home: string;
let config: string;
let local: string;
let closeDb: () => void;
const followupId = 'amadeus-loop-followup';
let shouldSwitch: boolean;
let quotaFixture: string | undefined;
let expensiveReply = false;
let finalReply = '';
let finalReplies: string[] = []; // 按次取的收尾回复(取完再用 finalReply)
let work: VaultWorkRemote | undefined;
let firstCalls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
let followingCalls: Array<typeof firstCalls | Error | 'refuse' | 'reply'>; // 'reply':这一发照常收尾回复(按 finalReplies / finalReply)
let firstPayload: { messages: Array<{ content: unknown }>; tools: Array<{ function: { name: string } }> } | undefined;
function call(id: string, name: string, args: object) {
  return { id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } };
}
const library = vi.fn(async (): Promise<AmadeusNotes | null> => ({ list: async () => [], read, write: async () => ({ seq: 2 }) }));
const read = vi.fn(async () => ({ content: 'Online receipt', seq: 1, fileId: 'note-1' }));
const runExternal = vi.fn(async (_ctx: EngineRunCtx) => ({ content: 'External result' }));
const engines: EngineManager = {
  list: () => [{ id: 'fixture', name: 'Fixture engine', available: true, status: 'available' }],
  has: id => id === 'fixture', setDefaultModel: () => {}, dispose: async () => {},
  capabilities: async () => ({ models: [], commands: [] }), run: runExternal,
};

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-vault-loop-'));
  mkdirSync(join(home, 'userData'));
  config = join(home, 'userData', 'amadeus-config.json');
  local = join(home, 'notes');
  mkdirSync(local);
  writeFileSync(config, JSON.stringify({ lastVault: local, activeVault: {
    kind: 'online', account, libraryId: 'work', vaultId: 'work', prefix: 'Amadeus/', name: 'Work',
  } }));
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('FORSION_AMADEUS_CONFIG', config);
  vi.stubEnv('FORSION_AMADEUS_VAULT', undefined);
  firstPayload = undefined;
  shouldSwitch = true;
  quotaFixture = undefined;
  expensiveReply = false;
  finalReply = 'Done.';
  finalReplies = [];
  work = undefined;
  firstCalls = [call('online-read', 'amadeus_read_note', { path: 'Entry.md' })];
  followingCalls = [];
  library.mockReset();
  library.mockImplementation(async () => ({ list: async () => [], read, write: async () => ({ seq: 2 }), ...(work ? { work } : {}) }));
  runExternal.mockClear();
  read.mockClear();
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'fixture', userId: 'u1' });
  closeDb = () => db.close();
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({
    host, engines,
    profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: ['amadeus_read_note', 'amadeus_list_notes', 'amadeus_write_note', 'read_file', 'multi_edit', 'run_bash', 'write_file'] }),
    brain: {
      amadeus: {
        accountNamespace: () => account,
        library,
      },
      llm: {
        resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test', contextWindow: 128_000 }, apiKey: 'fixture', baseUrl: 'fixture', apiModelId: 'm' }),
        buildProviderPayload: async ({ messages, tools }: any) => ({ messages, tools }),
        streamProviderCompletion: async ({ payload, onToken }: any) => {
          if (onToken && !firstPayload) {
            firstPayload = structuredClone(payload);
            if (shouldSwitch) writeFileSync(config, JSON.stringify({ lastVault: local })); // The desktop changes the selection while the model is working.
            if (firstCalls.length) return {
              content: '', toolCalls: firstCalls, usage: { prompt_tokens: 100, completion_tokens: 10 }, finishReason: 'tool_calls',
            };
          }
          const shifted = onToken && followingCalls.shift();
          const following = shifted === 'reply' ? undefined : shifted;
          if (following instanceof Error) throw following;
          if (following === 'refuse') return { content: '', toolCalls: [], usage: { prompt_tokens: 100, completion_tokens: 2 }, finishReason: 'content_filter' };
          if (following) return { content: '', toolCalls: following, usage: { prompt_tokens: 100, completion_tokens: 10 }, finishReason: 'tool_calls' };
          const reply = onToken && finalReplies.length ? finalReplies.shift()! : finalReply;
          if (reply) onToken?.(reply);
          return { content: reply, toolCalls: [], usage: { prompt_tokens: 100, completion_tokens: 2 }, finishReason: 'stop' };
        },
      },
      users: { getUserById: async () => ({ id: 'u1', username: 'fixture' }) },
      memory: { getMemory: async () => ({ content: '' }) },
      models: { hasDirectModel: () => false },
    } as any,
    billing: {
      canConsumeTokenPoints: async () => ({
        ok: !quotaFixture || !existsSync(quotaFixture) || readFileSync(quotaFixture, 'utf8') !== '',
      }), consumeTokenPoints: async () => ({ ok: true }),
      calculateCost: async (_model: string, _input: number, output: number) => expensiveReply && output === 2 ? 2 : 0,
      logApiUsage: async () => {},
    } as any,
  });
  await runMigration();
  await query("INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', 'u1', 'tangu', 'Notes', 'm', 'user')");
});

afterEach(async () => {
  abortRun(runId);
  await waitForRunSettlement(runId, 2000);
  abortRun(followupId);
  await waitForRunSettlement(followupId, 2000);
  stopAmadeusWorkLifecycle();
  closeDb?.();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await settleActivityWrites(); await rm(home, { recursive: true, force: true, maxRetries: 5 });
});

it('uses the pinned library for the prompt and tool execution after a mid-turn switch', async () => {
  await startTurn();
  await waitForRunSettlement(runId, 8000);
  const events = await listEventsFrom(runId, 0);
  expect(events.find(e => e.type === 'error')).toBeUndefined();
  expect(events.some(e => e.type === 'done')).toBe(true);
  expect(firstPayload?.messages.some(m => String(m.content).includes('"Work" (online)'))).toBe(true);
  expect(firstPayload?.tools.some(t => t.function.name === 'amadeus_read_note')).toBe(true);
  expect(read).toHaveBeenCalledExactlyOnceWith('Entry.md');
  expect(events.find(e => e.type === 'tool_result' && e.payload.name === 'amadeus_read_note')?.payload.result).toBe('Online receipt');
}, 12_000);

function revisionCopyFixture(mount = true) {
  if (mount) Object.assign(deps().brain.amadeus!, { mountOnlineWorkspace: true });
  shouldSwitch = false;
  const scope = { vaultId: 'work', libraryId: 'work', prefix: 'Amadeus/' };
  const bytes = Buffer.from('online original');
  const ticket = { seq: 1, fileId: 'file-id', kind: 'page' as const, hash: vaultHash(bytes), size: bytes.length, scope };
  const write = vi.fn(async (_path: string, changed: Buffer) => ({ ...ticket, seq: 2, hash: vaultHash(changed), size: changed.length }));
  work = {
    scope, checkWriteScope: async () => {},
    tree: async () => ({ cursor: 1, files: new Map([['Entry.md', ticket]]) }),
    changes: async cursor => ({ cursor, paths: new Set(), reset: false }),
    read: async () => ({ ...ticket, bytes }), write, remove: async () => {},
  };
  const root = join(home, 'vault-work', account.slice(0, 8), 'work', 'S');
  const file = join(root, 'Entry.md');
  firstCalls = [call('replace', 'write_file', { path: file, content: '' })];
  const manager = startAmadeusWorkLifecycle(deps().brain.amadeus, id => deps().state.getSessionOwner(id),
    sessionHasActiveRun, Promise.resolve('workspace-store'));
  return { root, file, write, manager };
}

const keptWorkNotice = 'Unsaved changes remain in the local working copy, and this session will ask what to do with them after restart.';
const unavailableWorkNotice = 'This turn skipped saving to the online library, and this session will ask about any local changes after restart.';
const keptWorkNoticeZh = '尚未写回的改动已留在本机副本，重启后该会话再次开跑时会询问如何处理。';

it.each(['quota', 'user stop', 'approval rejection', 'model failure', 'model refusal'])('P-19: skips work with a final notice after %s', async ending => {
  const { file, root, write, manager } = revisionCopyFixture();
  const project = join(home, 'project');
  mkdirSync(project);
  let rejected = false;
  if (ending === 'quota') quotaFixture = file;
  if (ending === 'approval rejection') firstCalls.push(call('rejected', 'write_file', { path: join(home, 'Outside.md'), content: 'rejected' }));
  if (ending === 'model failure') followingCalls.push(new LlmError(400, 'Fixture model failed'));
  if (ending === 'model refusal') followingCalls.push('refuse');
  const detach = subscribe(runId, event => {
    if (ending === 'user stop' && event.type === 'tool_result' && event.payload.name === 'write_file') abortRun(runId, { byUser: true });
    if (ending === 'approval rejection' && event.type === 'approval_request') {
      rejected = true;
      resolveApproval(event.payload.approvalId, { action: 'reject' });
    }
  });
  try {
    await startTurn(ending === 'approval rejection' ? { cwd: project, approvalMode: 'auto-edit' } : {}, runId, ending === 'user stop' ? 'zh' : 'en');
    expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  } finally { detach(); }
  if (ending === 'approval rejection') expect(rejected).toBe(true);
  expect(readFileSync(file, 'utf8')).toBe('');
  const manifest = JSON.parse(readFileSync(`${root}.manifest.json`, 'utf8'));
  const events = await listEventsFrom(runId, 0);
  const terminal = events.find(event => event.type === (ending === 'approval rejection' || ending === 'model refusal' ? 'done' : 'error'));
  expect(String(terminal?.payload.content ?? '').endsWith(ending === 'user stop' ? keptWorkNoticeZh : keptWorkNotice)).toBe(true);
  expect(write).not.toHaveBeenCalled();
  await manager.shutdown(Promise.resolve(), true);
  expect(write).not.toHaveBeenCalled();
  expect(readFileSync(file, 'utf8')).toBe('');
  expect(manifest.automaticSaveBlocked).toBe(true);
}, 12_000);

it('P-19: skips work with a final notice and freezes the copy when the turn-end stamp fails', async () => {
  const { file, root, write, manager } = revisionCopyFixture();
  const stamp = vi.spyOn(AmadeusWorkingCopy.prototype, 'markTurnEnded').mockRejectedValueOnce(new Error('Injected stamp failure'));
  try {
    await startTurn();
    expect(await waitForRunSettlement(runId, 8000)).toBe(true);
    const events = await listEventsFrom(runId, 0);
    expect(events.find(event => event.type === 'done')?.payload.content).toBe(`Done.\n\n${keptWorkNotice}`);
    expect(write).not.toHaveBeenCalled();
    expect(manager.blocksOpen('S', root)).toBe(true);
    await manager.shutdown(Promise.resolve(), true);
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(write).not.toHaveBeenCalled();
  } finally { stamp.mockRestore(); }
}, 12_000);

it('P-19: reports unreadable credentials and leaves the last local library untouched', async () => {
  shouldSwitch = false;
  const amadeus = deps().brain.amadeus!;
  amadeus.accountNamespace = () => undefined;
  const localFile = join(local, 'Entry.md');
  writeFileSync(localFile, 'local notes');
  firstCalls = [call('no-fallback', 'write_file', { path: 'Entry.md', content: 'wrong library' })];
  await startTurn({ cwd: local });
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  expect(firstPayload!.messages.map(message => String(message.content)).join('\n')).not.toContain(local);
  expect(readFileSync(localFile, 'utf8')).toBe('local notes');
  const events = await listEventsFrom(runId, 0);
  expect(events.find(event => event.type === 'done')?.payload.content).toBe(`Done.\n\n${unavailableWorkNotice}`);
  expect(library).not.toHaveBeenCalled();
  expect(pinAmadeusVault('fixture', amadeus).kind).toBe('none');
  amadeus.accountNamespace = () => 'b'.repeat(64);
  expect(pinAmadeusVault('fixture', amadeus).kind).toBe('local');
}, 12_000);

it.each(['invalid multi_edit', 'nonzero command'])('P-19: writes back after the model corrects %s', async failure => {
  const { file, write } = revisionCopyFixture();
  if (failure === 'invalid multi_edit') {
    firstCalls = [call('bad-edit', 'multi_edit', { path: file, edits: [{ old_string: '', new_string: 'wrong' }] })];
    followingCalls.push(
      [call('reread', 'read_file', { path: file })],
      [call('fixed-edit', 'multi_edit', { path: file, edits: [{ old_string: 'online original', new_string: 'corrected' }] })],
    );
  } else {
    firstCalls = [call('bad-command', 'run_bash', { command: 'exit 2' })];
    followingCalls.push([call('fixed-write', 'write_file', { path: file, content: 'corrected' })]);
  }
  await startTurn(failure === 'nonzero command' ? { cwd: local } : {});
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  if (failure === 'invalid multi_edit') {
    expect(events.filter(event => event.type === 'tool_result' && event.payload.name === 'multi_edit')
      .map(event => event.payload.isError)).toEqual([true, false]);
  } else {
    expect(events.find(event => event.type === 'tool_result' && event.payload.name === 'run_bash')?.payload.result)
      .toContain('exit_code: 2');
  }
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0][1].toString()).toBe('corrected');
  expect(events.find(event => event.type === 'done')?.payload.content).toBe('Done.');
}, 12_000);

it('P-19: writes back when the model stops normally on the last allowed iteration', async () => {
  const { write } = revisionCopyFixture();
  await startTurn({ maxIterations: 2 });
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.some(event => event.type === 'status' && event.payload.phase === 'loop_exhausted')).toBe(false);
  expect(write).toHaveBeenCalledOnce();
  expect(events.find(event => event.type === 'done')?.payload.content).not.toContain(keptWorkNotice);
}, 12_000);

it.each(['other path', 'same bytes', 'changed bytes'])('P-19 review 1: isolates failed command bytes after success on %s', async repair => {
  const { file, root, write, manager } = revisionCopyFixture();
  const fixed = repair === 'changed bytes';
  firstCalls = [call('partial-command', 'run_bash', { command: "node -e \"require('node:fs').writeFileSync('Entry.md', ''); process.exit(2)\"" })];
  followingCalls.push([call('independent-write', 'write_file', { path: join(root, 'Other.md'), content: 'Complete' })]);
  if (repair !== 'other path') followingCalls.push([call('entry-write', 'write_file', { path: file, content: fixed ? 'Repaired' : '' })]);

  await startTurn({ cwd: local });
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.find(e => e.type === 'tool_result' && e.payload.name === 'run_bash')?.payload.result).toContain('exit_code: 2');
  const content = events.find(e => e.type === 'done')?.payload.content;
  expect(write.mock.calls.map(([path, bytes]) => [path, bytes.toString()]).sort()).toEqual(fixed
    ? [['Entry.md', 'Repaired'], ['Other.md', 'Complete']] : [['Other.md', 'Complete']]);
  if (fixed) {
    expect(content).toBe('Done.');
  } else {
    expect(content).toContain('These paths were not saved online: "Entry.md".');
    expect(content.endsWith(keptWorkNotice)).toBe(true);
    expect(JSON.parse(readFileSync(`${root}.manifest.json`, 'utf8')).automaticSaveBlocked).toBe(true);
    await manager.shutdown(Promise.resolve(), true);
    expect(write).toHaveBeenCalledOnce();
    expect(readFileSync(file, 'utf8')).toBe('');
  }
}, 12_000);

it('P-19 review 2: a credential read denial inside an opened copy blocks the entire turn', async () => {
  const { root, file, write } = revisionCopyFixture();
  const protectedFile = join(root, 'Protected.md');
  vi.stubEnv('TANGU_WECHAT_STATE_DIR', protectedFile);
  followingCalls.push([call('protected-read', 'read_file', { path: protectedFile })]);
  await startTurn();
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.find(e => e.type === 'tool_result' && e.payload.name === 'read_file')?.payload)
    .toMatchObject({ isError: true, metadata: { credentialReadDenied: true } });
  expect(events.find(e => e.type === 'done')?.payload.content).toBe(`Done.\n\n${keptWorkNotice}`);
  expect(write).not.toHaveBeenCalled();
  expect(readFileSync(file, 'utf8')).toBe('');
}, 12_000);

it.each(['repeat', 'window', 'verify'])('P-19 review 3: blocks system-declared %s failure despite a final stop', async failure => {
  const { file, write } = revisionCopyFixture();
  const config: Record<string, unknown> = {};
  if (failure === 'repeat') {
    for (let i = 0; i < 3; i++) {
      followingCalls.push([call(`invalid-${i}`, 'multi_edit', { path: file, edits: [{ old_string: 'missing', new_string: 'fixed' }] })]);
    }
  } else if (failure === 'window') {
    const act = vi.fn(() => {
      throw Object.assign(new Error('Fixture window disappeared'), { code: 'computer_use_recovery_exhausted' });
    });
    deps().profile.toolLoadout.providers = [...deps().profile.toolLoadout.providers ?? [], {
      id: 'window-fixture',
      tools: () => [{
        name: 'act_ui', mode: 'host', capabilities: { sideEffect: 'read', concurrencyKey: 'computer-use' },
        definition: { type: 'function', function: { name: 'act_ui', description: 'Fixture recovery', parameters: { type: 'object' } } },
        execute: act,
      }],
    }];
    await deps().profileStore.refreshNow();
    config.visionMode = 'off';
    followingCalls.push([call('failed-window', 'act_ui', {})]);
  } else {
    config.verifyCommand = 'exit 2';
  }
  await startTurn(config);
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  if (failure === 'window') {
    const failed = events.find(e => e.type === 'tool_result' && e.payload.name === 'act_ui')?.payload;
    expect(failed, String(failed?.result)).toMatchObject({ isError: true, metadata: { computerUseRecoveryExhausted: true } });
  } else {
    expect(events.some(e => e.type === 'status' && e.payload.phase === (failure === 'repeat' ? 'tool_failure_loop' : 'verify_failed_final'))).toBe(true);
  }
  expect(events.find(e => e.type === 'done')?.payload.content.endsWith(keptWorkNotice)).toBe(true);
  expect(write).not.toHaveBeenCalled();
}, 12_000);

it('P-19 review 4: an empty model final does not publish earlier edits', async () => {
  const { write } = revisionCopyFixture();
  finalReply = ' \n';
  await startTurn();
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.find(e => e.type === 'done')?.payload.content).toBe(keptWorkNotice);
  expect(write).not.toHaveBeenCalled();
}, 12_000);

it('Codex 12-08 #1: a failed verify followed by an empty last shot does not publish (no "as if not nudged" restore)', async () => {
  const { write } = revisionCopyFixture();
  finalReplies = ['Done.', ''];
  await startTurn({ verifyCommand: 'exit 2', maxIterations: 3 });
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.some(e => e.type === 'status' && e.payload.phase === 'verify_failed')).toBe(true);
  expect(write).not.toHaveBeenCalled();
}, 12_000);

it('Codex 12-08 round 2 #1: verify fails, then an audit, then an empty last shot → still not published', async () => {
  const { write } = revisionCopyFixture();
  followingCalls.push('reply', [call('todo-open', 'todo_write', { todos: [{ content: 'Check the entry', status: 'pending' }] })]);
  finalReplies = ['Done.', 'One item is left.', ''];
  await startTurn({ verifyCommand: 'exit 2', maxIterations: 5 });
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.some(e => e.type === 'status' && e.payload.phase === 'verify_failed')).toBe(true);
  expect(events.some(e => e.type === 'status' && e.payload.phase === 'completion_audit')).toBe(true);
  expect(write).not.toHaveBeenCalled();
}, 12_000);

it('Codex 12-08 round 3: verify fails, the last iteration (verify skipped) ends with a summary → still not published', async () => {
  const { write } = revisionCopyFixture();
  finalReplies = ['Done.', 'Fixed the entry.'];
  await startTurn({ verifyCommand: 'exit 2', maxIterations: 3 });
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.some(e => e.type === 'status' && e.payload.phase === 'verify_failed')).toBe(true);
  expect(write).not.toHaveBeenCalled();
}, 12_000);

it('P-19 review 5: a failed library lookup reports skipped saving without any tool call', async () => {
  const { write } = revisionCopyFixture();
  library.mockRejectedValueOnce(new Error('Fixture library HTTP 503'));
  firstCalls = [];
  await startTurn();
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.some(e => e.type === 'tool_call')).toBe(false);
  expect(events.find(e => e.type === 'done')?.payload.content).toBe(`Done.\n\n${unavailableWorkNotice}`);
  expect(write).not.toHaveBeenCalled();
}, 12_000);

it('P-19 review 7: cost failure finalizes the streamed reply and copy notice in history', async () => {
  const { write } = revisionCopyFixture();
  vi.stubEnv('TANGU_MAX_RUN_COST', '1');
  expensiveReply = true;
  finalReply = 'This part of the reply was already shown.';
  await startTurn();
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.some(e => e.type === 'token' && e.payload.delta === finalReply)).toBe(true);
  const error = events.find(e => e.type === 'error')?.payload;
  const terminal = `${finalReply}\n\n${keptWorkNotice}`;
  expect.soft(error).toMatchObject({ error: 'run_cost_exceeded', content: terminal, toolOffsets: [{ id: 'replace', offset: 0 }] });
  const messages = await query<Array<{ content: string }>>('SELECT content FROM chat_messages WHERE id = ?', [`answer-${runId}`]);
  expect(messages[0]?.content).toBe(terminal);
  expect(write).not.toHaveBeenCalled();
}, 12_000);

it.each(['pull', 'manifest read'])('P-19: skips work with a final notice after a working copy %s failure', async failure => {
  const { file, root, write, manager } = revisionCopyFixture();
  await manager.ready();
  if (failure === 'pull') {
    work!.tree = async () => { throw new Error('Fixture pull failed'); };
  } else {
    const vault = pinAmadeusVault('fixture', deps().brain.amadeus);
    if (vault.kind !== 'online') throw new Error('Fixture vault not configured');
    const copy = new AmadeusWorkingCopy(vault.ref, work!, 'S', undefined, [], undefined, 'workspace-store');
    await copy.prepare();
    writeFileSync(file, 'local edit');
    await copy.close();
    writeFileSync(`${root}.manifest.json`, '{');
  }
  await startTurn();
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(events.find(event => event.type === 'done')?.payload.content).toBe(`Done.\n\n${unavailableWorkNotice}`);
  expect(write).not.toHaveBeenCalled();
  await manager.shutdown(Promise.resolve(), true);
  expect(write).not.toHaveBeenCalled();
  if (failure === 'manifest read') {
    expect(readFileSync(file, 'utf8')).toBe('local edit');
    expect(readFileSync(`${root}.manifest.json`, 'utf8')).toBe('{');
  }
}, 12_000);

async function startTurn(config: Record<string, unknown> = {}, id = runId, locale?: string) {
  await createRun({ id, sessionId: 'S', userId: 'u1', appId: 'tangu', modelId: 'm', assistantMessageId: `answer-${id}`,
    input: { message: 'Run the task', userMessageId: `question-${id}`, attachments: [], ...(locale ? { uiSettings: { locale: { value: locale } } } : {}), agentConfig: {
      execMode: 'host', cwd: home, approvalMode: 'full-auto', compaction: { enabled: false }, ...config,
    } } });
  enqueueRun('S', id);
}

it('review P1-6: a stored automatic root drops out of both the prompt and auto-edit grants after an online switch', async () => {
  const work = join(home, 'work');
  const manual = join(home, 'manual');
  const legacy = join(home, 'unmarked');
  for (const dir of [work, manual, legacy]) mkdirSync(dir);
  const staleFile = join(local, 'Entry.md');
  const manualFile = join(manual, 'Entry.md');
  const legacyFile = join(legacy, 'Entry.md');
  writeFileSync(staleFile, 'local vault text');
  const userConfig = { execMode: 'host' as const, extraRoots: [manual, legacy] };
  const stored = withAmadeusWorkspace(userConfig, local);
  expect(stored.amadeusExtraRoots).toEqual([local]);
  expect(withAmadeusWorkspace(userConfig, manual)).toBe(userConfig);
  await query("UPDATE chat_sessions SET agent_config = ? WHERE id = 'S'", [JSON.stringify(stored)]);
  firstCalls = [
    call('auto-root', 'write_file', { path: staleFile, content: 'wrong vault' }),
    call('manual-root', 'write_file', { path: manualFile, content: 'permitted manual write' }),
    call('legacy-root', 'write_file', { path: legacyFile, content: 'permitted unmarked write' }),
  ];
  const approvals: string[] = [];
  const detach = subscribe(runId, (event) => {
    if (event.type !== 'approval_request') return;
    approvals.push(event.payload.approvalId);
    resolveApproval(event.payload.approvalId, { action: 'reject' });
  });
  try {
    // Restore persisted provenance and disregard a stale mark on a manual grant.
    await startTurn({ cwd: work, approvalMode: 'auto-edit', extraRoots: stored.extraRoots, amadeusExtraRoots: [manual] });
    await waitForRunSettlement(runId, 8000);
  } finally {
    detach();
  }
  const prompt = firstPayload?.messages.map(message => String(message.content)).join('\n');
  expect(readFileSync(staleFile, 'utf8')).toBe('local vault text');
  expect(approvals).toHaveLength(1);
  expect(prompt).not.toContain(local);
  expect(prompt).toContain(manual);
  expect(prompt).toContain(legacy);
  expect(readFileSync(manualFile, 'utf8')).toBe('permitted manual write');
  expect(readFileSync(legacyFile, 'utf8')).toBe('permitted unmarked write');
}, 12_000);

it('records explicit root provenance when an older session only saved the host path list', async () => {
  const work = join(home, 'work');
  mkdirSync(work);
  const appended = withAmadeusWorkspace({ execMode: 'host', extraRoots: [work] }, local);
  await query("UPDATE chat_sessions SET agent_config = ? WHERE id = 'S'", [JSON.stringify({ extraRoots: appended.extraRoots })]);
  firstCalls = [];
  await startTurn({ cwd: work, ...appended });
  await waitForRunSettlement(runId, 8000);
  const [{ agent_config }] = await query<Array<{ agent_config: string }>>("SELECT agent_config FROM chat_sessions WHERE id = 'S'");
  expect(JSON.parse(agent_config)).toMatchObject({ extraRoots: [work, local], amadeusExtraRoots: [local] });
}, 12_000);

it('review P1-11: publishes running before verification settles and continues with local tools on failure', async () => {
  let release!: (value: null) => void;
  library.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const work = join(home, 'work');
  mkdirSync(work);
  firstCalls = [call('local-edit', 'write_file', { path: 'output.md', content: 'local result' })];
  let running = false;
  const detach = subscribe(runId, (event) => {
    if (event.type === 'status' && event.payload.state === 'running') running = true;
  });
  try {
    await startTurn({ cwd: work });
    await vi.waitFor(() => expect(running).toBe(true), { timeout: 1500 });
    expect(release).toBeTypeOf('function');
    expect(firstPayload).toBeUndefined();
  } finally {
    release?.(null);
    detach();
  }
  await waitForRunSettlement(runId, 8000);
  expect(firstPayload?.messages.some(message => String(message.content).includes('"Work" (online)'))).toBe(true);
  expect(firstPayload?.tools.some(tool => tool.function.name === 'amadeus_read_note')).toBe(false);
  expect(readFileSync(join(work, 'output.md'), 'utf8')).toBe('local result');
}, 12_000);

it('review P1-11 external: runs a plain external engine without a library request', async () => {
  await startTurn({ engineId: 'fixture' });
  await waitForRunSettlement(runId, 8000);
  const events = await listEventsFrom(runId, 0);
  expect(events.some(event => event.type === 'status' && event.payload.state === 'running')).toBe(true);
  expect(events.some(event => event.type === 'done')).toBe(true);
  expect(runExternal).toHaveBeenCalledOnce();
  expect(library).not.toHaveBeenCalled();
}, 12_000);

it.each([true, false])('P0-3: only publishes a clean completion (quota stops the turn: %s)', async quotaStops => {
  Object.assign(deps().brain.amadeus!, { mountOnlineWorkspace: true });
  shouldSwitch = false;
  const scope = { vaultId: 'work', libraryId: 'work', prefix: 'Amadeus/' };
  const original = Buffer.from('online original');
  const metadata = { seq: 1, fileId: 'file-id', kind: 'page' as const, hash: vaultHash(original), size: original.length, scope };
  const saved = vi.fn(async (_rel, bytes: Buffer) => ({ ...metadata, seq: 2, hash: vaultHash(bytes), size: bytes.length }));
  work = {
    scope, checkWriteScope: async () => {},
    tree: async () => ({ cursor: 1, files: new Map([['Entry.md', metadata]]) }),
    changes: async cursor => ({ cursor, paths: new Set(), reset: false }),
    read: async () => ({ ...metadata, bytes: original }),
    write: saved, remove: async () => {},
  };
  const localFile = join(home, 'vault-work', account.slice(0, 8), 'work', 'S', 'Entry.md');
  if (quotaStops) quotaFixture = localFile;
  firstCalls = [call('replace', 'write_file', { path: localFile, content: '' })];
  await startTurn();
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  expect(readFileSync(localFile, 'utf8')).toBe('');
  const events = await listEventsFrom(runId, 0);
  if (!quotaStops) {
    expect(saved).toHaveBeenCalledTimes(1);
    return;
  }
  expect(events.some(event => event.type === 'error' && event.payload.error === 'token_quota_exceeded')).toBe(true);
  expect(saved).not.toHaveBeenCalled();
  quotaFixture = undefined;
  firstPayload = undefined;
  firstCalls = [call('followup-edit', 'write_file', { path: localFile, content: 'Still local' })];
  await startTurn({}, followupId);
  expect(await waitForRunSettlement(followupId, 8000)).toBe(true);
  expect(firstPayload!.messages.map(message => String(message.content)).join('\n'))
    .toContain('unpublished changes from a previous turn');
  expect(firstPayload!.messages.map(message => String(message.content)).join('\n')).toContain('Paths: ["Entry.md"]');
  expect(saved).not.toHaveBeenCalled();
}, 15_000);

it.each(['save', 'discard', 'interrupt'])('P-18: asks about the residue before model work and handles %s', async action => {
  shouldSwitch = false;
  firstCalls = [];
  const ref = { kind: 'online' as const, account, libraryId: 'work', vaultId: 'work', prefix: 'Amadeus/', name: 'Work' };
  const scope = { vaultId: ref.vaultId, libraryId: ref.libraryId, prefix: ref.prefix };
  const original = Buffer.from('online original');
  const metadata = { seq: 1, fileId: 'file-id', kind: 'page' as const, hash: vaultHash(original), size: original.length, scope };
  const saved = vi.fn(async (_rel, bytes: Buffer) => ({ ...metadata, seq: 2, hash: vaultHash(bytes), size: bytes.length }));
  work = {
    scope, checkWriteScope: async () => {},
    tree: async () => ({ cursor: 1, files: new Map([['Entry.md', metadata]]) }),
    changes: async cursor => ({ cursor, paths: new Set(), reset: false }),
    read: async () => ({ ...metadata, bytes: original }),
    write: saved, remove: async () => {},
  };
  const previous = new AmadeusWorkingCopy(ref, work, 'S', undefined, [], undefined, 'workspace-store');
  await previous.prepare();
  const file = join(previous.root, 'Entry.md');
  writeFileSync(file, 'residue');
  await previous.close();
  const lifecycle = startAmadeusWorkLifecycle(deps().brain.amadeus, id => deps().state.getSessionOwner(id), () => false, Promise.resolve('workspace-store'));
  await lifecycle.ready();

  const messages: Array<{ question: string; options: string[]; allowFreeText: boolean }> = [];
  const beforeAnswer: Array<{ hasModelCall: boolean; writes: number }> = [];
  const detach = subscribe(runId, (event) => {
    if (event.type !== 'inquiry_request') return;
    messages.push(event.payload);
    beforeAnswer.push({ hasModelCall: !!firstPayload, writes: saved.mock.calls.length });
    if (action === 'interrupt') abortRun(runId);
    else resolveInquiry(event.payload.inquiryId, action === 'save' ? 'Write back' : '丢掉', runId);
  });
  try {
    await startTurn({ debugSystemPrompt: true, execMode: action === 'discard' ? 'sandbox' : 'host' }, runId, action === 'discard' ? 'zh' : 'en');
    expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  } finally { detach(); }

  expect(beforeAnswer).toEqual([{ hasModelCall: false, writes: 0 }]);
  expect(messages).toEqual([expect.objectContaining(action === 'discard' ? {
    question: '上次 Tangu 在「Work」里有 1 个改动没写回。', options: ['写回', '丢掉'], allowFreeText: false,
  } : {
    question: 'Tangu has 1 unsaved change from last time in "Work".', options: ['Write back', 'Discard'], allowFreeText: false,
  })]);
  if (action === 'interrupt') {
    expect(saved).not.toHaveBeenCalled();
    expect(firstPayload).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe('residue');
    return;
  }
  expect(saved).toHaveBeenCalledTimes(action === 'save' ? 1 : 0);
  expect(existsSync(file)).toBe(false);
  const events = await listEventsFrom(runId, 0);
  const inquiry = events.findIndex(e => e.type === 'inquiry_request');
  expect(events.findIndex(e => e.type === 'system_prompt')).toBeGreaterThan(inquiry);
  expect(events.some(e => e.type === 'done')).toBe(true);
}, 12_000);

it('G4c observes a running turn and confirms its final write after it settles', async () => {
  const { file, manager, write } = revisionCopyFixture();
  const vault = pinAmadeusVault(runId, deps().brain.amadeus);
  if (vault.kind !== 'online') throw new Error('Missing online fixture selection');
  const ref = vault.ref;
  let unblock!: () => void;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  work!.write = async (...args) => { await waiting; return write(args[0], args[1]); };
  await startTurn();
  try {
    await vi.waitFor(() => expect(existsSync(file) && readFileSync(file, 'utf8') === '').toBe(true), { timeout: 5000 });
    await expect(manager.seal(ref, 'host-lease', Date.now() + 10_000)).resolves.toEqual({ state: 'busy' });
  } finally { unblock(); }
  expect(await waitForRunSettlement(runId, 5000)).toBe(true);
  await expect(manager.seal(ref, 'host-lease', Date.now() + 10_000)).resolves.toEqual({
    state: 'sealed', receipts: [{ path: 'Entry.md', fileId: 'file-id', seq: 2, hash: vaultHash(Buffer.from('')) }], uncertain: [],
  });
  firstPayload = undefined;
  firstCalls = [call('sealed-edit', 'write_file', { path: file, content: 'blocked' })];
  await startTurn({ approvalMode: 'readonly' }, followupId);
  expect(await waitForRunSettlement(followupId, 5000)).toBe(true);
  const events = await listEventsFrom(followupId, 0);
  expect(events.find(e => e.type === 'approval_request')).toBeUndefined();
  expect(events.find(e => e.type === 'tool_result')?.payload).toMatchObject({
    isError: true, result: expect.stringContaining('Try editing it again later, after the switch finishes.'),
  });
  expect(readFileSync(file, 'utf8')).toBe('');
  expect(write).toHaveBeenCalledOnce();
}, 12_000);

it('G4c review 2 counts an external turn pinned to the vault until its bridge operations settle', async () => {
  const { manager } = revisionCopyFixture();
  let reading = false;
  let finish!: () => void;
  const ending = new Promise<void>(resolve => { finish = resolve; });
  const vault = pinAmadeusVault(runId, deps().brain.amadeus);
  if (vault.kind !== 'online') throw new Error('Missing fixture scope');
  const receipt = { fileId: 'bridge-file', hash: vaultHash(Buffer.from('bridge edit')), scope: work!.scope };
  const write = vi.fn(async () => ({ seq: 1, receipt }));
  library.mockImplementation(async () => ({
    work, write, list: async () => [],
    read: async () => { reading = true; await ending; throw new AmadeusNotFoundError('New.md'); },
  }));
  let context!: ToolContext;
  const bridge = await import('../engines/toolServer.js');
  const stub = vi.spyOn(bridge, 'createRunToolServer').mockImplementation(async ctx => {
    context = ctx;
    return { server: {}, calls: () => [], results: () => [], close: async () => {} } as never;
  });
  await deps().state.setAgentConfig('S', JSON.stringify({
    pluginOwner: 'fixture', pluginToolNames: ['amadeus_write_note'], approvalMode: 'full-auto',
  }));
  runExternal.mockImplementationOnce(async () => {
    const result = await executeTool(call('bridge-write', 'amadeus_write_note', { path: 'New.md', content: 'bridge edit' }), context);
    return { content: result.result };
  });
  await startTurn({ engineId: 'fixture' });
  try {
    await vi.waitFor(() => expect(reading).toBe(true));
    expect(stub).toHaveBeenCalledOnce();
    await expect(manager.seal(vault.ref, 'host-lease', Date.now() + 10_000)).resolves.toEqual({ state: 'busy' });
  } finally {
    finish();
    await waitForRunSettlement(runId, 5000);
    stub.mockRestore();
  }
  expect(write).toHaveBeenCalledOnce();
  await expect(manager.seal(vault.ref, 'host-lease', Date.now() + 10_000)).resolves.toMatchObject({
    state: 'sealed', receipts: [{ path: 'New.md', seq: 1, fileId: receipt.fileId, hash: receipt.hash }],
  });
}, 12_000);

it.each(['plugins', 'project', 'explicit project', 'no cwd'])('online notes and local shell stay independent: %s', async scenario => {
  const { root, write, manager } = revisionCopyFixture(false);
  await manager.ready();
  const tree = vi.spyOn(work!, 'tree');
  const download = vi.spyOn(work!, 'read');
  const project = join(home, 'local-project');
  const prior = join(local, 'Sessions');
  for (const dir of [project, prior, join(home, '.forsion/tangu/plugins'), join(home, '.forsion/plugins')]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fixture.txt'), 'fixture');
  }
  vi.stubEnv('HOME', home);
  const command = hostShell().kind === 'cmd'
    ? 'dir /b "' + (scenario === 'plugins' ? join(home, '.forsion', 'plugins') : project) + '"'
    : scenario === 'plugins'
    ? 'ls ~/.forsion/tangu/plugins/ 2>/dev/null; echo "---"; ls ~/.forsion/plugins/ 2>/dev/null'
    : 'ls -la "' + project.replaceAll('\\', '/') + '/" 2>&1 | head -40';
  firstCalls = [call('shell', 'run_bash', { command })];
  followingCalls.push([call('note', 'amadeus_read_note', { path: 'Entry.md' })],
    [call('local', 'write_file', { path: 'output.txt', content: 'local result' })],
    [call('relative', 'run_bash', { command: hostShell().kind === 'cmd' ? 'type output.txt' : 'cat output.txt' })]);
  await startTurn({ cwd: scenario === 'explicit project' ? project : scenario === 'no cwd' ? undefined : prior });
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(tree).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(existsSync(root)).toBe(false);
  const shell = events.find(e => e.type === 'tool_result' && e.payload.name === 'run_bash')?.payload;
  expect(shell?.result).toContain('fixture.txt');
  expect(shell?.isError).toBe(false);
  expect(events.find(e => e.type === 'tool_result' && e.payload.id === 'relative')?.payload.result).toContain('local result');
  expect(shell?.elapsedMs).toBeLessThan(8000);
  expect(read).toHaveBeenCalledExactlyOnceWith('Entry.md');
  expect(existsSync(join(prior, 'output.txt'))).toBe(false);
  const target = scenario === 'explicit project' ? project : join(home, 'session-work', readdirSync(join(home, 'session-work'))[0]);
  expect(readFileSync(join(target, 'output.txt'), 'utf8')).toBe('local result');
  expect(firstPayload!.messages.map(m => String(m.content)).join(' ')).not.toContain('temporary working copy');
}, 12_000);

it('keeps remote notes available when the previous library contains the entire host workspace', async () => {
  const { manager } = revisionCopyFixture(false);
  await manager.ready();
  const tree = vi.spyOn(work!, 'tree');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), lastVault: home }));
  firstCalls = [call('note', 'amadeus_read_note', { path: 'Entry.md' })];
  followingCalls.push([call('blocked', 'run_bash', { command: 'echo unsafe' })]);
  await startTurn({ cwd: local });
  expect(await waitForRunSettlement(runId, 8000)).toBe(true);
  const events = await listEventsFrom(runId, 0);
  expect(read).toHaveBeenCalledExactlyOnceWith('Entry.md');
  expect(events.find(e => e.type === 'tool_result' && e.payload.id === 'blocked')?.payload.isError).toBe(true);
  expect(tree).not.toHaveBeenCalled();
  expect(existsSync(join(home, 'session-work'))).toBe(false);
}, 12_000);
