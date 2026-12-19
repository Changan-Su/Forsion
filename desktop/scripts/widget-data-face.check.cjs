/**
 * 小组件数据脸(2026-12-19,方案 C 第二步)的真 Electron 检查。
 * 真 Electron(out/ 构建)× 桩引擎 × 临时家目录里装一个测试插件 data-face-probe:
 *   both = registerWidget,mount(画「自绘 n=…」)+ data(stat);item = 只有 data(item 版式);goal = manifest 卡 layout progress。
 * 主页 = 库里一块仪表盘:both 小格 3×2(sm)、both 大格 12×4(full)、item 大格 12×4、goal 6×3(wide)。
 * 不用各卡的缺省档(6×5 / 4×3):停在缺省档的卡仪表盘会按行自动换档(DashboardGridView 的 untouched)。
 *   S1 sm 画数据脸(stat)、lg 画自绘脸;只有 data 的在 lg 也画数据脸(item);manifest progress 卡画进度条 / 圆环
 *   S2 插件读失败 + invalidate:小格保留上一份的数字,底下写「暂时读不到」(不当成空)
 *   S3 亮 / 暗各截一张
 * 截图进 OUT(缺省 ../../outputs/widget-data-face)。
 *
 * 用法(cd desktop;先 npx electron-vite build):
 *   node <Forsion 仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="数据脸检查" --eta=4 -- node scripts/widget-data-face.check.cjs
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { ROOT, launch, boot, sleep, makeReporter, captureWindow } = require('./lib/uiux-electron.cjs')

const OUT = path.resolve(process.env.OUT || path.join(__dirname, '../../outputs/widget-data-face'))
const BOARD = 'Dashboards/数据脸.dashboard.md'
const R = makeReporter()
const check = R.check

function writePlugin(home) {
  const dir = path.join(home, 'plugins', 'data-face-probe')
  fs.mkdirSync(path.join(dir, 'widgets', 'goal'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'widgets', 'goal', 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: 'goal', title: '本月阅读', titleEn: 'Reading', layout: 'progress' }))
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'data-face-probe', name: '数据脸探针', version: '1.0.0', minAppVersion: '0.0.1', widgets: ['widgets/goal'] }))
  fs.writeFileSync(path.join(dir, 'main.js'), `
    const probe = window.__dfProbe = { fail: false, calls: [], ctx }
    ctx.registerWidget({
      id: 'both', title: { zh: '发帖统计', en: 'Posts' }, sizes: ['sm', 'md', 'wide', 'lg', 'full'],
      mount(el, w) { el.innerHTML = '<div class="probe-mount" style="padding:8px">自绘 n=' + w.params.n + ' size=' + w.size + '</div>' },
      data(p) {
        probe.calls.push(['both', p.size, p.surface, p.params.n])
        if (probe.fail) throw new Error('probe read failed')
        return { layout: 'stat', value: '12', unit: '篇', label: '本周发帖', delta: '比上周 +3' }
      },
    })
    ctx.registerWidget({
      id: 'item', title: { zh: '示例帖子', en: 'Post' }, sizes: ['sm', 'md', 'wide', 'lg', 'full'],
      data(p) {
        probe.calls.push(['item', p.size, p.surface])
        return { layout: 'item', title: '周末在河边试了新镜头', text: '早上七点出门,光线很软。河边的芦苇已经黄了,用了一下午才习惯新的对焦方式,回来挑了十几张。', source: '示例帖子', time: '2 小时前' }
      },
    })
    ctx.widgets.provide('goal', async (p) => { probe.calls.push(['goal', p.size, p.surface]); return { layout: 'progress', done: 6, total: 10, label: '本月阅读', meta: '还差 4 本' } })
  `)
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  let boardFile = ''
  const ctx = await launch({
    tag: 'widget-data-face', fixtures: { agents: [], sessions: [] },
    beforeLaunch: ({ home, vault }) => {
      writePlugin(home)
      boardFile = path.join(vault, BOARD)
      fs.mkdirSync(path.dirname(boardFile), { recursive: true })
      execFileSync(process.execPath, [path.join(ROOT, 'node_modules/vite-node/vite-node.mjs'), path.join(__dirname, 'lib/widget-data-face-board.ts'), boardFile, 'data-face-probe',
        'both:3x2:{"n":1}', 'both:12x4:{"n":2}', 'item:12x4', 'goal:6x3'], { cwd: ROOT, stdio: 'inherit' })
    },
    stubOverride: async (req) => {
      if (req.path === '/agent/widgets' && req.method === 'GET') return { widgets: [] }
    },
  })
  const { app, win } = ctx
  const vault = path.dirname(path.dirname(boardFile))
  const roots = [null, '', vault, fs.realpathSync(vault)]
  const pointHome = () => win.evaluate(({ roots, name }) => {
    for (const r of roots) localStorage.setItem('forsion.home.default.' + JSON.stringify(['', r]), JSON.stringify({ vault: true, owner: 'human', name }))
  }, { roots, name: BOARD })
  const card = (key) => win.locator(`.dash3-card[data-key="${key}"]`).first()
  const faceOf = (key) => card(key).evaluate((el) => ({
    size: el.dataset.size ?? null,
    data: el.querySelector('[data-widget-face="data"]')?.getAttribute('data-widget-tier') ?? null,
    layout: el.querySelector('[data-face]')?.getAttribute('data-face') ?? null,
    mount: el.querySelector('.probe-mount')?.textContent ?? null,
    text: el.innerText,
    stale: !!el.querySelector('[data-face-stale]'),
  })).catch((e) => ({ error: String(e) }))
  const waitFor = async (fn, ms = 15_000) => { for (let t = 0; t < ms; t += 250) { if (await fn()) return true; await sleep(250) } return false }
  const openHome = async () => {
    await win.waitForSelector('.home-grid .dash3-card', { timeout: 60_000 })
    await waitFor(async () => (await faceOf('1')).layout === 'stat' && !!(await faceOf('4')).layout)
    await sleep(800)
  }
  const setTheme = async (v) => {
    await win.evaluate((v) => { for (const k of ['forsion_theme_pref', 'forsion_theme']) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) } }, v)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await openHome()
  }
  try {
    await boot(app, win, { space: 'home', width: 1512, height: 950 })
    await pointHome()
    await win.reload({ waitUntil: 'domcontentloaded' })
    await openHome()

    console.log('board:', (fs.readFileSync(boardFile, 'utf8').match(/dashboard3:[\s\S]*?---/) || [''])[0].replace(/\n/g, ' '))
    // ── S1 哪张脸去哪 ──
    const sm = await faceOf('1')
    check('S1 both 在 sm 画数据脸(stat,小档)', sm.layout === 'stat' && sm.data === 's' && sm.mount === null, JSON.stringify(sm))
    check('S1 sm 数据脸:数字 + 单位 + label,小档不画 delta', /12\s*篇/.test(sm.text) && sm.text.includes('本周发帖') && !sm.text.includes('+3'), sm.text)
    const lg = await faceOf('2')
    check('S1 both 在大格(full)画自绘脸', lg.mount === '自绘 n=2 size=full' && lg.data === null, JSON.stringify(lg))
    const item = await faceOf('3')
    check('S1 只有 data 的 item 在大格(full)也画数据脸(大档)', item.layout === 'item' && item.data === 'l' && item.text.includes('周末在河边'), JSON.stringify(item))
    const goal = await faceOf('4')
    check('S1 manifest progress 卡画进度', goal.layout === 'progress' && /6 \/ 10|%/.test(goal.text), JSON.stringify(goal))
    const calls = await win.evaluate(() => window.__dfProbe?.calls ?? [])
    check('S1 data 收到 size / surface / params(sm → s,dashboard,n=1)', calls.some((c) => c[0] === 'both' && c[1] === 's' && c[2] === 'dashboard' && c[3] === 1), JSON.stringify(calls))
    check('S1 大格的 both 只自绘,不去要数据(n=2 没被调)', !calls.some((c) => c[0] === 'both' && c[3] === 2), JSON.stringify(calls))
    await win.mouse.move(4, 4)
    await sleep(4000) // 重载后的启动画面淡出
    await captureWindow(app, path.join(OUT, 'a-light.png'))

    // ── S2 读失败保留上一份 ──
    await win.evaluate(() => { window.__dfProbe.fail = true; window.__dfProbe.ctx.widgets.invalidate('both') })
    const stale = await waitFor(async () => (await faceOf('1')).stale)
    const after = await faceOf('1')
    check('S2 读失败:小格保留上一份的数字,底下写「暂时读不到」', stale && /12\s*篇/.test(after.text) && after.text.includes('暂时读不到'), JSON.stringify(after))
    await captureWindow(app, path.join(OUT, 'b-light-failed.png'))
    await win.evaluate(() => { window.__dfProbe.fail = false })

    // ── S3 暗色 ──
    await setTheme('dark')
    check('S3 暗色:主题切到暗色、四张照旧', await win.evaluate(() => document.documentElement.classList.contains('dark')) && (await faceOf('1')).layout === 'stat' && (await faceOf('3')).layout === 'item' && !!(await faceOf('2')).mount)
    await win.mouse.move(4, 4)
    await sleep(4000)
    await captureWindow(app, path.join(OUT, 'c-dark.png'))
    await setTheme(null)
  } catch (e) {
    check('跑完没有抛错', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' / ') : String(e))
    await captureWindow(app, path.join(OUT, 'z-error.png')).catch(() => {})
  } finally {
    await app.close().catch(() => {})
    ctx.app = null
    await ctx.close()
  }
  console.log(`截图:${OUT}`)
  process.exit(R.summary() ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
