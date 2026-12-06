/** 真家目录守卫的 PreToolUse 钩子入口(台架写进隔离 config.json,见 home-guard.mjs)。
 *  stdin = 引擎喂的 {tool_name, tool_input, cwd, run_id, session_id, …};argv[2] = base64 的 {protect, allow, home, log}。
 *  拒:stdout 回 {"decision":"block"},引擎把这次调用换成 "Blocked by a PreToolUse hook…",工具不跑。
 *  钩子在引擎里失败是放行的,所以这里自己出错一律退出码 2(引擎按「拦下」处理)。每次判定记一行 JSONL。 */
import { appendFileSync } from 'node:fs';
import { decide } from './home-guard.mjs';

let cfg = null;
try { cfg = JSON.parse(Buffer.from(process.argv[2] || '', 'base64').toString('utf8')); } catch { /* 下面按出错处理 */ }
const log = (line) => { try { if (cfg?.log) appendFileSync(cfg.log, `${JSON.stringify({ t: Date.now(), ...line })}\n`); } catch { /* 记不下就让覆盖率核对去发现 */ } };
let raw = '';
try {
  if (!cfg || !Array.isArray(cfg.protect)) throw new Error('bad guard config');
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += chunk;
  const input = JSON.parse(raw || '{}');
  const r = decide(input, cfg);
  log({ run_id: input.run_id ?? null, session_id: input.session_id ?? null, tool: input.tool_name ?? null, decision: r.deny ? 'deny' : 'allow',
    hits: r.hits, cwd: input.cwd ?? null, n: r.paths.length, paths: r.paths.slice(0, 12) });
  if (r.deny) {
    process.stdout.write(JSON.stringify({ decision: 'block', reason: `Test harness guard: ${input.tool_name} touches ${r.hits[0].path}, which is outside this test's home and working folder. Not run.` }));
  }
  process.exit(0);
} catch (e) {
  let input = {};
  try { input = JSON.parse(raw || '{}'); } catch { /* 原样记 */ }
  log({ run_id: input.run_id ?? null, session_id: input.session_id ?? null, tool: input.tool_name ?? null, decision: 'error', error: String(e?.message || e) });
  process.stderr.write(`Test harness guard failed, so the call is blocked: ${e?.message || e}`);
  process.exit(2);
}
