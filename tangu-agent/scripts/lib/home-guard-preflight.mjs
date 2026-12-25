/** 真家目录守卫的预检子进程(home-guard.mjs preflightHomeGuard 起它;环境 = 台架给引擎的环境,所以读的是同一份隔离 config.json)。
 *  argv[2] = 引擎 dist 目录;argv[3] = base64 的 HookInput(受保护根里一个金丝雀路径的 read_file)。
 *  直接调引擎自己的派发入口 runHooks('PreToolUse', …):host-only 闸、读配置、信任核对、matcher、在本平台起钩子命令
 *  (macOS / Linux `/bin/sh -lc command`,Windows `cmd.exe /D /C commandWindows`)、超时、解析输出 —— 和工具调用时一模一样。
 *  stdout 一行 JSON:{block, blockReason, runs:[{key, status, failReason}], systemMessages}。 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [distDir, b64] = process.argv.slice(2);
const input = JSON.parse(Buffer.from(b64 || '', 'base64').toString('utf8'));
const { runHooks } = await import(pathToFileURL(join(distDir, 'hooks', 'runner.js')).href);
// 与 agentLoop.ts hookCtx 同形;hostSandbox 不给 → 引擎自己按 config.json 解析(和真跑时一样)
const v = await runHooks('PreToolUse', input, { execMode: 'host', profile: { capabilities: { hostExec: true } }, cwd: input.cwd, sessionId: input.session_id });
process.stdout.write(`${JSON.stringify({
  block: !!v.block, blockReason: v.blockReason ?? null,
  runs: (v.runs || []).map((r) => ({ key: r.key, status: r.status, failReason: r.failReason ?? null })),
  systemMessages: v.systemMessages || [],
})}\n`);
process.exit(0);
