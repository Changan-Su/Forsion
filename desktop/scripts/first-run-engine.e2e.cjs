/**
 * 全新安装、跳过首启引导:内置引擎照样要起来 —— 真 Electron × 真引擎,不预置任何桌面配置。
 *
 *   A  全新配置 → 点「跳过引导」→ 引擎 ready、输入框可用、主页是今日安排(不是「未能打开今日安排」+ 经典主页);
 *   B  之后才登录(auth.json 由别的入口写入,走主进程的账号变化链)→ 引擎带着账号重启后仍 ready、输入框仍可用;
 *   C  盘上只有 backendUrl、没有 mode(默认还是外部连接时保存过外部地址的老配置)→ 仍是外部连接,不起内置引擎。
 *
 * 用法:先构建 tangu-agent(npm run build)与 desktop(npm run build),再 node scripts/first-run-engine.e2e.cjs。
 * 只用临时目录;云端指向本机关着的端口,不出网。截图和失败现场写进 OUT(缺省系统临时目录)。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')

const ROOT = path.join(__dirname, '..')
const OUT = process.env.OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'first-run-engine-out-'))
fs.mkdirSync(OUT, { recursive: true })
let fails = 0
const check = (name, ok, detail) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`) }

async function until(fn, ms) {
  const end = Date.now() + ms
  let last
  do { last = await fn().catch(() => undefined); if (last) return last; await new Promise((r) => setTimeout(r, 250)) } while (Date.now() < end)
  return last
}

async function session(name, seed, run) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `first-run-${name}-`))
  const home = path.join(base, 'home')
  fs.mkdirSync(home, { recursive: true })
  if (seed) for (const dir of ['ud', 'ud-dev']) {
    fs.mkdirSync(path.join(base, dir), { recursive: true })
    fs.writeFileSync(path.join(base, dir, 'tangu-desktop-config.json'), JSON.stringify(seed))
  }
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${path.join(base, 'ud')}`],
    // 启动库缺省声明外部连接;这里要的正是「什么都没声明」
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: '', TANGU_CLOUD_URL: 'http://127.0.0.1:9' },
  })
  try {
    const win = await app.firstWindow()
    await win.waitForSelector('.ob-skip', { timeout: 60_000 })
    await win.locator('.ob-skip').click()
    await win.waitForSelector('.ob-flow', { state: 'detached' })
    await run(win, home)
  } catch (e) {
    check(`${name}: 跑完`, false, String(e && e.message || e).split('\n')[0])
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 })
  }
}

const look = (win) => win.evaluate(async () => {
  const c = await window.tangu.getConfig()
  const box = document.querySelector('.t2c-ta')
  const text = document.body.innerText
  return {
    mode: c.mode, engine: c.backendState?.state, signedIn: !!(await window.tangu.authStatus())?.loggedIn,
    placeholder: box?.placeholder || '',
    composer: box ? (box.disabled ? 'disabled' : 'enabled') : 'none',
    failed: /未能打开今日安排|Could not open the daily planner/.test(text),
    external: /外部引擎|External engine/.test(text),
  }
})
const shot = (win, name) => win.screenshot({ path: path.join(OUT, `${name}.png`) }).catch(() => {})
const planner = (home) => {
  const hits = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p) } else if (e.name.endsWith('.dashboard.md')) hits.push(e.name) } }
  try { walk(home) } catch { /* 目录还没建 */ }
  return hits
}

;(async () => {
  // 两个场景各用各的临时目录,互不依赖,同时跑
  const fresh = session('fresh', null, async (win, home) => {
    await until(async () => { const s = await look(win); return s.engine === 'ready' && planner(home).length > 0 }, 30_000)
    let s = await look(win)
    await shot(win, 'A-skipped')
    check('A 跳过引导后内置引擎就绪', s.engine === 'ready', JSON.stringify(s))
    check('A 不标「外部引擎」', !s.external)
    check('A 主页是今日安排(不是带输入框的经典主页),没有失败提示', !s.failed && s.composer === 'none' && planner(home).length > 0, planner(home).join(','))
    // 今日安排上没有输入框,点「问 Agent」进对话
    if (s.composer === 'none') await win.getByRole('button', { name: /Ask Agent|问 ?Agent/ }).first().click()
    await until(async () => (await look(win)).composer === 'enabled', 15_000)
    s = await look(win)
    await shot(win, 'A-chat')
    check('A 对话输入框可用', s.composer === 'enabled', JSON.stringify(s))

    // 登录后引擎带着账号重启,进程号随之换掉;等它换了再看,免得看到的还是重启前的 ready。
    // 先写 cloudUrl(桌面登录也写):没有 config.json 时引擎会把 auth.json 当旧配置迁走
    const pid = () => win.evaluate(async () => (await window.tangu.backendStatus()).pid)
    const before = await pid()
    await win.evaluate(() => window.tangu.setConfig({ cloudUrl: 'http://127.0.0.1:9' }))
    fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ token: 'e2e-token', cloudUrl: 'http://127.0.0.1:9' }), { mode: 0o600 })
    const restarted = await until(async () => { const x = await look(win); const now = await pid(); return !!now && now !== before && x.signedIn && x.engine === 'ready' && x.composer === 'enabled' }, 30_000)
    s = await look(win)
    await shot(win, 'B-signed-in')
    check('B 之后登录:引擎带账号重启后就绪、输入框可用', !!restarted && s.signedIn && s.engine === 'ready' && s.composer === 'enabled', JSON.stringify(s))
  })
  const saved = session('saved-url', { backendUrl: 'http://127.0.0.1:9' }, async (win) => {
    await new Promise((r) => setTimeout(r, 6000))
    const s = await look(win)
    await shot(win, 'C-saved-url')
    check('C 保存过外部地址的老配置仍是外部连接,不起内置引擎', s.mode === 'external' && s.engine !== 'ready' && s.engine !== 'starting', JSON.stringify(s))
  })
  await Promise.all([fresh, saved])
  console.log(`截图:${OUT}`)
  console.log(fails ? `${fails} FAIL` : 'ALL PASS')
  process.exit(fails ? 1 : 0)
})()
