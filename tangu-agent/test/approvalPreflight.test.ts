/**
 * 审批前校验(approvalArgs.invalidArgsMessage + capabilities.preflight):参数注定失败的调用不弹卡,错误直接回模型。
 * 钉的是:缺必填一次列全、宽松类型不误拒、同名多份取交集;插件 schema 在弹卡和改参重闸时校验。
 * 官方插件 preflight 才生效、preflight 抛错照常弹卡。
 * 负对照(实跑):注释掉 gateToolCall 里「审批前校验」那段 → gate 用例里「缺参」「官方 preflight」两条红。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = vi.hoisted(() => ({
  publish: vi.fn(async (..._a: any[]) => 1),
}));
vi.mock('../src/services/eventBus.js', async (orig) => ({ ...(await orig<any>()), publish: state.publish }));
vi.mock('../src/hooks/index.js', () => ({ runHooks: vi.fn(async () => ({})) }));

import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { gateToolCall, resolveApproval } from '../src/services/approvals.js';
import { invalidArgsMessage } from '../src/services/approvalArgs.js';
import { declaredToolSchemas, registerToolProvider, unregisterToolProvider } from '../src/tools/toolRegistry.js';
import '../src/tools/registry.js';
import type { ToolCall } from '../src/core/types.js';

const schema = (properties: Record<string, any>, required: string[] = []) => ({ type: 'object', properties, required });

describe('invalidArgsMessage(纯函数)', () => {
  const s = schema({ name: { type: 'string' }, version: { type: 'string' }, tags: { type: 'array' }, count: { type: 'integer' }, meta: { type: 'object' }, on: { type: 'boolean' } }, ['name', 'version']);

  it('缺必填一次列全,类型错一起报', () => {
    expect(invalidArgsMessage('publish_pkg', JSON.stringify({ tags: { a: 1 } }), [s])).toBe(
      'Error: Not run — invalid arguments for publish_pkg: missing required "name", "version"; "tags" should be an array (got object). Fix the arguments and call the tool again.',
    );
  });

  it('null / undefined 算缺,空串不算', () => {
    expect(invalidArgsMessage('t', JSON.stringify({ name: null, version: '' }), [s])).toContain('missing required "name"');
    expect(invalidArgsMessage('t', JSON.stringify({ name: null, version: '' }), [s])).not.toContain('"version"');
    expect(invalidArgsMessage('t', JSON.stringify({ name: '', version: '' }), [s])).toBeNull();
  });

  it('空参数按 {} 校验', () => {
    for (const raw of ['', '   ', undefined]) expect(invalidArgsMessage('t', raw, [s])).toContain('missing required "name", "version"');
  });

  it('坏 JSON / 非对象跳过', () => {
    expect(invalidArgsMessage('t', '{name:', [s])).toBeNull();
    expect(invalidArgsMessage('t', '[1,2]', [s])).toBeNull();
    expect(invalidArgsMessage('t', '"x"', [s])).toBeNull();
  });

  it('宽松类型不误拒', () => {
    const ok = (extra: Record<string, unknown>) => invalidArgsMessage('t', JSON.stringify({ name: 'a', version: '1', ...extra }), [s]);
    expect(ok({ count: '3' })).toBeNull(); // 数字串给 integer
    expect(ok({ tags: 'a,b' })).toBeNull(); // 逗号串给 array
    expect(ok({ tags: '["a"]' })).toBeNull();
    expect(ok({ tags: 3 })).toBeNull();
    expect(invalidArgsMessage('t', JSON.stringify({ name: 1, version: 2 }), [s])).toBeNull(); // 数字给 string
    expect(ok({ meta: '{"a":1}' })).toBeNull(); // JSON 对象串给 object
    expect(ok({ on: 'true' })).toBeNull();
    expect(ok({ meta: null, tags: null })).toBeNull(); // 非必填给 null 不报
  });

  it('明显错的拒', () => {
    const bad = (extra: Record<string, unknown>) => invalidArgsMessage('t', JSON.stringify({ name: 'a', version: '1', ...extra }), [s]);
    expect(bad({ meta: [1] })).toContain('"meta" should be an object (got array)');
    expect(bad({ meta: 'not json' })).toContain('"meta" should be an object (got string)');
    expect(bad({ meta: 5 })).toContain('(got number)');
    expect(bad({ tags: true })).toContain('"tags" should be an array (got boolean)');
    expect(bad({ count: [1] })).toContain('"count" should be an integer (got array)');
    expect(bad({ on: { x: 1 } })).toContain('"on" should be a boolean (got object)');
    expect(invalidArgsMessage('t', JSON.stringify({ name: { x: 1 }, version: '1' }), [s])).toContain('"name" should be a string (got object)');
  });

  it('type 数组 / anyOf 跳过类型检查', () => {
    const loose = schema({ v: { type: ['string', 'array'] }, w: { anyOf: [{ type: 'string' }] } });
    expect(invalidArgsMessage('t', JSON.stringify({ v: { a: 1 }, w: { a: 1 } }), [loose])).toBeNull();
  });

  it('同名多份:required 取交集,类型各份一致才查', () => {
    const a = schema({ path: { type: 'string' }, mode: { type: 'string' } }, ['path', 'mode']);
    const b = schema({ path: { type: 'string' }, mode: { type: 'integer' } }, ['path']);
    expect(invalidArgsMessage('t', '{}', [a, b])).toBe('Error: Not run — invalid arguments for t: missing required "path". Fix the arguments and call the tool again.');
    expect(invalidArgsMessage('t', JSON.stringify({ path: 'x', mode: [1] }), [a, b])).toBeNull(); // mode 两份 type 不一致 → 不查
    expect(invalidArgsMessage('t', JSON.stringify({ path: 'x' }), null)).toBeNull();
  });
});

const profile = createTanguProfile({ sandboxMode: 'none' });
const pkgParams = schema({ name: { type: 'string' }, version: { type: 'string' } }, ['name', 'version']);
const tool = (name: string, extra: Record<string, any> = {}) => ({
  name, capabilities: { approval: 'command', ...extra },
  definition: { type: 'function' as const, function: { name, description: name, parameters: pkgParams } },
  execute: async () => 'ok',
});
const call = (name: string, args: Record<string, unknown> | string = {}): ToolCall =>
  ({ id: 'c1', type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }) as ToolCall;

let home: string;
let seq = 0;
async function gate(c: ToolCall, ctx: Record<string, any>, editedOnCard = false): Promise<{ asked: boolean; decision: any }> {
  const runId = `P${++seq}`;
  const ac = new AbortController();
  const before = state.publish.mock.calls.length;
  const p = gateToolCall(runId, c, { sessionId: 'S', execMode: 'host', profile, ...ctx } as any, ac.signal, editedOnCard);
  const settled = await Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 150))]);
  const request = state.publish.mock.calls.slice(before).find((x: any[]) => x[0] === runId && x[1] === 'approval_request')?.[2];
  if (!settled) {
    if (request) resolveApproval(request.approvalId, { action: 'reject' }, runId);
    ac.abort();
  }
  return { asked: !!request, decision: await p };
}

const OFFICIAL = 'test:preflight-official';
const THIRD = 'test:preflight-third';
const PLAIN = 'test:preflight-plain';

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'tangu-approval-preflight-'));
  process.env.TANGU_HOME = home;
  configureTangu({ host: {} as any, brain: {} as any, billing: {} as any, profile, state: { getAgentConfig: async () => null } as any } as any);
  registerToolProvider({ id: PLAIN, origin: 'plugin', tools: () => [tool('pf_publish')] } as any);
  registerToolProvider({
    id: OFFICIAL, origin: 'plugin', official: true,
    tools: () => [
      tool('pf_official', { preflight: (a: any) => (a.name === 'taken' ? 'Name "taken" already exists.' : null) }),
      tool('pf_throws', { preflight: () => { throw new Error('boom'); } }),
    ],
  } as any);
  registerToolProvider({ id: THIRD, origin: 'plugin', tools: () => [tool('pf_third', { preflight: () => 'Error: nope' })] } as any);
});
afterAll(() => {
  for (const id of [PLAIN, OFFICIAL, THIRD]) unregisterToolProvider(id);
  delete process.env.TANGU_HOME;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('gateToolCall 审批前校验', () => {
  it('要弹卡的插件调用缺必填 → 直接拒(invalidArgs),不发审批事件', async () => {
    const r = await gate(call('pf_publish', { name: 'a' }), { approvalMode: 'readonly' });
    expect(r.asked).toBe(false);
    expect(r.decision).toEqual({
      action: 'reject', invalidArgs: true,
      rejectReason: 'Error: Not run — invalid arguments for pf_publish: missing required "version". Fix the arguments and call the tool again.',
    });
    const ok = await gate(call('pf_publish', { name: 'a', version: '1' }), { approvalMode: 'readonly' });
    expect(ok.asked).toBe(true);
  });

  it('内置 edit_file 省略 new_string 时仍弹审批卡', async () => {
    const r = await gate(call('edit_file', { path: 'notes.txt', old_string: 'remove me' }), { approvalMode: 'readonly', cwd: home });
    expect(r.asked).toBe(true);
    expect(r.decision.invalidArgs).toBeUndefined();
  });

  it('同名工具有应用 provider 时跳过 schema 校验', async () => {
    const app = {
      ...profile,
      toolLoadout: { ...profile.toolLoadout, providers: [{ id: 'app:publish', tools: () => [tool('pf_publish')] }] },
    };
    const r = await gate(call('pf_publish', { name: 'a' }), { approvalMode: 'readonly', profile: app });
    expect(r.asked).toBe(true);
    expect(r.decision.invalidArgs).toBeUndefined();
  });

  it('官方插件 preflight 回串 → 不弹卡,补 Error: 前缀;回 null 照常弹卡', async () => {
    const r = await gate(call('pf_official', { name: 'taken', version: '1' }), { approvalMode: 'readonly' });
    expect(r.asked).toBe(false);
    expect(r.decision).toEqual({ action: 'reject', invalidArgs: true, rejectReason: 'Error: Name "taken" already exists.' });
    expect((await gate(call('pf_official', { name: 'fresh', version: '1' }), { approvalMode: 'readonly' })).asked).toBe(true);
  });

  it('preflight 抛错 → 当作通过,照常弹卡', async () => {
    const r = await gate(call('pf_throws', { name: 'a', version: '1' }), { approvalMode: 'readonly' });
    expect(r.asked).toBe(true);
    expect(r.decision.invalidArgs).toBeUndefined();
  });

  it('审批卡改参后的重闸仍拒绝 preflight 错误', async () => {
    const r = await gate(call('pf_official', { name: 'taken', version: '1' }), { approvalMode: 'readonly' }, true);
    expect(r.asked).toBe(false);
    expect(r.decision).toEqual({ action: 'reject', invalidArgs: true, rejectReason: 'Error: Name "taken" already exists.' });
  });

  it('第三方插件的 preflight 被忽略', async () => {
    const r = await gate(call('pf_third', { name: 'a', version: '1' }), { approvalMode: 'readonly' });
    expect(r.asked).toBe(true);
    expect(r.decision.invalidArgs).toBeUndefined();
  });

  it('同名工具有一份来自第三方 → 官方那份的 preflight 也不认', async () => {
    const SHADOW = 'test:preflight-shadow';
    registerToolProvider({ id: SHADOW, origin: 'plugin', tools: () => [tool('pf_official')] } as any);
    try {
      const r = await gate(call('pf_official', { name: 'taken', version: '1' }), { approvalMode: 'readonly' });
      expect(r.asked).toBe(true);
      expect(r.decision.invalidArgs).toBeUndefined();
    } finally { unregisterToolProvider(SHADOW); }
  });

  it('带 definitionFor 的工具跳过 schema 校验', () => {
    const DYN = 'test:preflight-dyn';
    registerToolProvider({ id: DYN, origin: 'plugin', tools: () => [{ ...tool('pf_dynamic'), definitionFor: () => tool('pf_dynamic').definition }] } as any);
    try { expect(declaredToolSchemas('pf_dynamic', profile)).toBeNull(); } finally { unregisterToolProvider(DYN); }
    expect(declaredToolSchemas('pf_publish', profile)).toEqual([pkgParams]);
  });

  it('坏 JSON 参数跳过校验(照常弹卡)', async () => {
    expect((await gate(call('pf_publish', '{name:'), { approvalMode: 'readonly' })).asked).toBe(true);
  });

  it('免审批的插件调用仍跳过校验', async () => {
    const r = await gate(call('pf_publish', { name: 'a' }), { approvalMode: 'full-auto' });
    expect(r.asked).toBe(false);
    expect(r.decision.action).toBe('approve');
  });
});
