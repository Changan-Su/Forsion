/**
 * 进主页不留白(真 Electron,构建产物,先 npm run build):每帧采样主页区域画的是什么,记下状态变化的时刻、长任务、掉帧。
 * 用法:npm run check:homeenter   (默认测本检出;DESKTOP=<desktop 目录> 可指向别的检出)
 * 前提:同一检出的引擎已构建(tangu-agent 里 npm ci && npm run build),否则托管引擎起不来(状态 crashed),夹具那条就过不了。
 *
 * 夹具:临时 HOME 里放一份中性的 Dashboard 主页文件 + 本机默认项(没登录不会自动建),托管模式起本机引擎。
 * 场景与判据(任何一条不过 = 退出码 1):
 *   A  渲染层重载(引擎已起):开屏撤掉后,主区不出现「homeWs 在、grid / 占位 / 经典主页都不在」的帧(下称空帧)
 *   B  从 Tangu 切回主页 ×3:点主页后无空帧
 *   D  主页文件请求人为 +300ms,先确认当前是 Dashboard 主页(grid 在),再切回主页 ×2:无空帧
 *   C1 冷启动(先删掉本机缓存):无空帧(引擎没好时画占位),grid 出现后不再消失
 *   C2 冷启动(已有缓存):无空帧,grid 在引擎 ready 之前就在,grid 出现后不再消失,对账前后 scope 不变
 *   C3 关着时在盘上改了主页文件(少一张卡)再冷启动:无空帧、grid 不丢,读到后以文件为准(卡片 5 → 4)
 * 截图:C1 引擎未就绪时、C2 引擎未就绪时(缓存画面)、C2 稳定后,存在产物目录。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const ROOT = process.env.DESKTOP ? path.resolve(process.env.DESKTOP) : path.join(__dirname, '..')
const electron = require(path.join(ROOT, 'scripts/lib/launch-electron.cjs'))
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-hometimeline-')))
const home = path.join(T, 'forsion', 'tangu')
const UD = path.join(T, 'userdata')
const WS = path.join(T, 'workspace-root')
fs.mkdirSync(home, { recursive: true })
// 托管模式:只有本机托管引擎才有 human/ 主页文件那组接口
for (const dir of [UD, UD + '-dev']) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', cloudUrl: 'http://127.0.0.1:9', sandbox: 'none', browserEnabled: false, unitHostEnabled: false })) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 中性夹具:内置「今日安排」模板的产物(页 ID 固定)
const FIXTURE_NAME = 'Timeline.dashboard.md'
const FIXTURE = `---
amadeus_page: pg_timeline01
amadeus_schema: amadeus.page/3
amadeus_layout: {"type":"stack","children":[{"type":"row","id":"row_1","columns":[{"id":"col_1","width":1,"children":[{"ref":"welcome"},{"ref":"resume"},{"ref":"week"},{"ref":"tasks"},{"ref":"recent"}]}]}]}
dashboard3:
  recent: [ 4, 12, 2 ]
  resume: [ 1, 6, 2 ]
  tasks: [ 3, 6, 2 ]
  week: [ 2, 6, 2 ]
  welcome: [ 0, 12, 2 ]
---

<!-- a welcome -->

\`\`\`view
type: home-welcome
\`\`\`

<!-- a resume -->

\`\`\`view
type: home-resume
\`\`\`

<!-- a week -->

\`\`\`view
type: home-week
\`\`\`

<!-- a tasks -->

\`\`\`view
type: home-tasks
\`\`\`

<!-- a recent -->

\`\`\`view
type: home-recent
\`\`\`
`

const SAMPLER = () => {
  if (window.__ht) return
  const ht = (window.__ht = { log: [], long: [], gaps: [], t0: performance.now() })
  const vis = (sel) => [...document.querySelectorAll(sel)].some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
  const state = () => {
    const content = document.querySelector('.home-content')
    const splash = vis('#tangu-splash, [class*="splash" i], [class*="startup-" i]')
    const ws = vis('.home-workspace')
    const grid = vis('.home-grid')
    const ph = vis('.home-skeleton')
    const classic = vis('.hp-root')
    const alert = !!content?.querySelector('[role=alert]')
    return [
      splash ? 'SPLASH' : '-',
      vis('.wb-dockview, .dv-groupview') ? 'shell' : '-',
      ws ? 'homeWs' : '-',
      ph ? 'PH' : '-',
      classic ? 'classicHome' : '-',
      grid ? 'grid' : '-',
      'cards=' + document.querySelectorAll('.dash3-card').length,
      'txt=' + (content ? (content.textContent || '').length : -1),
      'scope=' + (document.querySelector('.home-grid')?.getAttribute('data-home-scope') || '-'),
      !splash && ws && !grid && !ph && !classic && !alert ? 'BLANK' : '',
    ].join(' ').trim()
  }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) ht.long.push([Math.round(e.startTime), Math.round(e.duration)]) }).observe({ entryTypes: ['longtask'] }) } catch {}
  const hook = () => { try { window.tangu.onBackendStatus((st) => ht.log.push([Math.round(performance.now()), '[引擎状态] ' + st.state])); return true } catch { return false } }
  if (!hook()) setTimeout(hook, 0)
  let last = '', prev = performance.now()
  const tick = () => {
    const now = performance.now()
    if (now - prev > 50) ht.gaps.push([Math.round(prev), Math.round(now - prev)])
    prev = now
    const s = state()
    if (s !== last) { ht.log.push([Math.round(now), s]); last = s }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

const results = []
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`) }

const dump = async (win, title, from = 0) => {
  const d = await win.evaluate(() => ({ ...window.__ht, now: performance.now() }))
  console.log(`\n=== ${title}  (相对起点 ${Math.round(from)}ms)`)
  const origin = await win.evaluate(() => performance.timeOrigin)
  const rows = [...d.log, ...(win.__net || []).map(([at, s]) => [Math.round(at - origin), s])].filter(([t]) => t >= from).sort((a, b) => a[0] - b[0])
  for (const [t, s] of rows) console.log(`  +${String(t - Math.round(from)).padStart(5)}ms  ${s}`)
  const long = d.long.filter(([t]) => t >= from)
  console.log('  长任务(>50ms):', long.length ? long.map(([t, dur]) => `+${t - Math.round(from)}:${dur}ms`).join('  ') : '无')
  const gaps = d.gaps.filter(([t]) => t >= from)
  console.log('  帧间隔>50ms:', gaps.length ? gaps.map(([t, dur]) => `+${t - Math.round(from)}:${dur}ms`).join('  ') : '无')
  return d.log.filter(([t]) => t >= from)
}
const blanks = (log) => log.filter(([, s]) => / BLANK$/.test(s))
const gridLost = (log) => {
  const first = log.findIndex(([, s]) => / grid /.test(s))
  return first < 0 ? [] : log.slice(first).filter(([, s]) => !s.startsWith('[') && !/ grid /.test(s))
}
const watchNet = (win) => {
  win.__net = []
  win.__reads = 0
  const short = (u) => decodeURIComponent(u).replace(/^https?:\/\/[^/]+/, '').slice(0, 60)
  win.on('response', (r) => {
    if (!/home-dashboards\/human\?name=/.test(r.url())) return
    win.__reads++
    win.__net.push([Date.now(), `[响应 ${r.status()}] ${short(r.url())}`])
  })
}
const clickSpace = async (win, id) => {
  const vis = `.rb [data-space-id="${id}"]:visible`
  if (!(await win.locator(vis).count())) { await win.locator('.rb-more[data-rb-more="top"]:visible').first().click().catch(() => {}); await sleep(600) }
  const b = win.locator(`[data-space-id="${id}"]:visible`).first()
  if (!(await b.count())) return null
  const t = await win.evaluate(() => performance.now())
  await b.click()
  return t
}
const isGrid = (win) => win.evaluate(() => { const e = document.querySelector('.home-grid'); return !!e && e.getBoundingClientRect().height > 0 })

const ENV = (() => { const e = { ...process.env, TANGU_HOME: home, FORSION_WORKSPACE_DIR: WS, FORSION_DEFAULT_CALENDAR: '', TANGU_HARNESS_QUIET: '1', TANGU_BROWSER_CDP: 'off', TANGU_BROWSER_EXTENSION_PORT: String(47000 + Math.floor(Math.random() * 900)) }; delete e.TANGU_BACKEND_URL; return e })()
const launch = () => electron.launch({ args: [`--user-data-dir=${UD}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: ENV })

;(async () => {
  const app = await launch()
  try {
    await app.context().addInitScript(SAMPLER)
    const win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 30000 })
    win.on('response', (r) => { if (/home-dashboards/.test(r.url())) console.log('  [net]', r.status(), decodeURIComponent(r.url()).replace(/^https?:\/\/[^/]+/, '').slice(0, 90)) })
    win.on('requestfailed', (r) => { if (/home-dashboards/.test(r.url())) console.log('  [net-fail]', decodeURIComponent(r.url()).replace(/^https?:\/\/[^/]+/, '').slice(0, 90), r.failure()?.errorText) })
    await win.waitForTimeout(2000)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await win.waitForSelector('.wb-dockview, .dv-groupview', { timeout: 30000 })
    await win.waitForTimeout(Number(process.env.SETTLE || 15000))

    // 放夹具:主页文件 + 各种可能的库范围下的默认项
    const dir = path.join(home, 'human', 'plugins', 'forsion-home'); fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, FIXTURE_NAME), FIXTURE)
    const roots = [null, '', WS, path.join(WS, 'Amadeus')]
    await win.evaluate(({ roots, name }) => { for (const r of roots) localStorage.setItem('forsion.home.default.' + JSON.stringify(['', r]), JSON.stringify({ owner: 'human', name })) }, { roots, name: FIXTURE_NAME })
    await win.reload(); await win.waitForSelector('.wb-dockview, .dv-groupview', { timeout: 30000 })
    await win.waitForSelector('.home-grid', { timeout: 60000 }).catch(() => {})
    const dashboard = await isGrid(win)
    check('夹具:当前是 Dashboard 主页', dashboard, JSON.stringify(await win.evaluate(async () => ({
      content: (document.querySelector('.home-content')?.innerHTML || '').slice(0, 300),
      prefs: Object.keys(localStorage).filter((k) => k.startsWith('forsion.home.')),
      engine: await window.tangu?.backendStatus?.().then((st) => st?.state).catch(() => 'n/a'),
    }))))
    if (!dashboard) throw Error('主页没挂上 Dashboard,后面量不了')

    await win.reload()
    await win.waitForSelector('.wb-dockview, .dv-groupview', { timeout: 30000 })
    await win.waitForTimeout(6000)
    await win.evaluate(SAMPLER)
    const a = await dump(win, 'A 渲染层重载(引擎已起,落在主页)')
    check('A 重载后无空帧', !blanks(a).length, JSON.stringify(blanks(a).slice(0, 3)))

    for (let i = 1; i <= 3; i++) {
      await clickSpace(win, 'tangu'); await sleep(2500)
      const t = await clickSpace(win, 'home'); await sleep(3500)
      const b = await dump(win, `B${i} 从 Tangu 切回主页`, t ?? 0)
      check(`B${i} 切回主页无空帧`, t !== null && !blanks(b).length, JSON.stringify(blanks(b).slice(0, 3)))
    }
    await win.route(/home-dashboards/, async (route) => { await sleep(300); await route.continue() })
    for (let i = 1; i <= 2; i++) {
      await clickSpace(win, 'tangu'); await sleep(2500)
      const t = await clickSpace(win, 'home'); await sleep(3500)
      const d = await dump(win, `D${i} 切回主页(主页文件请求 +300ms)`, t ?? 0)
      check(`D${i} 是 Dashboard 主页且切回无空帧`, t !== null && (await isGrid(win)) && !blanks(d).length, JSON.stringify(blanks(d).slice(0, 3)))
    }
    await win.unroute(/home-dashboards/)
    // C1 量「没有缓存」的冷启动:先删掉本机缓存再关
    await win.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('forsion.home.cache.')) localStorage.removeItem(k) })
    await sleep(3000) // 让 localStorage 落盘再关
    await app.close(); await sleep(1500)

    for (const [i, cached, edit] of [[1, false, false], [2, true, false], [3, true, true]]) {
      // C3:关着的时候在盘上改了主页文件(少一张卡) → 缓存与文件不同,以文件为准换掉,不留白、grid 不丢
      if (edit) fs.writeFileSync(path.join(dir, FIXTURE_NAME), FIXTURE.replace(/\{"ref":"recent"\}/, '').replace(',]', ']').replace(/  recent: .*\n/, '').replace(/\n\n<!-- a recent -->[\s\S]*$/, '\n'))
      const app2 = await launch()
      try {
        await app2.context().addInitScript(SAMPLER)
        const w = await app2.firstWindow()
        watchNet(w)
        let early = false
        for (const t0 = Date.now(); Date.now() - t0 < 45000;) {
          const st = await w.evaluate(() => {
            const v = (s) => [...document.querySelectorAll(s)].some((e) => e.getBoundingClientRect().height > 0)
            return { ws: v('.home-workspace') && !v('#tangu-splash, [class*="splash" i], [class*="startup-" i]'), grid: v('.home-grid'), ready: (window.__ht?.log || []).some(([, s]) => s === '[引擎状态] ready') }
          }).catch(() => ({}))
          if (st.ws && !st.ready && !early) { await w.screenshot({ path: path.join(T, `C${i}-engine-not-ready.png`) }).catch(() => {}); early = true }
          if (st.grid && st.ready) break
          await sleep(60)
        }
        await sleep(6000)
        await w.evaluate(SAMPLER)
        const c = await dump(w, `C${i} 关掉重开(冷启动,${cached ? '已有缓存' : '无缓存'})`)
        await w.screenshot({ path: path.join(T, `C${i}-settled.png`) })
        console.log(`  主页文件读取次数: ${w.__reads}`)
        console.log('  authStatus().accountId:', await w.evaluate(async () => { const a = await window.tangu?.authStatus?.().catch(() => undefined); return a === null ? 'authInfo=null' : typeof a?.accountId + ':' + String(a?.accountId) }))
        check(`C${i} 冷启动无空帧`, !blanks(c).length, JSON.stringify(blanks(c).slice(0, 3)))
        check(`C${i} grid 出现后不再消失`, c.some(([, s]) => / grid /.test(s)) && !gridLost(c).length, JSON.stringify(gridLost(c).slice(0, 3)))
        const ready = c.find(([, s]) => s === '[引擎状态] ready')?.[0]
        const grid = c.find(([, s]) => / grid /.test(s))?.[0]
        if (edit) check('C3 盘上改过的文件:读到后以文件为准(卡片 5 → 4)', /cards=4 /.test(c.filter(([, s]) => !s.startsWith('[')).at(-1)?.[1] || '') && c.some(([, s]) => /cards=5 /.test(s)), JSON.stringify(c.filter(([, s]) => / grid /.test(s)).map(([, s]) => s.match(/cards=\d+/)[0])))
        else if (cached) {
          check('C2 grid 在引擎 ready 之前就在', grid !== undefined && ready !== undefined && grid < ready, `grid=${grid} ready=${ready}`)
          // 文件与缓存相同:对账前后是同一个 store(就地接上写盘),不换 scope、不重挂
          const scopes = [...new Set(c.filter(([, s]) => / grid /.test(s)).map(([, s]) => s.match(/scope=(\S+)/)?.[1]))]
          check('C2 对账前后 scope 不变', scopes.length === 1 && !!scopes[0] && scopes[0] !== '-', JSON.stringify(scopes))
        }
        else check('C1 无缓存:引擎 ready 前画占位,grid 不早于 ready', c.some(([, s]) => / PH /.test(s)) && grid !== undefined && ready !== undefined && grid >= ready, `grid=${grid} ready=${ready}`)
      } finally { await app2.close().catch(() => {}); await sleep(1500) }
    }
    console.log('\n产物目录:', T)
  } finally { await app.close().catch(() => {}) }
  const failed = results.filter((ok) => !ok).length
  console.log(`\n${results.length - failed}/${results.length} 通过`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
