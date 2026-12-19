/** 私聊收尾两道闸的判定(services/dmTurnGates.ts):插话后被跳过的动作没重做才催;文件卡兜底挑像成品的、去重、限量。 */
import { describe, it, expect } from 'vitest';
import { NOT_STARTED } from '../tools/registry.js';
import { dmSteerResumeNotice, fallbackCardPaths, fileWritesOf, finishedChildIds, steerLeftovers, steeredSkips } from './dmTurnGates.js';

const call = (id: string, name: string, args: Record<string, unknown> = {}) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }) as any;
const res = (id: string, content: string, isError = false) => ({ tool_call_id: id, content, isError });

describe('插话后接着做', () => {
  it('只认结果是「插话跳过」的调用', () => {
    const calls = [call('a', 'read_file', { path: 'x.txt' }), call('b', 'write_file', { path: '缺发票.md', content: '…' })];
    expect(steeredSkips(calls, [res('a', 'ok'), res('b', NOT_STARTED.steered)])).toEqual([{ name: 'write_file', target: '缺发票.md' }]);
  });
  it('被跳过的写文件之后重做成功了 = 不催;重做失败 / 没重做 = 催', () => {
    const skipped = [{ name: 'write_file', target: '缺发票.md' }];
    expect(steerLeftovers(skipped, [call('c', 'write_file')], [res('c', 'Wrote 3 lines')])).toBeNull();
    expect(steerLeftovers(skipped, [call('c', 'write_file')], [res('c', 'Error: denied', true)])).toEqual(skipped);
    expect(steerLeftovers(skipped, [], [])).toEqual(skipped);
  });
  it('插话时没有被跳过的动作:插话后一个工具都没调才催(空列表),调过就不催', () => {
    expect(steerLeftovers([], [], [])).toEqual([]);
    expect(steerLeftovers([], [call('d', 'write_file')], [res('d', 'ok')])).toBeNull();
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
    expect(fileWritesOf(calls, [res('a', 'Wrote'), res('b', 'Error: no', true), res('c', 'ok')])).toEqual(['a.md']);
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
