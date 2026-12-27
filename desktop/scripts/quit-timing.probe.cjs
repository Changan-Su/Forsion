/**
 * 关应用为什么慢:逐项记下 app.close() 期间谁先走、谁还在。先 npm run build,再 node scripts/quit-timing.probe.cjs [--kill-recorder]
 * --kill-recorder:close() 等满 8 秒后只结束本次运行新出现的录制助手(windows-bridge),看 close() 是否立刻返回。
 * 直接用 playwright-core 起应用,不经 lib/launch-electron.cjs,免得被它对管道的处理影响。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const playwright = require('playwright-core')
const { MAC_FLAGS } = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const run = (file, args) => new Promise((resolve) => execFile(file, args, { windowsHide: true, maxBuffer: 1e7 }, (_e, out) => resolve(String(out || ''))))
/** [{ pid, ppid, name, path }];只留 Electron / Forsion / cmd / 录制助手。 */
async function processes() {
  if (process.platform === 'win32') {
    const out = await run('powershell.exe', ['-NoProfile', '-Command', "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(electron|forsion|cmd|windows-bridge)' } | ForEach-Object { @{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; path = $_.ExecutablePath } })"])
    try { return JSON.parse(out) } catch { return [] }
  }
  return (await run('ps', ['-axo', 'pid=,ppid=,comm='])).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m && /electron/i.test(m[3])).map((m) => ({ pid: +m[1], ppid: +m[2], name: path.basename(m[3]), path: m[3] }))
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-quit-timing-'))
  const stub = await startStubEngine({ sessions: [], messages: [], models: [] })
  const before = new Set((await processes()).map((p) => p.pid))
  const app = await playwright._electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT, ...MAC_FLAGS], cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, FORSION_WORKSPACE_DIR: `${home}-workspace`, TANGU_BACKEND_URL: stub.url, FORSION_CLIP_ENTRANCE: '0', ...(process.platform === 'darwin' ? { TANGU_HARNESS_QUIET: '1' } : {}) } })
  await (await app.firstWindow()).waitForSelector('#root', { timeout: 30_000 })
  await sleep(8000) // 等双 Ctrl 手势的订阅把录制助手拉起来
  const child = app.process()
  const mainPid = await app.evaluate(() => process.pid)
  let t0 = Date.now()
  const mark = (what) => console.log(`${((Date.now() - t0) / 1000).toFixed(2).padStart(7)}s  ${what}`)
  const ours = (list) => list.filter((p) => !before.has(p.pid))
  const show = (list) => ours(list).map((p) => `${p.name}#${p.pid}<${p.ppid}${p.pid === mainPid ? '(主进程)' : ''}`).join(' ') || '(没有了)'
  mark(`子进程 pid=${child.pid},主进程 pid=${mainPid}(两者不同 = 中间隔着一层 cmd.exe)`)
  mark(`关之前:${show(await processes())}`)
  child.once('exit', (code) => mark(`child exit code=${code}`))
  child.once('close', () => mark('child close'))
  child.stdio.forEach((s, i) => s && s.once('close', () => mark(`管道 ${i} 关闭`)))
  app.context().once('close', () => mark('context close'))
  let done = false
  t0 = Date.now()
  const closing = app.close().then(() => { done = true; mark('app.close() 返回') })
  while (!done && Date.now() - t0 < 100_000) {
    const list = await processes()
    if (!done) mark(`还在:${show(list)}`)
    if (process.argv.includes('--kill-recorder') && Date.now() - t0 > 8000) {
      for (const p of ours(list).filter((x) => /^windows-bridge/i.test(x.name))) { mark(`结束录制助手 ${p.pid}`); try { process.kill(p.pid) } catch {} }
    }
    await Promise.race([closing, sleep(2000)])
  }
  await stub.close()
  process.exit(done ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
