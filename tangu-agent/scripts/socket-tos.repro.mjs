/**
 * 复现「对端刚断开时 fetch 抛未捕获的 setTypeOfService EINVAL」,并核对 src/contracts/socketTos.ts 拦住了它。
 *   node scripts/socket-tos.repro.mjs            (用 ../desktop 里的 Electron;macOS 才会出现这个错误)
 * 对着一连上就 reset 的本机服务连发请求,四种组合各跑一个进程:Electron 主进程 / Electron 当 Node 跑(打包后的引擎用这种跑法),
 * 不装防护 / 装防护。进程里只跑本脚本,不加载应用;各入口有没有接上防护由 socketTos.test.ts 查。EINVAL 靠抢时机,出现次数每次不同:没碰上的组合记 not-hit,不算通过,退出码 2。
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REQUESTS = 4000
const MARK = 'TOS_RESULT '

async function child(guard) {
  // 先包一层数真正抛了几次,再装防护:这样能分清「拦住了」和「这次没碰上」
  let thrown = 0
  const original = Socket.prototype.setTypeOfService
  Socket.prototype.setTypeOfService = function (tos) {
    try { return original.call(this, tos) } catch (err) { if (err.code === 'EINVAL') thrown++; throw err }
  }
  if (guard) (await import('../src/contracts/socketTos.ts')).guardSocketTos(Socket.prototype)
  let uncaught = 0
  process.on('uncaughtException', (err) => { if (err.syscall === 'setTypeOfService') uncaught++; else { console.error(err); process.exit(1) } })
  const server = createServer()
  server.on('connection', (socket) => socket.resetAndDestroy())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let rejected = 0
  for (let i = 0; i < REQUESTS; i++) await fetch(`http://127.0.0.1:${server.address().port}/`).catch(() => { rejected++ })
  console.log(MARK + JSON.stringify({ node: process.versions.node, thrown, uncaught, rejected }))
  process.exit(0)
}

async function run(electron, asNode, guard) {
  const dir = mkdtempSync(join(tmpdir(), 'socket-tos-'))
  const env = { ...process.env, TOS_CHILD: guard ? 'guard' : 'bare' }
  if (asNode) env.ELECTRON_RUN_AS_NODE = '1'
  else delete env.ELECTRON_RUN_AS_NODE
  const proc = spawn(electron, [fileURLToPath(import.meta.url), ...(asNode ? [] : [`--user-data-dir=${dir}`])], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  const timer = setTimeout(() => proc.kill('SIGKILL'), 50_000)
  let out = ''
  proc.stdout.on('data', (chunk) => { out += chunk })
  const [code] = await once(proc, 'close')
  clearTimeout(timer)
  rmSync(dir, { recursive: true, force: true })
  const line = out.split('\n').find((l) => l.startsWith(MARK))
  const result = line ? JSON.parse(line.slice(MARK.length)) : { exit: code }
  const ok = !!line && result.rejected === REQUESTS && result.uncaught === (guard ? 0 : result.thrown)
  return { process: asNode ? 'as-node' : 'main', guard, ...result, verdict: !ok ? 'FAIL' : result.thrown ? 'ok' : 'not-hit' }
}

if (process.env.TOS_CHILD) {
  await child(process.env.TOS_CHILD === 'guard')
} else {
  const electron = createRequire(new URL('../../desktop/package.json', import.meta.url))('electron')
  const rows = await Promise.all([[false, false], [false, true], [true, false], [true, true]].map(([asNode, guard]) => run(electron, asNode, guard)))
  console.table(rows)
  process.exitCode = rows.some((r) => r.verdict === 'FAIL') ? 1 : rows.some((r) => r.verdict === 'not-hit') ? 2 : 0
}
