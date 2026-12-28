/**
 * 设置 › 同步的「我的资料」那一行(卡三 §9):真 SyncSettings + 生产 CSS,Chromium 里点一遍(Extend 通道与引擎都是桩,不连后端)。
 * Run: npm run check:synchumanrow [-- --shot[=<目录>]]
 *   自起这个检出的 vite(frontend,缺省 5291 起找空闲端口,SYNC_HARNESS_PORT 可改),跑完按 PID 停掉并确认端口放开;
 *   给了 HARNESS_URL 就复用那个服务(测的是那个进程的代码,不一定是这个检出)。
 * 断言:没有 kinds 不画、有就排智库卡第一行(左缘与智库行对齐、两行之间有分隔线);在等时开关灰着、写原因、只写「我的资料」那几个跳过的槽;
 *   在跑不读旧同步;开关 /「打开同步」/ 间隔按单元 id kind-human 发;errorScope files 不算出错;认不得的码写通用句、原码放悬停;
 *   英文没有汉字、窄卡不横向溢出。--shot 出 5 种状态 × 中英 × 亮暗,裁到智库卡(约 760 宽);外加停旧态(compat + legacyStop)截整个同步节。
 */
const fs = require('fs')
const os = require('os')
const net = require('net')
const http = require('http')
const path = require('path')
const { spawn } = require('child_process')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()
  for (const d of dirs) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const file = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(file)) return file
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

let checks = 0
function check(name, ok, detail) {
  if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}`)
  checks++
  console.log(`PASS ${name}`)
}

const HTML = '/sync-settings-harness.html'
/** 端口上有人在听(IPv4 或 IPv6 任一连得上)= 占着。 */
function portBusy(port) {
  const probe = (host) => new Promise((resolve) => {
    const sock = net.connect({ port, host })
    sock.once('connect', () => { sock.destroy(); resolve(true) })
    sock.once('error', () => resolve(false))
    sock.setTimeout(800, () => { sock.destroy(); resolve(false) })
  })
  return Promise.all([probe('127.0.0.1'), probe('::1')]).then(([a, b]) => a || b)
}
function ping(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (r) => { resolve(r.statusCode === 200); r.resume() })
    req.on('error', () => resolve(false))
    req.setTimeout(2000, () => { req.destroy(); resolve(false) })
  })
}

async function startServer() {
  if (process.env.HARNESS_URL) {
    const base = new URL(process.env.HARNESS_URL)
    base.pathname = HTML
    console.log(`复用 ${base.origin}:测的是那个进程的代码,不一定是这个检出`)
    return { base, stop: async () => {} }
  }
  let port = Number(process.env.SYNC_HARNESS_PORT) || 5291
  for (let i = 0; i < 20 && await portBusy(port); i++) port++
  if (await portBusy(port)) throw new Error(`找不到空闲端口(试到 ${port})`)
  const viteEntry = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js')
  const vite = spawn(process.execPath, [viteEntry, 'frontend', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  vite.stdout.on('data', (d) => { log += d })
  vite.stderr.on('data', (d) => { log += d })
  const base = new URL(`http://127.0.0.1:${port}${HTML}`)
  let up = false
  for (let i = 0; i < 80 && !up && vite.exitCode === null; i++) {
    await new Promise((r) => setTimeout(r, 500))
    up = await ping(base.href)
  }
  const stop = async () => {
    if (vite.exitCode === null) {
      vite.kill('SIGTERM')
      for (let i = 0; i < 20 && vite.exitCode === null; i++) await new Promise((r) => setTimeout(r, 250))
      if (vite.exitCode === null) vite.kill('SIGKILL')
    }
    for (let i = 0; i < 20 && await portBusy(port); i++) await new Promise((r) => setTimeout(r, 250))
    if (await portBusy(port)) console.error(`⚠ vite(pid ${vite.pid})停了,端口 ${port} 还有人在听`)
    else console.log(`vite(pid ${vite.pid})已停,端口 ${port} 已放开`)
  }
  if (!up) { await stop(); throw new Error(`vite 没起来:\n${log.slice(-2000)}`) }
  console.log(`vite(pid ${vite.pid})起在 ${base.origin}`)
  return { base, stop }
}

const STATES = [
  ['1-running', 'state=running&synced=60'],
  ['2-waiting-unreadable', 'state=waiting&reason=legacy_active&unreadable=human/,agents/helper/'],
  ['3-paused-root-changed', 'state=paused&paused=root-changed'],
  ['4-off-ask-partial', 'state=off&ask=partial'],
  ['5-waiting-unknown', 'state=waiting&reason=mystery_code&unreadable='],
]
// 停旧态:compat + Extend 报旧同步已停。整页没有智库卡,只剩停旧说明 —— 单独开、截整个同步节
const LEGACY_STOPPED = ['6-legacy-stopped', 'mode=compat&legacyStop=1']

async function main() {
  const shotArg = process.argv.find((a) => a === '--shot' || a.startsWith('--shot='))
  const out = shotArg && shotArg.includes('=') ? path.resolve(shotArg.slice('--shot='.length)) : path.join(os.tmpdir(), 'forsion-sync-human-row')
  const server = await startServer()
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    const zh = await browser.newPage({ locale: 'zh-CN', viewport: { width: 900, height: 1000 } })
    const en = await browser.newPage({ locale: 'en-US', viewport: { width: 900, height: 1000 } })
    const card = (page) => page.locator('[data-setting-anchor="ssync-vaults"]')
    const row = (page) => page.locator('[data-ssync-human]')
    const harness = (page) => page.evaluate(() => window.__syncHarness)
    const open = async (page, query = '') => {
      await page.goto(server.base.href + (query ? `?${query}` : ''))
      await card(page).locator('.ssync-vault').last().waitFor({ timeout: 60_000 })
      await page.waitForTimeout(450) // .settings-sub 进场动画 0.22s + 旧同步状态那一读
    }
    const section = (page) => page.locator('.settings-sub--sync')
    const openLegacyStopped = async (page, extra = '') => {
      await page.goto(server.base.href + `?${LEGACY_STOPPED[1]}${extra}`)
      await page.locator('[data-ssync-legacy-stop-notice]').waitFor({ timeout: 60_000 })
      await page.waitForTimeout(450)
    }
    const noteText = async (page, sel) => { const n = row(page).locator(sel); return (await n.count()) ? (await n.first().textContent()) : null }

    // 预热:首次打开时 vite 预构建依赖可能整页重载一次
    await open(zh)
    await zh.waitForTimeout(1500)

    // ── 老 Extend:get() 不带 kinds ──
    await open(zh, 'nokinds')
    check('没有 kinds:不画「我的资料」行,智库行照旧', await row(zh).count() === 0 && await card(zh).locator('.ssync-vault').count() === 1)
    check('没有 kinds:不读旧同步', !(await harness(zh)).engine.includes('/agent/sync/status'), (await harness(zh)).engine)

    // ── 在跑 ──
    await open(zh, 'state=running&synced=60&unreadable=human/')
    const order = await card(zh).locator('.ssync-vault').evaluateAll((els) => els.map((e) => e.getAttribute('data-ssync-human')))
    check('有 kinds:「我的资料」是智库卡第一行', order.length === 2 && order[0] === 'running' && order[1] === null, order)
    check('「我的资料」行带锚点 ssync-human', await card(zh).locator('[data-setting-anchor="ssync-human"] [data-ssync-human]').count() === 1)
    const geo = await card(zh).evaluate((el) => {
      const rows = [...el.querySelectorAll('.ssync-vault')]
      return rows.map((r) => {
        const box = r.getBoundingClientRect(), icon = r.querySelector('.ssync-vault-icon').getBoundingClientRect(), sw = r.querySelector('[role="switch"]').getBoundingClientRect()
        return { left: box.left, right: box.right, icon: icon.left, sw: sw.right, border: getComputedStyle(r).borderTopWidth }
      })
    })
    check('两行左右缘、图标、开关对齐', Math.abs(geo[0].left - geo[1].left) < 0.5 && Math.abs(geo[0].right - geo[1].right) < 0.5 && Math.abs(geo[0].icon - geo[1].icon) < 0.5 && Math.abs(geo[0].sw - geo[1].sw) < 0.5, geo)
    check('第一行没有上分隔线,智库行有', geo[0].border === '0px' && geo[1].border !== '0px', geo)
    const status = await row(zh).locator('.ssync-vault-status').textContent()
    check('在跑:状态写「已同步 · 1 分钟前」', status.includes('已同步 · 1 分钟前'), status)
    const sw = row(zh).locator('[role="switch"]')
    check('在跑:开关开着、能点、不压暗', await sw.getAttribute('aria-checked') === 'true' && !(await sw.isDisabled()) && await sw.evaluate((s) => getComputedStyle(s).opacity) === '1')
    check('在跑:没有原因 / 跳过那句', await noteText(zh, '[data-ssync-human-reason]') === null && await noteText(zh, '[data-ssync-human-unreadable]') === null)
    check('在跑:不读旧同步(即便它上一轮跳过了 human/)', !(await harness(zh)).engine.includes('/agent/sync/status'), (await harness(zh)).engine)
    const chip = row(zh).locator('[data-ssync-cadence="kind-human"]')
    check('间隔按钮写它自己的默认(1 分钟)', (await chip.textContent()).includes('默认（每 1 分钟）'), await chip.textContent())
    await chip.click()
    await zh.locator('[data-ssync-cadence-opt="1800"]').click()
    await zh.waitForTimeout(200)
    const cad = (await harness(zh)).calls.filter((c) => c.channel === 'vaultsync:setBindingCadence')
    check('选「每 30 分钟」按 kind-human 发 setBindingCadence', cad.length === 1 && JSON.stringify(cad[0].arg) === JSON.stringify({ bindingId: 'kind-human', cadence: { kind: 'interval', seconds: 1800 } }), cad)

    // ── 在等(旧同步还管着)+ 旧同步上一轮跳过了 human/ 和一个 Agent ──
    await open(zh, STATES[1][1])
    check('在等:行状态 waiting', await row(zh).getAttribute('data-ssync-human') === 'waiting')
    check('在等:开关灰着(disabled)', await row(zh).locator('[role="switch"]').isDisabled())
    // 全局 .settings-switch:disabled 只换光标:在等时开关是开着的,不压暗就和旁边能点的智库开关一模一样(syncSettings.css 末尾那条)
    const dim = await card(zh).evaluate((el) => [...el.querySelectorAll('.ssync-vault [role="switch"]')].map((s) => Number(getComputedStyle(s).opacity)))
    check('在等:灰着的开关看得出灰,智库开关不受影响', dim.length === 2 && dim[0] < 0.75 && dim[1] === 1, dim)
    check('在等:写原因', await noteText(zh, '[data-ssync-human-reason="legacy_active"]') === '跟着旧同步，稍后一起迁过来')
    const skipped = await noteText(zh, '[data-ssync-human-unreadable]')
    check('在等:写跳过了「我的资料」,不写 Agent 的槽', skipped === '这几处的同步记录读不懂，这一次没有同步：我的资料。文件本身没动。', skipped)
    check('在等:读了旧同步的状态', (await harness(zh)).engine.includes('/agent/sync/status'), (await harness(zh)).engine)
    await open(zh, 'state=waiting&unreadable=agents/helper/')
    check('在等 + 只跳过 Agent 的槽:不写跳过那句', await noteText(zh, '[data-ssync-human-unreadable]') === null)

    // ── 关着 + 问一句 ──
    await open(zh, STATES[3][1])
    check('关着:开关关、行里写只留在这台', await row(zh).locator('[role="switch"]').getAttribute('aria-checked') === 'false' && (await row(zh).textContent()).includes('只留在这台，不同步'))
    const askLine = row(zh).locator('[data-ssync-human-ask="partial"]')
    check('关着 + partial:问一句', (await askLine.textContent()).includes('原来只同步了一部分，要整份同步吗？'))
    await askLine.getByRole('button', { name: '打开同步' }).click()
    await zh.waitForTimeout(200)
    const en1 = (await harness(zh)).calls.filter((c) => c.channel === 'vaultsync:setEnabled')
    check('「打开同步」按 kind-human 发 setEnabled(true)', en1.length === 1 && JSON.stringify(en1[0].arg) === JSON.stringify({ bindingId: 'kind-human', enabled: true }), en1)
    await row(zh).locator('[role="switch"]').click()
    await zh.waitForTimeout(200)
    const en2 = (await harness(zh)).calls.filter((c) => c.channel === 'vaultsync:setEnabled')
    check('开关同样按 kind-human 发 setEnabled(true)', en2.length === 2 && JSON.stringify(en2[1].arg) === JSON.stringify({ bindingId: 'kind-human', enabled: true }), en2)

    // ── 暂停 / 认不得的码 ──
    await open(zh, STATES[2][1])
    check('暂停 root-changed:写原因', await noteText(zh, '[data-ssync-human-reason="root-changed"]') === '我的资料文件夹被换掉了，已暂停')
    check('暂停:状态写「已暂停」', (await row(zh).locator('.ssync-vault-status').textContent()).includes('已暂停'))
    await open(zh, STATES[4][1])
    const unk = row(zh).locator('.ssync-vault-status')
    check('认不得的原因码:状态写通用句、原码放它的悬停、不另起一行', (await unk.textContent()).includes('暂时没在同步') && await unk.getAttribute('title') === 'mystery_code' && await row(zh).locator('[data-ssync-human-reason]').count() === 0, [await unk.textContent(), await unk.getAttribute('title')])
    await open(zh, 'state=paused&paused=mystery_pause')
    const unkP = row(zh).locator('.ssync-vault-status')
    check('认不得的暂停码:状态写「已暂停」、原码放悬停、不另起一行', (await unkP.textContent()).includes('已暂停') && await unkP.getAttribute('title') === 'mystery_pause' && await row(zh).locator('[data-ssync-human-reason]').count() === 0)

    // ── 出错的范围 ──
    await open(zh, 'state=running&error=remote_timeout&scope=files')
    check('errorScope files:没有出错那句,状态不写「同步出错」', await row(zh).locator('[data-ssync-human-error]').count() === 0 && !(await row(zh).locator('.ssync-vault-status').textContent()).includes('同步出错'))
    await open(zh, 'state=running&error=remote_timeout&scope=round')
    check('errorScope round:有出错那句', await row(zh).locator('[data-ssync-human-error]').count() === 1 && (await row(zh).locator('.ssync-vault-status').textContent()).includes('同步出错'))

    // ── 停旧态:compat 时只剩停旧说明,宿主给的旧界面(旧规则的操作)不画 ──
    await zh.goto(server.base.href + '?mode=compat')
    await zh.locator('[data-ssync-mode="compat"]').waitFor({ timeout: 60_000 })
    check('对照:compat 没停旧时旧界面照画(桩的旧规则按钮在)', await zh.locator('[data-harness-legacy-rule]').count() === 1 && await zh.locator('[data-ssync-legacy-stop-notice]').count() === 0)
    await openLegacyStopped(zh)
    const stopTitle = zh.locator('[data-ssync-legacy-stop-notice] b')
    check('停旧态:停旧说明标题可见', await stopTitle.isVisible() && (await stopTitle.textContent()).trim().length > 0, await stopTitle.textContent())
    check('停旧态:旧规则按钮不存在', await zh.locator('[data-harness-legacy-rule]').count() === 0 && await zh.locator('[data-harness-legacy]').count() === 0)

    // ── 英文:五种状态里没有汉字;窄卡不横向溢出 ──
    for (const [name, query] of STATES) {
      await open(en, `${query}&lang=en`)
      const text = await card(en).textContent()
      check(`英文 ${name}:智库卡里没有汉字`, !/[一-鿿　-〿＀-￯]/.test(text), text)
    }
    for (const [name, query] of [STATES[1], STATES[3], STATES[2]]) {
      await open(en, `${query}&lang=en&w=420`)
      const fit = await row(en).evaluate((el) => {
        const r = el.getBoundingClientRect()
        const over = [...el.querySelectorAll('*')].filter((c) => c.getBoundingClientRect().right > r.right + 0.5).map((c) => c.className || c.tagName)
        return { over, scroll: el.scrollWidth, client: el.clientWidth, doc: document.documentElement.scrollWidth, vw: innerWidth }
      })
      check(`英文窄卡(420)${name}:行内不横向溢出`, !fit.over.length && fit.scroll <= fit.client + 1 && fit.doc <= fit.vw, fit)
    }

    // ── 截图:5 种状态 × 中英 × 亮暗,裁到智库卡 ──
    if (shotArg) {
      fs.mkdirSync(out, { recursive: true })
      for (const [lang, page] of [['zh', zh], ['en', en]]) {
        for (const theme of ['light', 'dark']) {
          for (const [name, query] of STATES) {
            await open(page, `${query}${lang === 'en' ? '&lang=en' : ''}${theme === 'dark' ? '&dark' : ''}`)
            await page.mouse.move(0, 0)
            const file = path.join(out, `${name}-${lang}-${theme}.png`)
            await card(page).screenshot({ path: file })
          }
          await openLegacyStopped(page, `${lang === 'en' ? '&lang=en' : ''}${theme === 'dark' ? '&dark' : ''}`)
          await page.mouse.move(0, 0)
          await section(page).screenshot({ path: path.join(out, `${LEGACY_STOPPED[0]}-${lang}-${theme}.png`) })
        }
      }
      console.log(`截图:${out}`)
    }
    console.log(`\n${checks} checks passed`)
  } finally {
    await browser.close()
    await server.stop()
  }
}

module.exports = { startServer, findChromium }
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1) })
