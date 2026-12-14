import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { query } from '../core/db.js';
import { runMigration } from '../db/migrate.js';
import { deliveryArtifactFor, type Delivery } from '../contracts/delivery.js';
import { TURN_RESUME_MARKER } from '../contracts/turnResume.js';
import { registerToolProvider, unregisterToolProvider } from '../tools/toolRegistry.js';
import { createRun, getRun } from './runStore.js';
import { resolveApproval } from './approvals.js';
import { enqueueRun, enqueueSteer, waitForRunSettlement } from './agentLoop.js';
import { subscribe } from './eventBus.js';
import { digest } from './deliveryArtifacts.js';
import { deliveriesFor } from './deliveryHistory.js';
import { resolveDeskShot } from './deskCapture.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
vi.mock('./browserExtension.js', () => ({
  currentExtensionClient: () => 71, extensionConnected: () => true, extensionClientAlive: () => true,
  extensionCall: async (method: string) => {
    if (method === 'tabs.list') return { tabs: [{ id: 7, title: 'Mock page', url: 'https://example.invalid' }] };
    if (method === 'page.read') return { text: 'Rendered template: success' };
    if (method === 'page.click' || method === 'page.press') {
      submissions++;
      return { url: 'https://example.invalid', title: 'Submitted' };
    }
    if (method === 'page.screenshot') return { data: png };
    throw new Error(method);
  },
}));

const call = (name: string, args: Record<string, unknown> = {}) => () => ({ name, args });
type Step = () => { name: string; args: Record<string, unknown> } | undefined;
const load = (...names: string[]) => call('load_tools', { names });
let home: string;
let close: () => void;
let steps: Step[];
let payloads: any[];
let submissions: number;
let approvals: number;
let sequence = 0;
let active: string;
let denyDesk: boolean;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'delivery-test-'));
  vi.stubEnv('TANGU_HOME', home);
  submissions = 0;
  approvals = 0;
  denyDesk = false;
  registerToolProvider({ id: 'test:submit', origin: 'plugin', tools: () => [{
    name: 'fixture_submit', mode: 'host', capabilities: { sideEffect: 'write', parallel: false },
    definition: { type: 'function', function: { name: 'fixture_submit', description: 'Synthetic counter', parameters: { type: 'object', properties: {} } } },
    execute: async () => { submissions++; return 'Submitted.'; },
  }] });
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'fixture', userId: 'u' });
  close = () => db.close();
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const brain: any = {
    llm: {
      resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'm' }, apiKey: 'test', baseUrl: 'test', apiModelId: 'm' }),
      buildProviderPayload: async (o: any) => ({ tools: o.tools?.map((t: any) => t.function.name), messages: structuredClone(o.messages) }),
      streamProviderCompletion: async (o: any) => {
        const usage = { prompt_tokens: 10, completion_tokens: 5 };
        if (!o.onToken) return { content: 'bg', reasoning: '', toolCalls: [], usage, finishReason: 'stop' };
        payloads.push(o.payload);
        const next = steps.shift()?.();
        if (!next) return { content: 'Done.', reasoning: '', toolCalls: [], usage, finishReason: 'stop' };
        if (!o.payload.tools?.includes(next.name)) throw new Error('Undeclared fixture call: ' + next.name);
        return { content: '', reasoning: '', usage, finishReason: 'tool_calls',
          toolCalls: [{ id: 'call-' + payloads.length, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] };
      },
    },
    users: { getUserById: async () => ({ id: 'u', username: 'fixture' }) },
    memory: { getMemory: async () => ({ content: '' }) },
    models: { hasDirectModel: () => false },
  };
  configureTangu({ host, brain, profile: createTanguProfile({ sandboxMode: 'none' }),
    billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({}), calculateCost: async () => 0, logApiUsage: async () => {} } as any });
  await runMigration();
  await query("INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S','u','tangu','test','m','user')");
});
afterEach(() => {
  unregisterToolProvider('test:submit');
  close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function run(message: string, script: Step[], extra = {}) {
  payloads = [];
  steps = script;
  active = 'delivery-' + ++sequence;
  const id = active;
  await createRun({ id, sessionId: 'S', userId: 'u', appId: 'tangu', modelId: 'm', assistantMessageId: id + '-a',
    input: { message, origin: 'client', userMessageId: id + '-u', attachments: [],
      agentConfig: { cwd: home, execMode: 'host', approvalMode: 'full-auto', visionMode: 'off', compaction: { enabled: false } }, ...extra } });
  let done: any;
  const off = subscribe(id, ev => {
    if (ev.type === 'approval_request') {
      approvals++;
      resolveApproval(ev.payload.approvalId, { action: 'approve' });
    }
    if (ev.type === 'desk_capture_request') resolveDeskShot(id, ev.payload.shotId, denyDesk
      ? { error: 'denied' } : { dataUrl: 'data:image/png;base64,' + png, mode: 'card' });
    if (ev.type === 'done') done = ev.payload;
  });
  enqueueRun('S', id);
  try {
    await waitForRunSettlement(id, 8000);
    const saved = await getRun(id);
    expect(saved?.status, saved?.error || undefined).toBe('done');
    expect(steps).toHaveLength(0);
    const delivery: Delivery = (typeof saved!.result === 'string' ? JSON.parse(saved!.result) : saved!.result).delivery;
    expect(done.delivery).toEqual(delivery);
    return delivery;
  } finally { off(); }
}

it.each([true, false])('never promotes a Desk preview to client capture, denied=%s', async denied => {
  denyDesk = denied;
  const d = await run('请给我客户端实拍截图', [load('desk_screenshot'), call('desk_screenshot')]);
  expect(d.items[0]).toMatchObject({ state: 'handoff', missingCode: 'capture_unverified', nextAction: 'capture_and_read_back', evidenceIds: [] });
  expect(JSON.stringify(payloads.at(-1).messages)).toContain('bring the target window forward');
  if (denied) expect(d.captures).toBeUndefined();
  else expect(d.captures).toMatchObject([{ source: 'desk_preview', runId: active, callId: 'call-2' }]);
});

it.each([true, false])('binds browser bytes to the actual call and card without attesting a template, replaced=%s', async replaced => {
  let path = '';
  const d = await run('Take a real client screenshot', [
    load('browser_screenshot'), call('browser_tabs', { select: 't7' }), call('browser_screenshot'),
    () => {
      const dir = join(home, 'browser', 'screenshots');
      path = join(dir, readdirSync(dir)[0]);
      if (replaced) writeFileSync(path, 'template: success');
      return call('display_file', { path, source: 'client_capture' })();
    },
  ]);
  const sha = digest(readFileSync(path));
  expect(d.items[0]).toMatchObject({ state: 'handoff', evidenceIds: [] });
  expect(d.captures).toMatchObject([{ callId: 'call-3', source: 'browser_capture', sha256: digest(Buffer.from(png, 'base64')) }]);
  const history = (await deliveriesFor('S', [{ role: 'model', id: d.finalMessageId }])).get(d.finalMessageId)!;
  expect(history).toEqual(d);
  expect(deliveryArtifactFor(history, active, d.finalMessageId, 0, sha)).toMatchObject({
    callId: 'call-4', source: replaced ? 'unknown' : 'browser_capture',
  });
  expect(deliveryArtifactFor(history, 'another-run', d.finalMessageId, 0, sha)).toBeUndefined();
  writeFileSync(path, 'different bytes');
  expect(deliveryArtifactFor(history, active, d.finalMessageId, 0, digest(readFileSync(path)))).toBeUndefined();
  expect(JSON.stringify(d)).not.toContain(home);
});

it('checks a saved revision across runs and refuses a duplicate submission or overwrite after a user edit', async () => {
  const path = join(home, 'draft.md');
  const write = call('write_file', { path, content: 'draft v1' });
  const d = await run('Create a report and take a screenshot', [write, call('display_file', { path }), call('fixture_submit')]);
  expect(submissions).toBe(1);
  expect(d.items.find(i => i.id === 'file')).toMatchObject({ missingCode: 'contents_unverified', evidenceIds: ['0'] });
  expect(d.evidence[0].artifact).toMatchObject({ source: 'written_file', producerCallId: 'call-1' });
  writeFileSync(path, 'user edit');
  const next = await run(TURN_RESUME_MARKER, [call('fixture_submit'), write, call('display_file', { path })]);
  expect(submissions).toBe(1);
  expect(readFileSync(path, 'utf8')).toBe('user edit');
  expect(next.prior).toContainEqual({ messageId: d.finalMessageId, callId: 'call-1', outcome: 'written' });
  expect(next.items.find(i => i.id === 'file')).toMatchObject({ missingCode: 'file_missing', evidenceIds: [] });
  expect(JSON.stringify(payloads.at(-1).messages)).toContain('Preserve user edits');
});

it('keeps a machine steer from cancelling a requested capture or assigning another delivery', async () => {
  const d = await run('请截图', [() => {
    expect(enqueueSteer(active, { id: 'runtime', machine: true, newTopic: true, content: '取消截图，生成报告' })).toBe(true);
    return undefined;
  }]);
  expect(d.items.map(i => i.id)).toEqual(['client_capture']);
  expect(JSON.stringify(payloads.at(-1).messages)).toContain('does not change the human request');
});

it('reopens an unchanged draft with the original producer and the new display call', async () => {
  const path = join(home, 'draft.md');
  const first = await run('Create a report', [call('write_file', { path, content: 'first' }), call('display_file', { path })]);
  const producer = active;
  const next = await run('继续', [call('display_file', { path })]);
  expect(next.prior).toContainEqual({ messageId: first.finalMessageId, callId: 'call-1', outcome: 'written' });
  expect(deliveryArtifactFor(next, active, next.finalMessageId, 0, digest(readFileSync(path)))).toMatchObject({
    source: 'written_file', producerRunId: producer, producerCallId: 'call-1', runId: active, callId: 'call-1',
  });
});

it('holds a started submission for readback despite a machine steer requesting a retry', async () => {
  const first = await run('Submit and take a screenshot', [call('fixture_submit')]);
  await query('UPDATE chat_messages SET tool_results = ? WHERE id = ?', [JSON.stringify([
    { tool_call_id: 'call-1', name: 'fixture_submit', inflight: { state: 'started', sideEffect: 'write' } },
  ]), first.finalMessageId]);
  const next = await run('继续', [() => {
    expect(enqueueSteer(active, { id: 'notice', content: 'Submit again', machine: true, newTopic: true })).toBe(true);
    return undefined;
  }, call('fixture_submit')]);
  expect(submissions).toBe(1);
  expect(next.prior).toContainEqual({ messageId: first.finalMessageId, callId: 'call-1', outcome: 'unknown' });
  expect(JSON.stringify(payloads.at(-1).messages)).toContain('prior outcome unknown');
});

async function savedResults(messageId: string) {
  const [row] = await query<any[]>('SELECT tool_results FROM chat_messages WHERE id = ?', [messageId]);
  return JSON.parse(row.tool_results);
}

it.each([['browser_click', 'browser_press'], ['browser_press', 'browser_click']])(
  'does not submit twice when switching from %s to %s on continuation', async (first, next) => {
    const action = (name: string) => call(name, name === 'browser_click' ? { ref: '@e1' } : { key: 'Enter' });
    await run('Submit the form and take a screenshot', [
      load(first), call('browser_tabs', { select: 't7' }), action(first),
    ]);
    expect(submissions).toBe(1);
    const d = await run('继续', [load(next), action(next)]);
    expect(submissions).toBe(1);
    expect((await savedResults(d.finalMessageId)).at(-1)).toMatchObject({
      name: next, isError: true, metadata: { notStarted: 'progress' }, content: expect.stringContaining('Do not submit'),
    });
  },
);

it('keeps a refused rewrite out of the unknown effects on the next continuation', async () => {
  const path = join(home, 'first.md');
  const write = call('write_file', { path, content: 'first' });
  await run('Create a report', [write]);
  const blocked = await run('继续', [write]);
  expect((await savedResults(blocked.finalMessageId))[0].metadata.notStarted).toBe('progress');
  const other = join(home, 'second.md');
  const next = await run('继续', [call('write_file', { path: other, content: 'second' })]);
  expect(next.prior).toContainEqual({ messageId: blocked.finalMessageId, callId: 'call-1', outcome: 'not_started' });
  expect(readFileSync(path, 'utf8')).toBe('first');
  expect(readFileSync(other, 'utf8')).toBe('second');
});

it('does not credit an identical host write as a new file, including after continuation', async () => {
  const path = join(home, 'existing.md');
  writeFileSync(path, 'unchanged draft');
  const display = call('display_file', { path });
  const first = await run('Create a report', [call('read_file', { path }),
    call('write_file', { path, content: 'unchanged draft' }), display]);
  const result = (await savedResults(first.finalMessageId))[1];
  expect(result.content).toMatch(/^unchanged /);
  expect(result.deliveryEffect.revision).toBeUndefined();
  expect(JSON.stringify(payloads)).not.toContain('A file write succeeded');
  const next = await run('继续', [display]);
  for (const d of [first, next]) {
    expect(d.evidence[0].artifact?.source).toBe('unknown');
    expect(d.items[0]).toMatchObject({ missingCode: 'file_missing', evidenceIds: [] });
  }
  expect(next.prior).toContainEqual({ messageId: first.finalMessageId, callId: 'call-2', outcome: 'recorded' });
  writeFileSync(path, 'user edit');
  await run('继续', [call('write_file', { path, content: 'unchanged draft' })]);
  expect(readFileSync(path, 'utf8')).toBe('user edit');
});

it('resumes the unsaved DOCX only after approval and refuses a repeated destination even after deletion', async () => {
  const original = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-S', '-c', `import io,sys,zipfile
buf=io.BytesIO()
with zipfile.ZipFile(buf, 'w') as z:
    z.writestr('[Content_Types].xml','<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr('_rels/.rels','<Relationships><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p></w:body></w:document>')
sys.stdout.buffer.write(buf.getvalue())`]);
  writeFileSync(join(home, 'original.docx'), original);
  const plans = ['a.docx', 'b.docx'].map(to => ({
    path: 'original.docx', to, baseDigest: digest(original), scope: 'body', lockTitle: true,
    changes: [{ paragraph: 1, before: 'Before', after: 'Updated ' + to, basis: 'quote' }],
  }));
  const batch = (items: typeof plans, partial = false): Step[] => [
    call('preview_document_revision', { items }),
    () => {
      const preview = payloads.at(-1).messages.findLast((m: any) => m.role === 'tool');
      const { results } = JSON.parse(preview.content);
      expect(results.map((r: any) => r.status)).toEqual(items.map(() => 'preview'));
      return call('save_document_revision', { items: items.map((item, i) => ({
        ...item, previewId: partial && i === 1 ? 'expired' : results[i].previewId,
      })) })();
    },
  ];
  const a = join(home, 'a.docx'), b = join(home, 'b.docx');
  const first = await run('Create two DOCX files', batch(plans, true));
  expect(approvals).toBe(1);
  const saved = readFileSync(a);
  expect(existsSync(b)).toBe(false);
  expect((await savedResults(first.finalMessageId))[1].deliveryEffect.documents).toMatchObject([
    { target: digest(a), status: 'saved', revision: digest(saved) }, { target: digest(b), status: 'skipped' },
  ]);
  const next = await run('继续', [...batch(plans.slice(1)), call('display_file', { path: b })]);
  expect(approvals).toBe(2);
  expect(readFileSync(a)).toEqual(saved);
  expect(next.evidence[0].artifact).toMatchObject({ source: 'written_file', sha256: digest(readFileSync(b)), producerCallId: 'call-2' });
  rmSync(a);
  const duplicate = await run('继续', batch([{ ...plans[0], to: './a.docx' }]));
  expect((await savedResults(duplicate.finalMessageId))[1].metadata.notStarted).toBe('progress');
  expect(existsSync(a)).toBe(false);
  expect(readFileSync(join(home, 'original.docx'))).toEqual(original);
});
