/**
 * run_bash 到时限的三种去向:仍在跑且有资格 → 原进程移交进后台;没资格 → 整组停掉;命令早已退出、只是子进程占着输出 → 报真实退出码。
 * 走 executeTool,连同 isError / metadata 一起看(交付证据按 metadata 判,不看文字)。整条链见 agentLoopSteerHandoff.test.ts。
 */
import { afterEach, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { executeTool } from '../src/tools/registry.js';
import { createTanguProfile } from '../src/profiles/tangu.js';
import { disposeAllProcesses, listProcesses, processOutput, startBackgroundProcess } from '../src/tools/processRegistry.js';
import { scopeAmadeusWork } from '../src/tools/amadeusWorkContext.js';
import { endReasonOf, formatHandoffUpdate } from '../src/services/steerHandoff.js';
import { BACKGROUND_UPDATE_HEADERS, parseBackgroundUpdate } from '../src/contracts/approvalQueue.js';
import { messageEvidence } from '../src/services/compactionSources.js';
import { DeliveryTracker } from '../src/services/delivery.js';
import { clearRunSecretEnv, setRunSecretEnv } from '../src/sandbox/runSecretEnv.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 8000): Promise<void> => {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('condition not met'); await sleep(25); }
};
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
afterEach(() => disposeAllProcesses());

let seq = 0;
const context = (extra: Record<string, unknown> = {}, allowed = true): any => ({
  cwd: os.tmpdir(), profile: createTanguProfile({ sandboxMode: 'none' }), execMode: 'host', userId: 'u', appId: 'tangu',
  sessionId: `T${++seq}`, runId: `RT${seq}`, toolCallId: `ct${seq}`,
  steerHandoff: { allowed: () => allowed, pending: () => false, claim: () => { throw new Error('claimed a steer'); }, onSteer: () => () => {} },
  ...extra,
});
const bash = (command: string, ctx: any, timeout_ms?: number) => executeTool({
  id: ctx.toolCallId, type: 'function', function: { name: 'run_bash', arguments: JSON.stringify({ command, timeout_ms }) },
}, ctx);

describe.skipIf(process.platform === 'win32')('run_bash 到时限', () => {
  it('仍在跑 → 同一个进程移交进后台,结果写明没有结论,跑完后结局照常', async () => {
    const ctx = context();
    const r = await bash("echo \"pid:$$\"; sleep 1.2; echo late; exit 4", ctx, 400);
    expect(r).toMatchObject({ isError: false, metadata: { shellRunning: true } });
    expect(r.result).toMatch(/^stdout so far:\npid:\d+/);
    expect(r.result).toContain('Still running: this command reached its 400ms time limit');
    expect(r.result).toContain('no exit code');
    expect(r.result).not.toContain('exit_code:');
    expect(r.result).not.toContain('new message');
    const [p] = listProcesses(ctx.sessionId);
    expect(r.result).toContain(`background process ${p.id}`);
    expect(p).toMatchObject({ status: 'running', runId: ctx.runId, origin: 'local', handoff: { reason: 'timeout', toolCallId: ctx.toolCallId } });
    await until(() => !!p.handoff?.closed);
    expect(p.output.match(/pid:\d+/g)).toEqual([`pid:${p.pid}`]); // 没有重起
    expect(p.output).toContain('late');
    expect(p.exitCode).toBe(4);
    expect(endReasonOf(p)).toBe('finished');
    const update = formatHandoffUpdate([p]);
    expect(update).toContain(BACKGROUND_UPDATE_HEADERS.any);
    expect(update).toContain('exited with code 4');
    expect(parseBackgroundUpdate(update)).toMatchObject([{ status: 'finished', processId: p.id, exitCode: 4 }]);
    expect(messageEvidence({ role: 'user', content: update }).producer).toBe('background');
  });

  it('已落库的旧开头句仍认作后台结局行(字面量,不随常量变)', () => {
    const row = '<background_update>\nCommands that were moved to the background when the user sent a message have ended:\n\n[finished] process bg_1 (run_bash call c): npm test\nIt exited with code 0 after 5s in total.\n</background_update>';
    expect(messageEvidence({ role: 'user', content: row }).producer).toBe('background');
  });

  it('碰到在线工作副本的命令不带移交通道(它的改动要等命令结束才算数)', () => {
    const root = path.join(os.tmpdir(), 'amadeus-copy');
    const ctx = context({ cwd: root, amadeusVault: { managed: true, kind: 'online', protectedRoots: [] }, amadeusWork: { root } });
    const call: any = { id: 'c', type: 'function', function: { name: 'run_bash', arguments: '{"command":"true"}' } };
    expect(scopeAmadeusWork(call, ctx)).toMatchObject({ amadeusWorkAccess: true, steerHandoff: undefined });
  });

  it('移交后的命令在交付证据里是「未知」,不是已完成', async () => {
    const ctx = context();
    const tracker = new DeliveryTracker('run');
    tracker.request('Send it');
    tracker.review.result(await bash('sleep 5', ctx, 200), 'system');
    expect(tracker.review.assess({ checks: { action: true }, reply: 'Done.' })).toMatchObject({ effects: ['unknown'] });
  });

  it.each([
    ['没有移交通道(通道 / 无人值守 / 远程的 run)', { steerHandoff: undefined }, true],
    ['到时限那一刻已不许移交(中途被远端插话染色)', {}, false],
    ['子代理', { subAgentDepth: 1 }, true],
    ['PTC 只读程序', { ptcRead: true }, true],
    ['没有 toolCallId', { toolCallId: undefined }, true],
    ['查找类短时限', { shellProbeTimeoutMs: 300 }, true],
  ])('%s → 仍是整组停掉、记超时', async (_name, extra, allowed) => {
    const ctx = context(extra, allowed);
    const r = await bash('sleep 20 & echo "child:$!"; wait', { ...ctx, toolCallId: ctx.toolCallId }, 'shellProbeTimeoutMs' in extra ? undefined : 300);
    expect(r).toMatchObject({ isError: true, metadata: { shellTimedOut: true } });
    expect(r.result).toContain('timed out after 300ms; process group killed');
    expect(r.result.includes('Narrow this lookup')).toBe('shellProbeTimeoutMs' in extra);
    expect(listProcesses(ctx.sessionId)).toEqual([]);
    await until(() => !alive(Number(/child:(\d+)/.exec(r.result)![1])));
  });

  it('后台进程已到会话上限 → 不移交', async () => {
    const ctx = context();
    for (let i = 0; i < 10; i++) expect(typeof startBackgroundProcess(ctx.sessionId, 'sleep 20', ctx.cwd)).toBe('object');
    const r = await bash('sleep 20', ctx, 200);
    expect(r).toMatchObject({ isError: true, metadata: { shellTimedOut: true } });
    expect(listProcesses(ctx.sessionId)).toHaveLength(10);
  });

  it.each([[0], [3]])('命令已退出(%i)、子进程占着输出 → 报真实退出码和用时,清掉子进程,不移交也不记超时', async (code) => {
    const ctx = context();
    const r = await bash(`sleep 20 & echo "child:$!"; exit ${code}`, ctx, 1200);
    expect(r.isError).toBe(false);
    expect(r.metadata).toBeUndefined();
    const ran = r.result.match(new RegExp(`exit_code: ${code} \\| wall_time: ([\\d.]+)s\\n`));
    expect(Number(ran?.[1])).toBeLessThan(1);
    expect(r.result).not.toContain('timed out');
    expect(r.result).toContain('has since been stopped or has exited.');
    expect(listProcesses(ctx.sessionId)).toEqual([]);
    await until(() => !alive(Number(/child:(\d+)/.exec(r.result)![1])));
  });

  it('子进程脱离了进程组、清不掉 → 照样返回真实退出码,写明可能还在跑', async () => {
    const ctx = context();
    const escape = `${JSON.stringify(process.execPath)} -e "const c=require('child_process').spawn('sleep',['15'],{detached:true,stdio:'inherit'});console.log('child:'+c.pid);c.unref()"`;
    const r = await bash(escape, ctx, 4000);
    const pid = Number(/child:(\d+)/.exec(r.result)![1]);
    try {
      expect(r.result).toContain('exit_code: 0');
      expect(r.result).toContain('may still be running');
      expect(alive(pid)).toBe(true);
    } finally { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } }
  }, 15_000);

  it('秘密变量:移交结果扣下半截行,run 收尾清表后进程输出仍打码', async () => {
    const ctx = context();
    setRunSecretEnv(ctx.runId, { MY_TOKEN: 'sekrit-value-123456' });
    const r = await bash('printf "ok-line\\ntoken=%s" "${MY_TOKEN%??????????}"; sleep 1; printf "%s\\n" "${MY_TOKEN#?????????}"', ctx, 500);
    clearRunSecretEnv(ctx.runId);
    expect(r.result).toContain('ok-line');
    expect(r.result).not.toContain('sekrit-va');
    const [p] = listProcesses(ctx.sessionId);
    await until(() => !!p.handoff?.closed);
    expect(p.output).toContain('token=sekrit-value-123456');
    expect(processOutput(p)).toContain('token=[REDACTED:MY_TOKEN]');
  });
});
