/** 在线库切换期间起的命令移交进后台后,写入被拒的解释不丢(前台那份在 hostExec,后台经 read_process_output)。真 sandbox-exec。 */
import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOST_TOOLS } from '../src/tools/hostExec.js';
import { hostProcessProvider } from '../src/tools/builtin/hostProcess.js';
import { disposeAllProcesses, listProcesses } from '../src/tools/processRegistry.js';
import { vaultCutoverShellMessage } from '../src/core/amadeusWorkProtocol.js';

const state = vi.hoisted(() => ({ roots: [] as string[], done: vi.fn() }));
vi.mock('../src/services/amadeusWorkLifecycle.js', () => ({
  amadeusWorkLifecycle: () => ({ commandRoots: () => state.roots, trackCommand: () => state.done }),
}));
let dir = '';
afterEach(() => { disposeAllProcesses(); if (dir) rmSync(dir, { recursive: true, force: true }); });

it.skipIf(process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'))('到时限移交后,被只读副本挡下的写入仍带解释,命令登记到真正结束才撤', async () => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'tangu-timeout-cutover-')));
  const root = path.join(dir, 'Work');
  mkdirSync(root);
  state.roots = [root];
  const ctx: any = {
    cwd: dir, sessionId: 'SC', userId: 'u', appId: 'a', runId: 'RC', toolCallId: 'cc',
    steerHandoff: { allowed: () => true, pending: () => false, claim: () => {}, onSteer: () => () => {} },
  };
  const out = String(await HOST_TOOLS.run_bash.execute({ command: 'sleep 1; echo x > Work/a.md', timeout_ms: 300 }, ctx));
  expect(out).toContain('Still running:');
  const [p] = listProcesses('SC');
  expect(p.cutover).toBe(true);
  expect(state.done).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(p.handoff?.closed).toBe(true), { timeout: 5000 });
  expect(state.done).toHaveBeenCalledTimes(1);
  expect(p.exitCode).not.toBe(0);
  const read = hostProcessProvider.tools().find((t) => t.name === 'read_process_output')!;
  expect(String(await read.execute({ process_id: p.id }, ctx))).toContain(vaultCutoverShellMessage(false));
});
