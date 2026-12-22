/** 私聊收尾两道闸的判定(services/dmTurnGates.ts):插话后被跳过的动作没重做才催;文件卡兜底挑像成品的、去重、限量。 */
import { describe, it, expect } from 'vitest';
import { NOT_STARTED } from '../tools/registry.js';
import { dmSteerResumeNotice, fallbackCardPaths, fileWritesOf, finishedChildIds, settleSkipped, steerLeftovers, steeredSkips } from './dmTurnGates.js';

const call = (id: string, name: string, args: Record<string, unknown> = {}) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }) as any;
const res = (id: string, content: string, isError = false) => ({ tool_call_id: id, content, isError });

describe('插话后接着做', () => {
  it('只认结果是「插话跳过」的调用', () => {
    const calls = [call('a', 'read_file', { path: 'x.txt' }), call('b', 'write_file', { path: '缺发票.md', content: '…' })];
    expect(steeredSkips(calls, [res('a', 'ok'), res('b', NOT_STARTED.steered)])).toEqual([{ name: 'write_file', target: '缺发票.md' }]);
  });
  it('重做一对一核销:同工具同目标才算;失败、挂起、别的文件都不算', () => {
    const skipped = [{ name: 'write_file', target: 'summary.md' }, { name: 'write_file', target: 'appendix.md' }];
    expect(settleSkipped(skipped, [call('c', 'write_file', { path: 'summary.md' })], [res('c', 'Wrote')])).toEqual([skipped[1]]);
    expect(settleSkipped(skipped, [call('c', 'write_file', { path: 'other.md' })], [res('c', 'Wrote')])).toEqual(skipped);
    expect(settleSkipped(skipped, [call('c', 'write_file', { path: 'summary.md' })], [res('c', 'Error: denied', true)])).toEqual(skipped);
    expect(settleSkipped(skipped, [call('c', 'write_file', { path: 'summary.md' })], [{ tool_call_id: 'c', content: 'waiting', parked: true }])).toEqual(skipped);
  });
  it('收尾:还欠着就催;插话时没跳过、之后一个工具都没调也催;调过就不催', () => {
    expect(steerLeftovers({ left: [{ name: 'write_file' }], hadSkips: true, callsSince: 3 })).toEqual([{ name: 'write_file' }]);
    expect(steerLeftovers({ left: [], hadSkips: true, callsSince: 1 })).toBeNull();
    expect(steerLeftovers({ left: [], hadSkips: false, callsSince: 0 })).toEqual([]);
    expect(steerLeftovers({ left: [], hadSkips: false, callsSince: 2 })).toBeNull();
  });
  it('补催的话:列出没做的动作,允许叫停后空回', () => {
    const n = dmSteerResumeNotice([{ name: 'write_file', target: '缺发票.md' }]);
    expect(n).toContain('write_file (缺发票.md)');
    expect(n).toContain('empty reply');
    expect(n).toContain('Never say something is done');
    expect(dmSteerResumeNotice([])).toContain('have not done anything more');
  });
});

describe('文件卡兜底', () => {
  it('只收成功的 write_file', () => {
    const calls = [call('a', 'write_file', { path: 'a.md' }), call('b', 'write_file', { path: 'b.md' }), call('c', 'run_bash', { command: 'x' }), call('d', 'write_file', { path: 'd.md' })];
    expect(fileWritesOf(calls, [res('a', 'Wrote'), res('b', 'Error: no', true), res('c', 'ok'), { tool_call_id: 'd', content: 'waiting', parked: true }])).toEqual(['a.md']);
  });
  it('解析成绝对路径、脚本日志不挂、同一路径只算一次、最多 3 份取最后写的', () => {
    const w = [
      { path: 'a.md', cwd: '/w' }, { path: 'tool.py', cwd: '/w' }, { path: '/w/a.md' }, { path: 'b.xlsx', cwd: '/w' },
      { path: 'run.log', cwd: '/w' }, { path: 'c.csv', cwd: '/w' }, { path: 'd.docx', cwd: '/w' },
    ];
    expect(fallbackCardPaths(w)).toEqual(['/w/b.xlsx', '/w/c.csv', '/w/d.docx']);
    expect(fallbackCardPaths([{ path: 'a.md', cwd: '/w' }, { path: '/w/a.md' }])).toEqual(['/w/a.md']);
  });
  it('回报里只取做完的子会话', () => {
    const r = '<child_sessions_update>\n<child id="k1" title="报销" status="finished">好了</child>\n<child id="k2" title="x" status="failed">…</child>\n</child_sessions_update>';
    expect(finishedChildIds(r)).toEqual(['k1']);
  });
});

describe('主对话只派活时', () => {
  const mk = (name: string, args: unknown, id: string) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }) as any;
  it('没派出去的那件认标题:插话另派了一件,抵不掉它', () => {
    const left = steeredSkips([mk('start_session', { title: '画图', message: 'm' }, 'a')], [{ tool_call_id: 'a', content: NOT_STARTED.steered, isError: true }] as any);
    expect(left).toEqual([{ name: 'start_session', target: '画图' }]);
    const ok = (id: string) => [{ tool_call_id: id, content: 'Started background task' }] as any;
    expect(settleSkipped(left, [mk('start_session', { title: '查资料' }, 'b')], ok('b'))).toEqual(left);
    expect(settleSkipped(left, [mk('start_session', { title: '画图' }, 'c')], ok('c'))).toEqual([]);
    expect(dmSteerResumeNotice(left, true)).toContain('starting its background task');
    expect(dmSteerResumeNotice(left)).not.toContain('starting its background task');
  });
  it('后台任务改过的已有文件也算写过(edits);缺省仍只认 write_file', () => {
    const calls = [mk('edit_file', { path: 'a.html' }, '1'), mk('apply_patch', { patch: '*** Begin Patch\n*** Update File: b.html\n@@\n-x\n+y\n*** End Patch' }, '2'), mk('write_file', { path: 'c.md' }, '3')];
    const results = ['1', '2', '3'].map((id) => ({ tool_call_id: id, content: 'ok' })) as any;
    expect(fileWritesOf(calls, results, true)).toEqual(['a.html', 'b.html', 'c.md']);
    expect(fileWritesOf(calls, results)).toEqual(['c.md']);
  });
  it('补丁里改了名的文件算新路径', () => {
    const calls = [mk('apply_patch', { patch: '*** Begin Patch\n*** Update File: old.html\n*** Move to: new.html\n@@\n-x\n+y\n*** Update File: keep.md\n@@\n-x\n+y\n*** End Patch' }, '1')];
    expect(fileWritesOf(calls, [{ tool_call_id: '1', content: 'ok' }] as any, true)).toEqual(['new.html', 'keep.md']);
  });
});
