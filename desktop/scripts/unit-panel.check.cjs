/**
 * 账号面板上半的 Unit 段(AccountUnitSection)台架:真 Chromium + 真 Ribbon + 真 AccountCard + 真远程面,
 * harness.html?ribbon&unit&unitpanel(名册 / 探针 / 账号全是桩,不碰真登录、真隧道)。
 *
 * 判据:
 *   A 分组与排序(方案图 ②):Unit 段(这台电脑 / 我的设备 / 管理 Unit…)→ 分隔线 → 账号头部 → 账号项,退出登录是最后一行;面板宽 320
 *   B 勾选态:没在看别的设备时「这台电脑」打勾;一行 = 图标 + 名字 + 灰字(在线 · 中转)
 *   C 离线折成「离线 N 台」,点开灰显;手机不列;本机不列
 *   D 点离线行:不切,面板里就地说「那台没开 Forsion」
 *   E 点在线行:这个窗口切到那台(远程面 = 隧道页),面板关;再开:那台打勾、没有灰字,「这台电脑」不勾
 *   F 面板开着点远程面 → 关;窗口失焦(真 Electron 里点 <webview> 只表现为宿主 blur)→ 关
 *   G 正在看的那台掉线了也不折;手输地址的目标正看着时单独一行
 *   H 点「这台电脑」= 回到本机(远程面收起,胶囊回「本地」,不动智库侧)
 *   I 右键五项「切换到这台」「在新窗口打开」「添加到桌面」「改名字」「改图标」;点菜单外只收菜单、Esc 只收菜单;改名 / 改图标各走一次 unitsUpdate、只带自己那个字段
 *   K 在线行悬停 / 键盘聚焦才露「在新窗口打开」;离线行右键也有新窗口 / 桌面两项;添加到桌面不交名字;手输地址那行没有右键
 *   J 「管理 Unit…」→ 设置 › 设备
 *   K web 主入口(没有设备桥)不出现 Unit 段
 *   S 别人共享给当前账号的 Unit(&shared):按组分、组标题与灰字按语言(缺了回落)、休眠中字样、点不动的行不是按钮、
 *     右键只有「切换到这台」、没有悬停新窗口、点能进的行 → 共享目标 + 胶囊「名字 · 组标题」+ 面板选中;没有绑定桥 → 失败态
 *   D 账号的 Unit 目录(&directory[=stale|404|gone],目录桥是台架桩):「公共岛」组在组织之后、冻结行灰字「已冻结」、
 *     自己开的公共 Unit 只一行且走设备通路、公共来源没读到 → 留上次的行 + 「可能不是最新」、老服务端 404 / 老 Extend 没桥 → 退回 unitsList(没有公共组)
 *   WD 网页上的 Unit 目录(&web&webdir[=member|stale]):我的 Forsion → 组织 → 公共岛、不列自己的设备、冻结行画灰、成员页当前行、stale 标记
 *   L 不出视口、不压头像:1200×720 / 1200×520 × 缩放 1 / 1.1,Unit 多了只滚 Unit 段;名册刷新变高后重新夹位置
 *   U 本机多 Unit(&local[=self|unreadable|failed]、&noext):「这台电脑」组的文件夹 Unit 行(灰字路径 / 找不到 / 对不上、↗ 常驻、长路径省略)、
 *     右键五项与自己那一行、添加 Unit 对话框(名字 / 图标 / 位置 / 更改… / 创建并打开、打开已有的 duplicate_id)、移除确认、名册读不出、
 *     文件夹 Unit 里头像角标与「这台电脑」= open('default')、没有 Extend 也开面板、矮窗 110% 几何;亮 / 暗 / 英文各拍面板、右键、对话框
 * 顺带拍截图(浅色 / 深色 / 青绿配色 / 英文 / 缩放 110%)到 UNITPANEL_SHOT_DIR。
 *
 * 跑:npm run check:unitpanel(HARNESS_URL 指向本检出起的 vite;没起就在 5173 自起,跑完自收)
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { spawn } = require('child_process')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const BASE = process.env.HARNESS_URL || 'http://127.0.0.1:5173/harness.html'
const URL = `${BASE}?ribbon&unit&unitpanel`
const SHOT_DIR = process.env.UNITPANEL_SHOT_DIR || os.tmpdir()

function ping() {
  return new Promise((res) => {
    const req = http.get(BASE, (r) => { res(r.statusCode === 200); r.resume() })
    req.on('error', () => res(false))
    req.setTimeout(1500, () => { req.destroy(); res(false) })
  })
}

const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

const POP = '.account-pop'
const UNITS = '[data-testid="account-units"]'

async function boot(page, extra = '', { expanded = true } = {}) {
  await page.goto(`${URL}${extra}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.rb-bottom .unitsw-pill', { timeout: 20000 })
  await page.evaluate((e) => { window.__rb.setState({ expanded: e }) }, expanded)
  await page.waitForSelector(expanded ? '.account-card' : '.ribbon-account', { timeout: 10000 })
  // 账号卡的 authStatus 桩回来才是「已登录」(之前点 = 去登录)
  await page.waitForFunction(() => !!document.querySelector('.account-card .account-name, .ribbon-account .account-avatar') && !/登录|Sign in/.test(document.querySelector('.account-card .account-name')?.textContent ?? 'x'), null, { timeout: 10000 }).catch(() => {})
  await page.waitForTimeout(150)
}
async function openPanel(page) {
  // 整窗形态看着别的设备时,本机账号卡被远程面盖住:点宿主画在左下角的那枚头像(.unitfr-avatar)
  const framed = await page.evaluate(() => !!document.querySelector('.unitrs--whole:not(.unitrs-hidden) .unitfr-avatar'))
  await page.click(framed ? '.unitfr-avatar' : '.account-card, .ribbon-account')
  await page.waitForSelector(POP, { timeout: 5000 })
  await page.waitForTimeout(450) // 液滴流出
}
const panelOpen = (page) => page.evaluate((s) => !!document.querySelector(s), POP)
async function closedSoon(page) {
  await page.waitForFunction((s) => !document.querySelector(s), POP, { timeout: 3000 }).catch(() => {})
  return !(await panelOpen(page))
}
const readUnits = (page) => page.evaluate((sel) => {
  const box = document.querySelector(sel)
  if (!box) return null
  return Array.from(box.querySelectorAll('.ap-sec, .ap-item, .ap-unit-note')).map((n) => ({
    sec: n.classList.contains('ap-sec'),
    name: (n.querySelector('.ap-unit-name') ?? n).textContent.trim(),
    state: n.querySelector('.ap-unit-state')?.textContent.trim() ?? '',
    check: !!n.querySelector('.ap-unit-check'),
    off: n.classList.contains('ap-unit--off'),
    current: n.getAttribute('aria-current') === 'true',
    fold: n.classList.contains('ap-unit-fold') ? n.getAttribute('aria-expanded') : null,
    emoji: n.querySelector('.unitsw-emoji')?.textContent ?? '',
    note: n.classList.contains('ap-unit-note'),
  }))
}, UNITS)
const clickUnit = (page, name) => page.evaluate(([sel, n]) => {
  const row = Array.from(document.querySelectorAll(`${sel} .ap-item`)).find((r) => (r.querySelector('.ap-unit-name') ?? r).textContent.trim() === n)
  if (!row) throw new Error(`no row ${n}`)
  row.click()
}, [UNITS, name])
const remoteState = (page) => page.evaluate(() => {
  const s = window.__unitRemote.getState()
  return { active: s.active, key: s.target?.key ?? null, src: document.querySelector('.unitrs-web')?.getAttribute('src') ?? '' }
})
/** 面板几何(视口 px):整张在 [8, vh-8] 内、底边不压头像、退出登录那行在面板里看得见。 */
const geometry = (page) => page.evaluate(() => {
  const pop = document.querySelector('.account-pop')
  const avatar = document.querySelector('.account-card, .ribbon-account')
  const list = document.querySelector('.ap-units-list')
  const items = Array.from(pop.querySelectorAll('.ap-item'))
  const last = items[items.length - 1]
  const p = pop.getBoundingClientRect(), a = avatar.getBoundingClientRect(), l = last.getBoundingClientRect()
  const head = pop.querySelector('.ap-head').getBoundingClientRect()
  return {
    top: p.top, bottom: p.bottom, left: p.left, right: p.right, width: p.width, vh: window.innerHeight, vw: window.innerWidth,
    avatarTop: a.top, zoom: document.body.currentCSSZoom || 1,
    lastText: last.textContent.trim(), lastVisible: l.top >= p.top - 0.5 && l.bottom <= p.bottom + 0.5,
    headVisible: head.top >= p.top - 0.5 && head.bottom <= p.bottom + 0.5,
    listScrolls: list.scrollHeight > list.clientHeight + 1,
    bodyScrolls: (() => { const b = pop.querySelector('.ap-body'); return b.scrollHeight > b.clientHeight + 1 })(),
  }
})
function inside(g) {
  return g.top >= 8 - 0.5 && g.bottom <= g.vh - 8 + 0.5 && g.left >= 0 && g.right <= g.vw && g.bottom <= g.avatarTop + 0.5
}

async function shot(page, name) {
  await page.mouse.move(1150, 40)
  await page.waitForTimeout(250)
  const file = path.join(SHOT_DIR, `unit-panel-${name}.png`)
  await page.screenshot({ path: file })
  return file
}

async function main() {
  let vite = null
  if (!(await ping())) {
    const viteEntry = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js')
    vite = spawn(process.execPath, [viteEntry, 'frontend', '--host', '127.0.0.1', '--strictPort'], { cwd: path.resolve(__dirname, '..'), stdio: 'ignore', windowsHide: true })
    let up = false
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((r) => setTimeout(r, 500))
      up = await ping()
    }
    if (!up) throw new Error('vite 起不来')
  }
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  const shots = []
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
    page.setDefaultNavigationTimeout(60000)
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await page.addInitScript(() => localStorage.clear())
    await boot(page)
    await openPanel(page)
    await page.waitForFunction((s) => document.querySelectorAll(`${s} .ap-item`).length >= 4, UNITS, { timeout: 5000 }).catch(() => {})

    // ── A 分组与排序 ──
    const order = await page.evaluate(() => {
      const body = document.querySelector('.account-pop > .ap-body')
      const kids = Array.from(body?.children ?? [])
      const items = Array.from(document.querySelectorAll('.account-pop .ap-item'))
      return {
        first: kids[0]?.getAttribute('data-testid') ?? '', second: kids[1]?.className ?? '',
        divider: (() => { const u = kids[0]; return !!u && parseFloat(getComputedStyle(u).borderBottomWidth) > 0 })(),
        quotaAfter: (() => { const u = kids.findIndex((k) => k.getAttribute('data-testid') === 'account-units'); const q = kids.findIndex((k) => k.textContent.includes('AI 额度')); return q > u && u >= 0 })(),
        last: items[items.length - 1]?.textContent.trim() ?? '',
        width: document.querySelector('.account-pop').getBoundingClientRect().width,
        manageLast: (() => { const box = document.querySelector('[data-testid="account-units"]'); const b = Array.from(box.querySelectorAll('.ap-item')); return b[b.length - 1]?.textContent.trim() })(),
      }
    })
    check('A Unit 段在最上面 → 分隔线 → 账号头部 → 账号项(AI 额度在 Unit 段之后),退出登录最后一行',
      order.first === 'account-units' && order.divider && order.second.includes('ap-head') && order.quotaAfter && order.last === '退出登录', JSON.stringify(order))
    check('A 面板宽 320', Math.abs(order.width - 320) < 1, String(order.width))
    check('A Unit 段末行 =「管理 Unit…」', order.manageLast === '管理 Unit…', order.manageLast)
    // 探针桩异步点亮客厅 mini(云端不在线、直连探得通 → 走直连,不算离线)
    await page.waitForFunction((s) => Array.from(document.querySelectorAll(`${s} .ap-unit-name`)).some((n) => n.textContent.trim() === '客厅 mini'), UNITS, { timeout: 5000 }).catch(() => {})
    let rows = await readUnits(page)
    const names = rows.map((r) => (r.sec ? `#${r.name}` : r.name))
    check('A 分组:这台电脑 / 我的设备(走得通的在前,含只剩直连的)/ 离线折叠 / 管理',
      JSON.stringify(names) === JSON.stringify(['#这台电脑', '这台电脑', '#我的设备', 'MacBook Air', '客厅 mini', '离线 1 台', '管理 Unit…']), JSON.stringify(names))
    // ── B 勾选态 + 行的构成 ──
    const local = rows[1], mba = rows[3]
    check('B 没在看别的设备:「这台电脑」打勾', local.check && local.current, JSON.stringify(local))
    check('B 在线行 = emoji 图标 + 名字 + 灰字「在线 · 中转」(没选过、云端在线 → 中转,探通了也不改直连),不打勾',
      mba.emoji === '🦊' && mba.state === '在线 · 中转' && !mba.check && !mba.off, JSON.stringify(mba))
    check('B 云端不在线、直连探得通 → 灰字「在线 · 直连」,不算离线', rows[4].state === '在线 · 直连' && !rows[4].off, JSON.stringify(rows[4]))
    check('C 手机 / 本机不列;离线缺省折起', !names.some((n) => n.includes('Pixel')) && !names.some((n) => n.includes('书房')) && rows[5].fold === 'false')
    shots.push(await shot(page, 'light'))

    // ── C 展开离线 ──
    await page.click(`${UNITS} .ap-unit-fold`)
    rows = await readUnits(page)
    const pc = rows.find((r) => r.name === '书房 PC'), mini = rows.find((r) => r.name === '客厅 mini')
    check('C 点开「离线 1 台」→ 书房 PC 灰显、灰字「离线」(客厅 mini 留在外面)', pc?.off && pc.state === '离线' && !mini?.off && rows.indexOf(mini) < rows.indexOf(pc), JSON.stringify([pc, mini]))

    // ── D 点离线行 ──
    await clickUnit(page, '书房 PC')
    await page.waitForTimeout(150)
    rows = await readUnits(page)
    const r0 = await remoteState(page)
    check('D 点离线行:不切、面板留着、就地说「那台没开 Forsion」',
      !r0.active && (await panelOpen(page)) && rows.some((r) => r.note && r.name === '那台没开 Forsion'), JSON.stringify({ r0, notes: rows.filter((r) => r.note) }))

    // ── E 点在线行 ──
    await clickUnit(page, 'MacBook Air')
    const closedE = await closedSoon(page)
    const r1 = await remoteState(page)
    check('E 点在线行:窗口切到那台(隧道页)、面板关闭',
      closedE && r1.active && r1.key === 'u-mba:tunnel' && r1.src === 'https://cloud.test/api/units/u-mba/proxy/', JSON.stringify({ closedE, r1 }))
    await openPanel(page)
    rows = await readUnits(page)
    const mba2 = rows.find((r) => r.name === 'MacBook Air'), local2 = rows.find((r) => !r.sec && r.name === '这台电脑')
    check('E 再开:正在看的那台打勾、没有灰字;「这台电脑」不勾', mba2?.check && mba2.current && mba2.state === '' && !local2.check, JSON.stringify({ mba2, local2 }))

    // ── F 点远程面 / 失焦 ──
    const surf = await page.evaluate(() => { const r = document.querySelector('.unitrs').getBoundingClientRect(); return { x: r.right - 60, y: r.top + 60 } })
    await page.mouse.click(surf.x, surf.y)
    check('F 面板开着点远程面 → 面板关闭', await closedSoon(page))
    await openPanel(page)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    check('F 窗口失焦(点进 <webview> 在宿主侧就是 blur)→ 面板关闭', await closedSoon(page))

    // ── G 正在看的那台掉线 / 手输地址 ──
    await page.evaluate(() => window.__runUnitRoute({ kind: 'unit', id: 'u-pc', name: '书房 PC', icon: null, platform: 'win32', via: 'tunnel' }))
    await openPanel(page)
    rows = await readUnits(page)
    const gNames = rows.map((r) => (r.sec ? `#${r.name}` : r.name))
    const pc2 = rows.find((r) => r.name === '书房 PC')
    check('G 正在看的那台掉线了也不折(在外面、打勾),折叠没了(唯一一台离线的就是它)',
      gNames.indexOf('书房 PC') > -1 && !gNames.some((n) => n.startsWith('离线')) && pc2.check && !pc2.off, JSON.stringify(gNames))
    shots.push(await shot(page, 'viewing-offline'))
    await page.keyboard.press('Escape')
    await closedSoon(page)
    await page.evaluate(() => window.__runUnitRoute({ kind: 'addr', url: 'http://192.168.1.77:8791/' }))
    await openPanel(page)
    rows = await readUnits(page)
    const addr = rows.find((r) => r.name === '192.168.1.77:8791')
    check('G 手输地址的目标正看着:单独一行、打勾', !!addr?.check && addr.current, JSON.stringify(rows.map((r) => r.name)))

    // ── H 点「这台电脑」回本机 ──
    await clickUnit(page, '这台电脑')
    const closedH = await closedSoon(page)
    const r2 = await remoteState(page)
    const pill = await page.evaluate(() => document.querySelector('.unitsw-pill .unitsw-name')?.textContent?.trim())
    check('H 点「这台电脑」:远程面收起(保活)、面板关、胶囊回「本地」', closedH && !r2.active && !!r2.src && pill === '本地', JSON.stringify({ closedH, r2, pill }))

    // ── I 右键 ──
    await openPanel(page)
    await page.evaluate((sel) => {
      const row = Array.from(document.querySelectorAll(`${sel} .ap-item`)).find((r) => r.textContent.includes('MacBook Air'))
      const b = row.getBoundingClientRect()
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 120, clientY: b.top + 10 }))
    }, UNITS)
    await page.waitForSelector('.ap-unit-ctx', { timeout: 3000 }).catch(() => {})
    const ctxItems = await page.evaluate(() => Array.from(document.querySelectorAll('.ap-unit-ctx button')).map((b) => b.textContent.trim()))
    check('I 右键五项:切换到这台 / 在新窗口打开 / 添加到桌面 / 改名字 / 改图标(.ctx-menu 样式)',
      JSON.stringify(ctxItems) === JSON.stringify(['切换到这台', '在新窗口打开', '添加到桌面', '改名字', '改图标']) && await page.evaluate(() => !!document.querySelector('.ctx-menu.ap-unit-ctx')), JSON.stringify(ctxItems))
    // 点面板里(菜单外)→ 只收菜单
    const headBox = await page.evaluate(() => { const r = document.querySelector('.account-pop .ap-sec').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 } })
    await page.mouse.click(headBox.x, headBox.y)
    await page.waitForTimeout(150)
    check('I 点菜单外(面板里)→ 只收右键菜单,面板留着', !(await page.evaluate(() => !!document.querySelector('.ap-unit-ctx'))) && await panelOpen(page))
    await page.evaluate((sel) => {
      const row = Array.from(document.querySelectorAll(`${sel} .ap-item`)).find((r) => r.textContent.includes('MacBook Air'))
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }))
    }, UNITS)
    await page.waitForSelector('.ap-unit-ctx', { timeout: 3000 })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
    check('I Esc → 只收右键菜单,面板留着', !(await page.evaluate(() => !!document.querySelector('.ap-unit-ctx'))) && await panelOpen(page))
    // 「改名字」/「改图标」各弹一个输入框:改名只带 name,且只弹一次(没有第二个框);改图标只带 icon
    const ctxOn = async () => {
      if (!(await panelOpen(page))) await openPanel(page)
      await page.evaluate((sel) => {
        const row = Array.from(document.querySelectorAll(`${sel} .ap-item`)).find((r) => r.textContent.includes('MacBook Air'))
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }))
      }, UNITS)
      await page.waitForSelector('.ap-unit-ctx', { timeout: 3000 })
    }
    const answer = async (text) => {
      const input = await page.waitForSelector('.dialog-overlay input', { timeout: 3000 }).catch(() => null)
      if (!input) return false
      await input.fill(text)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(250)
      return true
    }
    await ctxOn()
    await page.click('.ap-unit-ctx button:nth-child(4)')
    const asked1 = await answer('书桌 Air')
    const secondDialog = await page.evaluate(() => !!document.querySelector('.dialog-overlay input'))
    let updates = await page.evaluate(() => window.__unitUpdates.slice())
    check('I「改名字」→ 面板关、只弹一个输入框,unitsUpdate(id, { name })',
      asked1 && !secondDialog && !(await panelOpen(page)) && JSON.stringify(updates) === JSON.stringify([['u-mba', { name: '书桌 Air' }]]), JSON.stringify({ secondDialog, updates }))
    await ctxOn()
    await page.click('.ap-unit-ctx button:nth-child(5)')
    const asked2 = await answer('🐼')
    updates = await page.evaluate(() => window.__unitUpdates.slice())
    check('I「改图标」→ 只带 icon,unitsUpdate(id, { icon })',
      asked2 && JSON.stringify(updates[1]) === JSON.stringify(['u-mba', { icon: '🐼' }]) && updates.length === 2, JSON.stringify(updates))
    // 右键「切换到这台」
    await openPanel(page)
    await page.evaluate((sel) => {
      const row = Array.from(document.querySelectorAll(`${sel} .ap-item`)).find((r) => r.textContent.includes('MacBook Air'))
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }))
    }, UNITS)
    await page.waitForSelector('.ap-unit-ctx', { timeout: 3000 })
    await page.click('.ap-unit-ctx button:nth-child(1)')
    const r3 = await remoteState(page)
    check('I 右键「切换到这台」→ 切过去、面板关', (await closedSoon(page)) && r3.active && r3.key === 'u-mba:tunnel', JSON.stringify(r3))
    await page.evaluate(() => window.__unitRemote.getState().hide())

    // ── K 新窗口入口(第二包):在线行悬停 / 键盘聚焦才露「在新窗口打开」;右键「在新窗口打开」「添加到桌面」离线行也有,手输地址那行没有 ──
    await page.evaluate(() => { window.__unitWinCalls.length = 0 })
    await openPanel(page)
    const newwin = (name) => page.evaluate(([sel, n]) => {
      const wrap = Array.from(document.querySelectorAll(`${sel} .ap-unit-wrap`)).find((w) => w.querySelector('.ap-unit-name')?.textContent.trim() === n)
      const b = wrap?.querySelector('.ap-unit-newwin')
      if (!b) return null
      const r = b.getBoundingClientRect()
      return { opacity: getComputedStyle(b).opacity, pe: getComputedStyle(b).pointerEvents, title: b.getAttribute('title'), x: r.left + r.width / 2, y: r.top + r.height / 2,
        stateHidden: getComputedStyle(wrap.querySelector('.ap-unit-state') ?? wrap).visibility === 'hidden' }
    }, [UNITS, name])
    await page.mouse.move(5, 5)
    const idle = await newwin('MacBook Air')
    check('K 在线行的「在新窗口打开」不常驻(没悬停时透明且点不到)', !!idle && idle.opacity === '0' && idle.pe === 'none', JSON.stringify(idle))
    const rowBox = await page.evaluate((sel) => { const r = Array.from(document.querySelectorAll(`${sel} .ap-unit-wrap`)).find((w) => w.textContent.includes('MacBook Air')).getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2 } }, UNITS)
    await page.mouse.move(rowBox.x, rowBox.y)
    await page.waitForTimeout(120)
    const hover = await newwin('MacBook Air')
    check('K 悬停在线行 → 行尾出现「在新窗口打开」(带 tooltip),盖住灰字', !!hover && hover.opacity === '1' && hover.pe === 'auto' && hover.title === '在新窗口打开' && hover.stateHidden, JSON.stringify(hover))
    await page.mouse.move(5, 5)
    await page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} .ap-unit-wrap`)).find((w) => w.textContent.includes('MacBook Air')).querySelector('.ap-unit').focus(), UNITS)
    const focused = await newwin('MacBook Air')
    check('K 键盘聚焦在线行 → 同样出现', !!focused && focused.opacity === '1', JSON.stringify(focused))
    const offlineHasBtn = await page.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} .ap-unit--off`)).some((r) => r.parentElement?.querySelector('.ap-unit-newwin')), UNITS)
    check('K 离线行没有悬停按钮', !offlineHasBtn)
    await page.mouse.move(rowBox.x, rowBox.y)
    await page.waitForTimeout(120)
    const hv = await newwin('MacBook Air')
    await page.mouse.click(hv.x, hv.y)
    let wc = await page.evaluate(() => window.__unitWinCalls.slice())
    check('K 点悬停按钮 → unitsOpenWindow(那台的 id)、面板关、不切换主窗', (await closedSoon(page)) && JSON.stringify(wc) === JSON.stringify([['window', 'u-mba']]) && !(await remoteState(page)).active, JSON.stringify(wc))
    // 离线行(展开折叠)的右键:两项照样可用
    await openPanel(page)
    if ((await page.evaluate((sel) => document.querySelector(`${sel} .ap-unit-fold`)?.getAttribute('aria-expanded'), UNITS)) === 'false') await page.click(`${UNITS} .ap-unit-fold`)
    const offCtx = async () => {
      if (!(await panelOpen(page))) await openPanel(page)
      if ((await page.evaluate((sel) => document.querySelector(`${sel} .ap-unit-fold`)?.getAttribute('aria-expanded'), UNITS)) === 'false') await page.click(`${UNITS} .ap-unit-fold`)
      await page.evaluate((sel) => {
        const row = document.querySelector(`${sel} .ap-unit--off`)
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }))
      }, UNITS)
      await page.waitForSelector('.ap-unit-ctx', { timeout: 3000 })
    }
    await offCtx()
    const offItems = await page.evaluate(() => Array.from(document.querySelectorAll('.ap-unit-ctx button')).map((b) => b.textContent.trim()))
    const offId = await page.evaluate((sel) => document.querySelector(`${sel} .ap-unit--off`).getAttribute('data-unit-id'), UNITS)
    check('K 离线行右键照样有「在新窗口打开」「添加到桌面」', offItems.includes('在新窗口打开') && offItems.includes('添加到桌面'), JSON.stringify(offItems))
    await page.click('.ap-unit-ctx [data-unit-act="window"]')
    await closedSoon(page)
    await offCtx()
    await page.click('.ap-unit-ctx [data-unit-act="desktop"]')
    await page.waitForFunction(() => window.__unitWinCalls.length >= 3, null, { timeout: 8000 }).catch(() => {})
    wc = await page.evaluate(() => window.__unitWinCalls.slice())
    check('K 离线行「在新窗口打开」→ unitsOpenWindow(离线那台)', JSON.stringify(wc[1]) === JSON.stringify(['window', offId]), JSON.stringify(wc))
    check('K「添加到桌面」→ 只交 id + 兜底名 + 画好的 PNG 图标,**不交名字**', JSON.stringify(wc[2]) === JSON.stringify(['desktop', offId, 'fallbackName,iconPng,id', 'png']), JSON.stringify(wc[2]))
    // 手输地址那行:没有右键菜单
    await page.evaluate(() => window.__runUnitRoute({ kind: 'addr', url: 'http://192.168.1.77:8791/' }))
    await openPanel(page)
    await page.evaluate((sel) => {
      const row = Array.from(document.querySelectorAll(`${sel} .ap-item`)).find((r) => r.textContent.includes('192.168.1.77'))
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }))
    }, UNITS)
    await page.waitForTimeout(200)
    check('K 手输地址那行没有右键(也就没有新窗口 / 桌面两项)', !(await page.evaluate(() => !!document.querySelector('.ap-unit-ctx'))))
    // 远程面开着时焦点在 webview 里,宿主收不到 Esc:再点一次头像收面板
    await page.click('.unitfr-avatar')
    await closedSoon(page)
    await page.evaluate(() => window.__unitRemote.getState().hide())
    await page.waitForTimeout(450) // 液滴缩回

    // ── J 管理 Unit… ──
    await openPanel(page)
    await clickUnit(page, '管理 Unit…')
    const tab = await page.evaluate(() => window.__forsionStore?.getState().settingsTab ?? null)
    check('J「管理 Unit…」→ 设置 › 设备、面板关', (await closedSoon(page)) && tab === 'units' && await page.evaluate(() => !!document.querySelector('.unitset-page')), String(tab))
    await page.evaluate(() => window.__forsionStore?.getState().closeSettings?.())

    // ── L 几何 ──
    for (const [h, z, many] of [[720, 1, false], [520, 1, true], [720, 1.1, true], [520, 1.1, true], [720, 1, true]]) {
      await page.setViewportSize({ width: 1200, height: h })
      await boot(page, many ? '&many' : '')
      if (z !== 1) await page.evaluate((v) => { document.body.style.zoom = String(v); window.dispatchEvent(new Event('forsion:uizoom')) }, z)
      await page.waitForTimeout(150)
      await openPanel(page)
      await page.waitForFunction((s) => document.querySelectorAll(`${s} .ap-item`).length >= 4, UNITS, { timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(250)
      const g = await geometry(page)
      const tag = `${1200}×${h} 缩放 ${z}${many ? ' · 20 台' : ''}`
      check(`L 不出视口、不压头像(${tag})`, inside(g), JSON.stringify(g))
      check(`L 宽 = 320 × 缩放(${tag})`, Math.abs(g.width - 320 * z) < 1.5, String(g.width))
      if (many) check(`L Unit 多了只滚 Unit 段:列表可滚、账号头 / 退出登录都在面板里、整张不滚(${tag})`, g.listScrolls && !g.bodyScrolls && g.headVisible && g.lastVisible && g.lastText === '退出登录', JSON.stringify(g))
      if (h === 720 && z === 1.1 && many) shots.push(await shot(page, 'zoom110'))
    }
    // 名册刷新后变高:打开时只有 2 台,刷新回来 20 台 → 重新夹位置
    await page.setViewportSize({ width: 1200, height: 720 })
    await boot(page)
    await openPanel(page)
    const before = await geometry(page)
    await page.evaluate(async () => {
      for (let i = 1; i <= 18; i++) window.__units.push({ id: `late-${i}`, name: `Late ${i}`, platform: 'linux', icon: null, online: true, lanUrl: null })
      await window.__roster.getState().refresh()
    })
    await page.waitForTimeout(300)
    const after = await geometry(page)
    check('L 名册刷新变高后重新夹位置(仍在视口内、不压头像、列表改为可滚)', after.bottom - after.top > before.bottom - before.top + 20 && inside(after) && after.listScrolls, JSON.stringify({ before: [before.top, before.bottom], after }))

    // ── M Ribbon 收起态(缺省形态:紧凑头像)──
    for (const [h, z] of [[720, 1], [520, 1], [720, 1.1], [520, 1.1]]) {
      await page.setViewportSize({ width: 1200, height: h })
      await boot(page, '&many', { expanded: false })
      if (z !== 1) await page.evaluate((v) => { document.body.style.zoom = String(v); window.dispatchEvent(new Event('forsion:uizoom')) }, z)
      await page.waitForTimeout(150)
      await openPanel(page)
      await page.waitForFunction((s) => document.querySelectorAll(`${s} .ap-item`).length >= 4, UNITS, { timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(250)
      const g = await geometry(page)
      const tag = `收起态 1200×${h} 缩放 ${z} · 20 台`
      check(`M 不出视口、不压头像、只滚 Unit 段(${tag})`, inside(g) && Math.abs(g.width - 320 * z) < 1.5 && g.listScrolls && !g.bodyScrolls && g.lastVisible, JSON.stringify(g))
    }
    await page.setViewportSize({ width: 1200, height: 720 })
    await boot(page, '', { expanded: false })
    await openPanel(page)
    shots.push(await shot(page, 'collapsed'))
    await page.keyboard.press('Escape')
    await closedSoon(page)
    // 正看着别的设备:真点击头像不许把远程面踢回本机(远程面会把 .rb-slot 上的点击当「回本机」);
    // 面板画在远程面之上,真点击「这台电脑」那一行能点到(不被远程面拦)并回到本机
    await page.evaluate(() => window.__runUnitRoute({ kind: 'unit', id: 'u-mba', name: 'MacBook Air', icon: '🦊', platform: 'darwin', via: 'tunnel' }))
    await page.waitForTimeout(150)
    await openPanel(page)
    const rM = await remoteState(page)
    check('M 收起态:正看着别的设备时点头像 → 远程面还在、面板打开', rM.active && (await panelOpen(page)), JSON.stringify(rM))
    shots.push(await shot(page, 'collapsed-viewing'))
    const onTop = await page.evaluate(() => {
      const row = document.querySelector('[data-unit-local]')
      const b = row.getBoundingClientRect()
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
      return !!hit && row.contains(hit)
    })
    await page.click('[data-unit-local]', { timeout: 3000 })
    const rM2 = await remoteState(page)
    check('M 面板压在远程面之上,真点击「这台电脑」→ 回到本机、面板关', onTop && (await closedSoon(page)) && !rM2.active, JSON.stringify({ onTop, rM2 }))

    // ── N 整窗的框(UNIT_SURFACE_WHOLE):左下角宿主头像 + 角标、标题条胶囊、失败态与回落、记住的通路、弹窗让路 ──
    const fire = (name, props = {}) => page.evaluate(([n, p]) => { const e = new Event(n); Object.assign(e, p); document.querySelector('.unitrs-web').dispatchEvent(e) }, [name, props])
    const frameAvatar = () => page.evaluate(() => {
      const a = document.querySelector('.unitfr-avatar')
      if (!a) return null
      const r = a.getBoundingClientRect()
      return { x: r.left, y: r.top, w: r.width, h: r.height, visible: getComputedStyle(a).visibility === 'visible', badge: a.querySelector('.unitfr-badge')?.textContent ?? null }
    })
    for (const z of [1, 1.1]) {
      await page.setViewportSize({ width: 1200, height: 720 })
      await boot(page, '', { expanded: false })
      if (z !== 1) await page.evaluate((v) => { document.body.style.zoom = String(v); window.dispatchEvent(new Event('forsion:uizoom')) }, z)
      await page.waitForTimeout(150)
      const local = await page.evaluate(() => { const r = document.querySelector('.ribbon-account').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
      const before = await frameAvatar()
      await page.evaluate(() => window.__runUnitRoute({ kind: 'unit', id: 'u-mba', name: 'MacBook Air', icon: '🦊', platform: 'darwin', via: 'tunnel' }))
      await page.waitForSelector('.unitfr-avatar', { timeout: 5000 })
      const fa = await frameAvatar()
      const d = { dx: +(fa.x - local.x).toFixed(2), dy: +(fa.y - local.y).toFixed(2), dw: +(fa.w - local.w).toFixed(2) }
      check(`N 宿主头像盖在本机折叠态账号槽上(差 ≤ 1px,缩放 ${z})`, Math.abs(d.dx) <= 1 && Math.abs(d.dy) <= 1 && Math.abs(d.dw) <= 1, JSON.stringify({ d, local, fa }))
      if (z === 1) {
        check('N 角标只在远程面激活时出现(那台的图标)', before === null && fa.visible && fa.badge === '🦊', JSON.stringify({ before, fa }))
        await page.click('.unitfr-avatar')
        await page.waitForSelector(POP, { timeout: 5000 })
        await page.waitForTimeout(450)
        rows = await readUnits(page)
        const anchored = await page.evaluate(() => {
          const el = document.querySelector('.account-pop'), p = el.getBoundingClientRect(), a = document.querySelector('.unitfr-avatar').getBoundingClientRect()
          return { gap: +(a.top - p.bottom).toFixed(2), h: +p.height.toFixed(2), offsetH: el.offsetHeight }
        })
        const mbaN = rows.find((r) => r.name === 'MacBook Air')
        // 缝:不压头像(≥ -0.5),也不离开头像(≤ 12 = DESIGN §3「液滴展开」源与面板的缝上限)。
        // 账号面板 11-28 改成跟随锚点后,往上开也留 OverlayAt 的 gap(AccountCard 传 4,同往下开的那 4px),
        // 本机头像那边早就是这样;这里原来按贴边写的 < 2,从那时起一直红。落位按取整的 offsetHeight 算、矩形按真实高度量,
        // 会差零点几像素(实测 3.7),所以别把缝钉成一个常数。
        check('N 点宿主头像 → 本机账号面板,锚在这枚头像上、打勾的是那台', mbaN?.check && !rows.find((r) => !r.sec && r.name === '这台电脑').check && anchored.gap >= -0.5 && anchored.gap <= 12, JSON.stringify({ anchored, mbaN }))
        shots.push(await shot(page, 'frame-panel'))
        await page.click('.unitfr-avatar')
        check('N 再点宿主头像 → 面板收起', await closedSoon(page))
        check('N 看着别的设备时本机弹窗 / 上手提示让路(popupQueue.blocked)', await page.evaluate(() => window.__popupQueue.getState().blocked))
        await page.click('.unitfr-back')
        await page.waitForTimeout(150)
        const afterBack = await frameAvatar()
        check('N 回到本机:角标(连同宿主头像)收起,弹窗不再挡', !afterBack?.visible && !(await page.evaluate(() => window.__popupQueue.getState().blocked)), JSON.stringify(afterBack))
      }
    }
    await page.evaluate(() => { document.body.style.zoom = ''; window.dispatchEvent(new Event('forsion:uizoom')) })

    // 记住的通路:设置页明确点「直连」且加载成功 → 记下;面板灰字跟着写「在线 · 直连」,点下去走直连
    await page.evaluate(() => localStorage.removeItem('forsion_unit_via:u-mba'))
    await page.evaluate(() => window.__runUnitRoute({ kind: 'unit', id: 'u-mba', name: 'MacBook Air', icon: '🦊', platform: 'darwin', via: 'lan', lanUrl: 'http://192.168.1.20:8791', explicit: true }))
    await page.waitForTimeout(100)
    await fire('did-fail-load', { errorCode: -3, isMainFrame: true }) // ABORTED 不算失败
    await fire('did-finish-load')
    const remembered = await page.evaluate(() => localStorage.getItem('forsion_unit_via:u-mba'))
    check('A 设置页明确选的直连、加载成功 → 记住(-3 ABORTED 不算失败)', remembered === 'lan', String(remembered))
    await page.click('.unitfr-back')
    await openPanel(page)
    rows = await readUnits(page)
    check('A 记住直连 + 探针通 → 面板灰字「在线 · 直连」', rows.find((r) => r.name === 'MacBook Air')?.state === '在线 · 直连', JSON.stringify(rows.find((r) => r.name === 'MacBook Air')))
    await clickUnit(page, 'MacBook Air')
    const rLan = await remoteState(page)
    check('A 点它 → 走直连', rLan.key === 'u-mba:lan' && rLan.src === 'http://192.168.1.20:8791/', JSON.stringify(rLan))
    // 主框架加载失败 → 这台在线 → 出声改走中转
    await fire('did-fail-load', { errorCode: -105, isMainFrame: true })
    await page.waitForTimeout(150)
    const rFb = await remoteState(page)
    check('A 直连加载失败、这台在线 → 自动改走中转', rFb.active && rFb.key === 'u-mba:tunnel' && rFb.src.endsWith('/api/units/u-mba/proxy/'), JSON.stringify(rFb))
    check('A 面板行自己走出来的 / 回落的中转不算「选」,记住的仍是直连', (await page.evaluate(() => localStorage.getItem('forsion_unit_via:u-mba'))) === 'lan')
    // 中转也失败 → 宿主画的失败态
    await fire('did-fail-load', { errorCode: -105, isMainFrame: true })
    await page.waitForSelector('.unitfr-fail', { timeout: 3000 }).catch(() => {})
    const failA = await page.evaluate(() => ({ text: document.querySelector('.unitfr-fail')?.textContent ?? '', avatar: getComputedStyle(document.querySelector('.unitfr-avatar')).visibility }))
    check('B5 中转还失败 →「连不上这台设备」+ 重试 + 回到这台电脑,头像照常', failA.text === '连不上这台设备重试回到这台电脑' && failA.avatar === 'visible', JSON.stringify(failA))
    shots.push(await shot(page, 'frame-fail'))
    await page.evaluate(() => { document.querySelector('.unitrs-web').__beforeRetry = 1 })
    await page.click('.unitfr-fail .btn.primary')
    await page.waitForTimeout(150)
    // 「重挂」= 换了一个新的 webview 节点(旧节点上的记号不在了),不是只看节点还在(Codex 评审:原断言去掉重挂也会过)
    check('B5 重试 → 失败态收起、页面重挂', !(await page.evaluate(() => !!document.querySelector('.unitfr-fail'))) && (await page.evaluate(() => { const w = document.querySelector('.unitrs-web'); return !!w && w.__beforeRetry !== 1 })))
    await fire('render-process-gone')
    await page.waitForSelector('.unitfr-fail', { timeout: 3000 }).catch(() => {})
    const crash = await page.evaluate(() => document.querySelector('.unitfr-fail-title')?.textContent ?? '')
    check('B5 渲染进程没了 → 失败态', crash === '这台设备的页面停止响应了', crash)
    await page.click('.unitfr-fail .btn:not(.primary)')
    await page.waitForTimeout(150)
    check('B5 失败态里「回到这台电脑」可点 → 回本机', !(await remoteState(page)).active)
    // 记住直连、这次探针不通 → 灰字「在线 · 中转」,点下去走中转
    await page.evaluate(async () => { window.tangu.unitsProbeLan = async () => null; await window.__roster.getState().refresh(); await new Promise((r) => setTimeout(r, 50)) })
    await openPanel(page)
    rows = await readUnits(page)
    check('A 记住直连、这次探针不通 → 灰字「在线 · 中转」', rows.find((r) => r.name === 'MacBook Air')?.state === '在线 · 中转', JSON.stringify(rows.find((r) => r.name === 'MacBook Air')))
    await clickUnit(page, 'MacBook Air')
    check('A 点它 → 这次走中转', (await remoteState(page)).key === 'u-mba:tunnel')
    await page.evaluate(() => { window.__unitRemote.getState().hide(); localStorage.removeItem('forsion_unit_via:u-mba') })

    // ── R 回到本机以后,迟到的东西不许把远程面重新打开;同一张已加载的页面被明确选中要记住(Codex 评审三条)──
    const lanRoute = { kind: 'unit', id: 'u-mba', name: 'MacBook Air', icon: '🦊', platform: 'darwin', via: 'lan', lanUrl: 'http://192.168.1.20:8791' }
    const tunRoute = { kind: 'unit', id: 'u-mba', name: 'MacBook Air', icon: '🦊', platform: 'darwin', via: 'tunnel' }
    // R1 直连页还没加载完就回本机,保活在暗处的页面这时才失败:不回落、不激活;用户回到这台才回落中转
    await page.evaluate((r) => window.__runUnitRoute(r), lanRoute)
    await page.waitForTimeout(100)
    await page.click('.unitfr-back')
    await page.waitForTimeout(100)
    await fire('did-fail-load', { errorCode: -105, isMainFrame: true })
    await page.waitForTimeout(200)
    const rHid = await remoteState(page)
    check('R1 保活在暗处的页面加载失败 → 不把人拽回设备页、目标不换', !rHid.active && rHid.key === 'u-mba:lan', JSON.stringify(rHid))
    await page.evaluate((r) => window.__runUnitRoute(r), lanRoute)
    await page.waitForTimeout(200)
    const rBackIn = await remoteState(page)
    check('R1 用户回到那台 → 这时才回落中转', rBackIn.active && rBackIn.key === 'u-mba:tunnel', JSON.stringify(rBackIn))
    // R2 正看着 A,选了 B 的 P2P,打洞期间回本机:迟到的成功回包 / 失败回落都不再打开远程面
    for (const how of ['res', 'rej']) {
      await page.evaluate(() => { window.__p2p = {}; window.tangu.unitsP2pOpen = () => new Promise((res, rej) => { window.__p2p.res = res; window.__p2p.rej = rej }) })
      await page.evaluate((r) => window.__runUnitRoute(r), tunRoute)
      await page.waitForTimeout(100)
      await page.evaluate(() => window.__runUnitRoute({ kind: 'unit', id: 'u-b', name: 'B', platform: 'darwin', via: 'p2p' }))
      await page.waitForTimeout(50)
      await page.click('.unitfr-back')
      await page.evaluate((h) => { if (h === 'res') window.__p2p.res({ url: 'http://127.0.0.1:47123/' }); else window.__p2p.rej(new Error('打洞超时(桩)')) }, how)
      await page.waitForTimeout(200)
      const rP = await remoteState(page)
      check(`R2 打洞期间回到本机 → 迟到的${how === 'res' ? '成功回包' : '失败回落'}不再打开远程面`, !rP.active && rP.key === 'u-mba:tunnel', JSON.stringify(rP))
    }
    // R3 不是明确选的直连加载成功 → 不记;同一张已加载的页面随后在设置页被明确点中 → 不重载也记住
    await page.evaluate(() => localStorage.removeItem('forsion_unit_via:u-mba'))
    await page.evaluate((r) => window.__runUnitRoute(r), lanRoute)
    await page.waitForTimeout(100)
    await fire('did-finish-load')
    check('R3 不是明确选的 → 加载成功也不记', (await page.evaluate(() => localStorage.getItem('forsion_unit_via:u-mba'))) === null)
    await page.evaluate(() => { document.querySelector('.unitrs-web').__same = 1 })
    await page.evaluate((r) => window.__runUnitRoute({ ...r, explicit: true }), lanRoute)
    await page.waitForTimeout(150)
    const same = await page.evaluate(() => ({ kept: document.querySelector('.unitrs-web').__same === 1, via: localStorage.getItem('forsion_unit_via:u-mba') }))
    check('R3 同一张已加载成功的页面被明确选中 → 不重载也记住', same.kept && same.via === 'lan', JSON.stringify(same))
    await page.evaluate(() => { window.__unitRemote.getState().hide(); localStorage.removeItem('forsion_unit_via:u-mba') })

    // ── 截图:深色 / 青绿 / 英文 ──
    for (const [extra, name, opts] of [['&dark', 'dark', {}], ['&skin=teal', 'teal', {}], ['&lang=en', 'en', { locale: 'en-US' }]]) {
      const p2 = await browser.newPage({ locale: opts.locale || 'zh-CN', viewport: { width: 1200, height: 720 } })
      p2.on('pageerror', (e) => console.log('[pageerror]', e.message))
      await p2.addInitScript(() => localStorage.clear())
      await boot(p2, extra)
      await openPanel(p2)
      await p2.waitForFunction((s) => document.querySelectorAll(`${s} .ap-item`).length >= 4, UNITS, { timeout: 5000 }).catch(() => {})
      if (name === 'en') {
        const en = await readUnits(p2)
        const enNames = en.map((r) => (r.sec ? `#${r.name}` : r.name))
        check('英文:This computer / My devices / Online · Relay / Online · Direct / 1 offline / Manage Units…',
          JSON.stringify(enNames) === JSON.stringify(['#This computer', 'This computer', '#My devices', 'MacBook Air', '客厅 mini', '1 offline', 'Manage Units…']) && en[3].state === 'Online · Relay' && en[4].state === 'Online · Direct', JSON.stringify({ enNames, s: en[3]?.state }))
      }
      shots.push(await shot(p2, name))
      await p2.close()
    }

    // ── K2 本机不进自己的列表(互联关着:unitId null,selfUnitId 认得出)──
    const ps = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
    await ps.addInitScript(() => localStorage.clear())
    await boot(ps, '&self')
    await openPanel(ps)
    await ps.click(`${UNITS} .ap-unit-fold`).catch(() => {})
    const selfPanel = await ps.evaluate((s) => document.querySelector(s)?.textContent ?? '', UNITS)
    await ps.evaluate((s) => { const b = Array.from(document.querySelectorAll(`${s} .ap-item`)).find((r) => r.textContent.includes('管理 Unit')); b.click() }, UNITS)
    await ps.waitForSelector('.unitset-page', { timeout: 5000 }).catch(() => {})
    await ps.waitForTimeout(400)
    const selfSettings = await ps.evaluate(() => document.querySelector('.unitset-list')?.textContent ?? '')
    check('K2 本机(selfUnitId)不出现在面板、也不出现在设置 › 设备', !selfPanel.includes('本机自己') && selfPanel.includes('MacBook Air') && !!selfSettings && !selfSettings.includes('本机自己'), JSON.stringify({ panel: selfPanel.slice(0, 80), settings: selfSettings.slice(0, 80) }))
    await ps.close()

    // ── S 别人共享给当前账号的 Unit(&shared)──
    for (const [extra, lang] of [['&shared', 'zh'], ['&shared&lang=en', 'en'], ['&shared&dark', 'zh']]) {
      const pq = await browser.newPage({ locale: lang === 'en' ? 'en-US' : 'zh-CN', viewport: { width: 1200, height: 720 } })
      pq.on('pageerror', (e) => console.log('[pageerror]', e.message))
      await pq.addInitScript(() => localStorage.clear())
      await boot(pq, extra)
      await openPanel(pq)
      await pq.waitForSelector(`${UNITS} [data-unit-shared]`, { timeout: 5000 }).catch(() => {})
      const read = () => pq.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} .ap-sec, ${sel} .ap-item`)).map((n) => ({
        sec: n.classList.contains('ap-sec') ? n.textContent.trim() : null, shared: n.hasAttribute('data-unit-shared'), id: n.getAttribute('data-unit-id'), tag: n.tagName,
        name: (n.querySelector('.ap-unit-name') ?? n).textContent.trim(), state: n.querySelector('.ap-unit-state')?.textContent.trim() ?? '', current: n.getAttribute('aria-current') === 'true', check: !!n.querySelector('.ap-unit-check'),
      })), UNITS)
      const all = await read()
      if (extra === '&shared') {
        const secs = all.filter((r) => r.sec).map((r) => r.sec)
        const sh = all.filter((r) => r.shared)
        const idx = (t) => all.findIndex((r) => r.sec === t)
        check('S1 「我的设备」之后按组分:星河工作室(三行)、Lab(一行,只有英文标题 → 回落英文);坏行丢掉',
          secs.join('|') === '这台电脑|我的设备|星河工作室|Lab' && idx('星河工作室') > all.findIndex((r) => r.name === '离线 1 台')
          && JSON.stringify(sh.map((r) => r.name)) === JSON.stringify(['工作室 Unit', '插件那台', '只读那台', 'Lab box']) && !all.some((r) => r.name === 'broken row'), JSON.stringify({ secs, names: sh.map((r) => r.name) }))
        check('S2 行尾灰字按语言 + 休眠中字样;离线的共享行不折进「离线 N 台」',
          sh[0].state === '管理员 · 休眠中' && sh[1].state === '管理员' && sh[2].state === '成员' && sh[3].state === 'Admin', JSON.stringify(sh.map((r) => r.state)))
        check('S3 能进的是按钮;要开的插件没装 / 没给 open 的不是按钮(点不动)', sh[0].tag === 'BUTTON' && sh[1].tag === 'DIV' && sh[2].tag === 'DIV' && sh[3].tag === 'BUTTON', JSON.stringify(sh.map((r) => r.tag)))
        // 右键:能进的只有「切换到这台」;点不动的没有菜单;悬停没有「在新窗口打开」
        await pq.click(`${UNITS} [data-unit-shared][data-unit-id="s-studio-0001"]`, { button: 'right' })
        await pq.waitForTimeout(300)
        const items = await pq.evaluate(() => Array.from(document.querySelectorAll('.ap-unit-ctx [role="menuitem"]')).map((b) => b.textContent.trim()))
        await pq.keyboard.press('Escape'); await pq.waitForTimeout(200)
        await pq.click(`${UNITS} [data-unit-shared][data-unit-id="s-biz-00002"]`, { button: 'right' })
        await pq.waitForTimeout(300)
        const inertMenu = await pq.locator('.ap-unit-ctx').count()
        await pq.hover(`${UNITS} [data-unit-shared][data-unit-id="s-studio-0001"]`)
        const newwin = await pq.evaluate((sel) => !!document.querySelector(`${sel} [data-unit-shared]`)?.closest('.ap-unit-wrap'), UNITS)
        check('S4 右键能进的行只有「切换到这台」;点不动的行没有菜单;没有悬停「在新窗口打开」', JSON.stringify(items) === JSON.stringify(['切换到这台']) && inertMenu === 0 && !newwin, JSON.stringify({ items, inertMenu, newwin }))
        // 点不动的行:点了面板还在、不切
        await pq.click(`${UNITS} [data-unit-shared][data-unit-id="s-plain-0003"]`)
        await pq.waitForTimeout(250)
        const stay = await pq.evaluate(() => ({ pop: !!document.querySelector('.account-pop'), active: window.__unitRemote.getState().active }))
        check('S5 点不动的行:点了面板还在、没有切走', stay.pop && !stay.active, JSON.stringify(stay))
        shots.push(await shot(pq, 'shared'))
        // 点能进的行 → 远程面目标 = 共享 key;再开面板那一行选中、「这台电脑」不勾
        await pq.click(`${UNITS} [data-unit-shared][data-unit-id="s-studio-0001"]`)
        await pq.waitForTimeout(300)
        const tg = await pq.evaluate(() => { const s = window.__unitRemote.getState(); return { active: s.active, key: s.target?.key, shared: !!s.target?.shared, pill: document.querySelector('.unitfr-pill')?.textContent ?? '' } })
        await openPanel(pq)
        const after = await read()
        const row = after.find((r) => r.id === 's-studio-0001')
        const local = after.find((r) => r.name === '这台电脑' && !r.sec)
        check('S6 点能进的行 → 整窗切到这台(目标是共享的、胶囊「名字 · 组标题」);再开面板那一行选中,「这台电脑」不勾',
          tg.active && tg.key === 's-studio-0001:shared' && tg.shared && tg.pill.includes('工作室 Unit星河工作室') && row?.current && row?.check && !local?.current, JSON.stringify({ tg, row, local }))
        // 没有绑定桥的端:进不去 → 失败态(不自己拼地址)
        const fail = await pq.evaluate(() => document.querySelector('.unitfr-fail')?.getAttribute('data-unitfr-state') ?? null)
        check('S7 这一端没有绑定桥(拿不到主进程给的地址)→ 画失败态、webview 停在空白页', fail === 'unreachable' && (await pq.evaluate(() => document.querySelector('.unitrs-web')?.getAttribute('src'))) === 'about:blank', JSON.stringify({ fail }))
      }
      if (lang === 'en') {
        const sh = all.filter((r) => r.shared)
        check('S8 英文:组标题 / 灰字 / 休眠字样走英文', all.some((r) => r.sec === 'Galaxy Studio') && sh[0].state === 'Admin · Asleep' && sh[2].state === 'Member', JSON.stringify(sh.map((r) => r.state)))
        shots.push(await shot(pq, 'shared-en'))
      }
      if (extra.includes('shared') && lang !== 'en') {
        // S9 点不动的行看得出来:名字用次要文字色(--text-muted)、光标不是手、悬停没有底色变化(浅色 / 深色各一遍)
        if (!(await pq.locator('.account-pop').count())) await openPanel(pq)
        const inertSel = `${UNITS} [data-unit-shared][data-unit-id="s-plain-0003"]`
        const look = () => pq.evaluate((sel) => {
          const n = document.querySelector(sel)
          const probe = document.createElement('span'); probe.style.color = 'var(--text-muted)'; n.parentElement.appendChild(probe)
          const muted = getComputedStyle(probe).color; probe.remove()
          const live = document.querySelector(sel.replace('s-plain-0003', 's-studio-0001'))
          const cs = getComputedStyle(n)
          return { name: getComputedStyle(n.querySelector('.ap-unit-name')).color, muted, live: getComputedStyle(live.querySelector('.ap-unit-name')).color, cursor: cs.cursor, bg: cs.backgroundColor }
        }, inertSel)
        await pq.mouse.move(2, 2); await pq.waitForTimeout(200)
        const rest = await look()
        await pq.hover(inertSel); await pq.waitForTimeout(250)
        const hov = await look()
        check(`S9 点不动的行(${extra.includes('dark') ? '深色' : '浅色'}):名字 = 次要文字色、和能进的行不同;光标不是手;悬停底色不变`,
          rest.name === rest.muted && rest.name !== rest.live && hov.cursor === 'default' && hov.bg === rest.bg, JSON.stringify({ rest, hov }))
        shots.push(await shot(pq, extra.includes('dark') ? 'shared-inert-dark' : 'shared-inert-light'))
      }
      if (extra.includes('dark')) shots.push(await shot(pq, 'shared-dark'))
      await pq.close()
    }

    // ── U 本机多 Unit(&local:window.tangu.localUnits 桩;主进程那半由 e2e:localunits 真跑)──
    const readLocal = (pg) => pg.evaluate(() => {
      const box = document.querySelector('[data-testid="account-units"]')
      return Array.from(box.querySelectorAll('.ap-sec, .ap-item, .ap-unit-note')).map((n) => {
        const go = n.querySelector('.ap-unit-go')
        const path = n.querySelector('.ap-unit-path')
        const name = n.querySelector('.ap-unit-name')
        const cs = name ? getComputedStyle(name) : null
        return {
          sec: n.classList.contains('ap-sec'), id: n.getAttribute('data-local-unit') ?? (n.hasAttribute('data-unit-local') ? 'default' : null),
          name: (name ?? n).textContent.trim(), tag: n.tagName, path: path?.textContent.trim() ?? '',
          go: !!go && getComputedStyle(go).visibility === 'visible' && Number(getComputedStyle(go).opacity) > 0.3,
          check: !!n.querySelector('.ap-unit-check'), current: n.getAttribute('aria-current') === 'true',
          inert: n.classList.contains('ap-unit--inert'), nameColor: cs?.color ?? '',
          rowFits: n.scrollWidth <= n.clientWidth + 1, nameFits: !name || name.scrollWidth <= name.clientWidth + 1,
          pathCut: !!path && path.scrollWidth > path.clientWidth + 1, note: n.classList.contains('ap-unit-note'), add: n.hasAttribute('data-local-add'),
        }
      })
    })
    const menuOf = (pg) => pg.evaluate(() => Array.from(document.querySelectorAll('.ap-unit-ctx [role="menuitem"]')).map((b) => b.textContent.trim()))
    const localCalls = (pg) => pg.evaluate(() => window.__localCalls.filter((c) => c[0] !== 'list'))
    const mutedOf = (pg) => pg.evaluate(() => { const p = document.createElement('span'); p.style.color = 'var(--text-muted)'; document.querySelector('.account-pop').appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c })
    const dialogBox = (pg) => pg.evaluate(() => {
      const d = document.querySelector('[data-lu-dialog]')
      if (!d) return null
      const r = d.getBoundingClientRect(), cs = getComputedStyle(d)
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: innerWidth, vh: innerHeight, bg: cs.backgroundColor, radius: cs.borderTopLeftRadius, title: d.querySelector('.dialog-title')?.textContent.trim() ?? '', location: d.querySelector('[data-lu="location"]')?.value ?? null, err: d.querySelector('.lu-err')?.textContent.trim() ?? '' }
    })
    for (const [variant, extra] of [['light', '&local'], ['dark', '&local&dark'], ['en', '&local&lang=en']]) {
      const pu = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
      pu.on('pageerror', (e) => console.log('[pageerror]', e.message))
      await pu.addInitScript(() => localStorage.clear())
      await boot(pu, extra)
      await openPanel(pu)
      await pu.waitForFunction(() => document.querySelectorAll('[data-local-unit]').length >= 4, null, { timeout: 5000 }).catch(() => {})
      const L = await readLocal(pu)
      const en = variant === 'en'
      const nm = en ? { lab: 'Experiments', demo: 'Client demo', old: 'Old backup', copy: 'Copied over', tc: 'This computer', md: 'My devices', add: 'Add Unit…', manage: 'Manage Units…' }
        : { lab: '实验用', demo: '客户演示', old: '旧备份', copy: '拷来的', tc: '这台电脑', md: '我的设备', add: '添加 Unit…', manage: '管理 Unit…' }
      const seq = L.map((r) => (r.sec ? `#${r.name}` : r.name))
      const want = [`#${nm.tc}`, nm.tc, nm.lab, nm.demo, nm.old, nm.copy, `#${nm.md}`]
      check(`U1 「这台电脑」组(${variant}):默认那一行 + 四个文件夹 Unit,之后才是「我的设备」;「添加 Unit…」紧挨在「管理 Unit…」上面`,
        JSON.stringify(seq.slice(0, 7)) === JSON.stringify(want) && seq.at(-2) === nm.add && seq.at(-1) === nm.manage, JSON.stringify(seq))
      const by = (id) => L.find((r) => r.id === id)
      const muted = await mutedOf(pu)
      check(`U2 行的构成(${variant}):灰字 = 路径 / 找不到 / 对不上;↗ 常驻在能开的行;找不到、对不上的整行变灰且不是按钮`,
        by('lu-lab').path === `~/Forsion Units/${nm.lab}` && by('lu-lab').go && by('lu-demo').go && by('lu-lab').tag === 'BUTTON'
          && by('lu-old').path === (en ? 'Folder not found' : '找不到这个文件夹') && by('lu-copy').path === (en ? "Folder doesn't match" : '文件夹对不上')
          && !by('lu-old').go && !by('lu-copy').go && by('lu-old').tag === 'DIV' && by('lu-old').inert && by('lu-old').nameColor === muted && by('lu-lab').nameColor !== muted
          && by('default').check && by('default').current,
        JSON.stringify(['lu-lab', 'lu-demo', 'lu-old', 'lu-copy', 'default'].map(by)))
      check(`U3 长路径从尾部省略、不撑出 320,名字完整(${variant})`, by('lu-demo').pathCut && L.every((r) => r.rowFits) && by('lu-demo').nameFits, JSON.stringify(by('lu-demo')))
      shots.push(await shot(pu, `local-${variant}`))

      // 右键:能开的五项;找不到的只有「从列表移除…」;Esc 只收菜单
      await pu.click('[data-local-unit="lu-demo"]', { button: 'right' })
      await pu.waitForTimeout(300)
      const items = await menuOf(pu)
      const want5 = en ? ['Open in window', 'Add to desktop', 'Name and icon…', 'Show in Finder', 'Remove from list…']
        : ['在自己的窗口打开', '添加到桌面', '改名字和图标…', '在访达中显示', '从列表移除…']
      const menuGeo = await pu.evaluate(() => { const r = document.querySelector('.ap-unit-ctx').getBoundingClientRect(); return { inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, danger: document.querySelector('.ap-unit-ctx [data-unit-act="remove"]').classList.contains('danger'), icons: document.querySelectorAll('.ap-unit-ctx [role="menuitem"] > svg').length, oneLine: (() => { const hs = Array.from(document.querySelectorAll('.ap-unit-ctx [role="menuitem"]')).map((b) => b.getBoundingClientRect().height); return Math.max(...hs) - Math.min(...hs) < 2 })() } })
      check(`U4 右键文件夹 Unit(${variant}):五项照方案、移除是危险色、每项都有图标、每项一行不折、菜单在视口里`, JSON.stringify(items) === JSON.stringify(want5) && menuGeo.inView && menuGeo.danger && menuGeo.icons === 5 && menuGeo.oneLine, JSON.stringify({ items, menuGeo }))
      await pu.mouse.move(1150, 40)
      shots.push(await shot(pu, `local-ctx-${variant}`))
      await pu.keyboard.press('Escape'); await pu.waitForTimeout(200)
      const escOk = await pu.evaluate(() => !document.querySelector('.ap-unit-ctx') && !!document.querySelector('.account-pop'))
      await pu.click('[data-local-unit="lu-old"]', { button: 'right' })
      await pu.waitForTimeout(250)
      const oldItems = await menuOf(pu)
      check(`U4 Esc 只收菜单;找不到的行右键只有「从列表移除…」(${variant})`, escOk && JSON.stringify(oldItems) === JSON.stringify([en ? 'Remove from list…' : '从列表移除…']), JSON.stringify({ escOk, oldItems }))
      await pu.keyboard.press('Escape'); await pu.waitForTimeout(150)
      if (variant === 'light') {
        // 键盘:找不到的行 Tab 停得住;Enter 开菜单(只有移除)、焦点进菜单;Esc 收菜单、焦点回到那一行
        await pu.focus('[data-local-unit="lu-old"]')
        await pu.keyboard.press('Enter'); await pu.waitForTimeout(250)
        const kb = await pu.evaluate(() => ({
          items: Array.from(document.querySelectorAll('.ap-unit-ctx [role="menuitem"]')).map((b) => b.textContent.trim()),
          focused: document.activeElement?.getAttribute('data-unit-act') ?? null,
        }))
        await pu.keyboard.press('Escape'); await pu.waitForTimeout(150)
        const back = await pu.evaluate(() => ({ row: document.activeElement?.getAttribute('data-local-unit') ?? null, menu: !!document.querySelector('.ap-unit-ctx'), pop: !!document.querySelector('.account-pop') }))
        check('U4k 找不到的行用键盘也到得了:Enter 开只有「从列表移除…」的菜单、焦点在它上面;Esc 收菜单、焦点回到那一行、面板还开着',
          JSON.stringify(kb.items) === JSON.stringify(['从列表移除…']) && kb.focused === 'remove' && back.row === 'lu-old' && !back.menu && back.pop, JSON.stringify({ kb, back }))
      }

      // 添加 Unit 对话框(真对话框的壳)
      await pu.click('[data-local-add]')
      await pu.waitForSelector('[data-lu-dialog="add"]', { timeout: 3000 })
      await pu.waitForTimeout(300)
      const closedForDialog = !(await panelOpen(pu))
      await pu.fill('[data-lu="name"]', en ? 'Lab 2' : '实验用 2')
      const d0 = await dialogBox(pu)
      check(`U5 「添加 Unit…」:面板收起、对话框有底色和圆角、在视口里,位置 = 缺省父目录/名字(${variant})`,
        closedForDialog && !!d0 && d0.bg !== 'rgba(0, 0, 0, 0)' && parseFloat(d0.radius) > 0 && d0.top >= 0 && d0.bottom <= d0.vh && d0.title === (en ? 'Add a Unit' : '添加 Unit')
          && d0.location === `~/Forsion Units/${en ? 'Lab 2' : '实验用 2'}`, JSON.stringify(d0))
      await pu.mouse.move(1150, 40)
      shots.push(await shot(pu, `local-add-${variant}`))
      if (variant === 'light') {
        // 图标:点开 emoji 选择,它盖在对话框之上、点得到;挑一个 → 图标钮换成它
        await pu.click('[data-lu="icon"]')
        await pu.waitForSelector('.amx-iconpick', { timeout: 3000 })
        const pickTop = await pu.evaluate(() => { const b = document.querySelector('.amx-iconpick-item'); const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { hit: !!hit && b.contains(hit), em: b.textContent } })
        await pu.click('.amx-iconpick-item')
        await pu.waitForTimeout(150)
        const iconNow = await pu.evaluate(() => document.querySelector('[data-lu="icon"]').textContent.trim())
        const stillOpen = await pu.evaluate(() => !!document.querySelector('[data-lu-dialog="add"]'))
        check('U6 名字旁的图标钮 = emoji 选择,盖在对话框之上点得到;挑了就换上,对话框还在', pickTop.hit && iconNow === pickTop.em && stillOpen, JSON.stringify({ pickTop, iconNow, stillOpen }))
        // 更改… → chooseParent;创建并打开 = create 再 open
        await pu.click('[data-lu="change"]')
        await pu.waitForTimeout(150)
        const d1 = await dialogBox(pu)
        await pu.click('[data-lu="create"]')
        await pu.waitForTimeout(400)
        const calls = await localCalls(pu)
        const created = calls.find((c) => c[0] === 'create')
        const opened = calls.find((c) => c[0] === 'open')
        const gone = await pu.evaluate(() => !document.querySelector('[data-lu-dialog]'))
        check('U7 「更改…」换父目录;「创建并打开」= create(名字、图标、父目录)再 open(新 id),对话框关掉',
          d1.location === '~/Desktop/实验用 2' && created?.[1]?.name === '实验用 2' && created?.[1]?.icon === pickTop.em && created?.[1]?.parentDir === '/Users/lin/Desktop' && opened?.[1] === 'lu-new-1' && gone,
          JSON.stringify({ d1: d1?.location, calls, gone }))
        await openPanel(pu)
        const after = await readLocal(pu)
        check('U7 新建的那台出现在「这台电脑」组里(onChanged 推过来)', after.some((r) => r.id === 'lu-new-1' && r.path === '~/Desktop/实验用 2'), JSON.stringify(after.filter((r) => r.id)))
        // 单击一行 = open(id),面板关
        await pu.click('[data-local-unit="lu-lab"]')
        const closedU8 = await closedSoon(pu)
        const c8 = (await localCalls(pu)).filter((c) => c[0] === 'open').map((c) => c[1])
        check('U8 单击文件夹 Unit = 在它自己的窗口打开(open(id)),面板关;这个窗口不切(远程面不动)', closedU8 && c8.at(-1) === 'lu-lab' && !(await remoteState(pu)).active, JSON.stringify(c8))
        // 打开已有的:duplicate_id 说人话;cancelled 不说话
        await openPanel(pu)
        await pu.click('[data-local-add]')
        await pu.waitForSelector('[data-lu-dialog="add"]')
        await pu.click('[data-lu-mode="existing"]')
        await pu.click('[data-lu="choose"]')
        await pu.waitForTimeout(250)
        const dup = await dialogBox(pu)
        await pu.mouse.move(1150, 40)
        shots.push(await shot(pu, 'local-existing-dup'))
        await pu.evaluate(() => { window.__localExisting = 'cancelled' })
        await pu.click('[data-lu="choose"]')
        await pu.waitForTimeout(250)
        const cancelled = await dialogBox(pu)
        check('U9 打开已有的:拷贝来的(duplicate_id)说「像是从另一个 Unit 拷贝出来的…暂时不能加入」;取消了不说话、对话框留着',
          dup?.err === '这个文件夹像是从另一个 Unit 拷贝出来的，两份会互相顶掉登录，暂时不能加入。' && cancelled && cancelled.err === '', JSON.stringify({ dup: dup?.err, cancelled: cancelled?.err }))
        await pu.keyboard.press('Escape'); await pu.waitForTimeout(200)
        // 添加到桌面:图标在渲染层画成 PNG 交过去(同 Space / 设备那套),还给兜底名
        await openPanel(pu)
        await pu.click('[data-local-unit="lu-demo"]', { button: 'right' })
        await pu.click('.ap-unit-ctx [data-unit-act="desktop"]')
        await pu.waitForTimeout(600)
        const desk = (await localCalls(pu)).filter((c) => c[0] === 'addToDesktop')
        check('U16 添加到桌面:addToDesktop(id, { iconPng: PNG, fallbackName }),面板收起', desk.length === 1 && desk[0][1] === 'lu-demo' && desk[0][2] === 'png' && desk[0][3] === 'Forsion 本机 Unit' && !(await panelOpen(pu)), JSON.stringify(desk))
        // 从列表移除…:确认框写明文件夹还在;确认 → remove(id),行没了
        await openPanel(pu)
        await pu.click('[data-local-unit="lu-demo"]', { button: 'right' })
        await pu.click('.ap-unit-ctx [data-unit-act="remove"]')
        await pu.waitForSelector('[data-local-unit-dialog="remove"] .dialog', { timeout: 3000 })
        const confirmText = await pu.evaluate(() => document.querySelector('[data-local-unit-dialog="remove"] .dialog').textContent)
        await pu.mouse.move(1150, 40)
        shots.push(await shot(pu, 'local-remove-confirm'))
        await pu.click('[data-local-unit-dialog="remove"] .dialog-btn[data-primary]')
        await pu.waitForTimeout(300)
        await openPanel(pu)
        const afterRm = await readLocal(pu)
        const rmCalls = (await localCalls(pu)).filter((c) => c[0] === 'remove')
        check('U10 从列表移除…:先确认(「只是从列表里拿掉,文件夹和里面的数据都还在」),确认后 remove(id)、行没了',
          confirmText.includes('只是从列表里拿掉，文件夹和里面的数据都还在。') && rmCalls.length === 1 && rmCalls[0][1] === 'lu-demo' && !afterRm.some((r) => r.id === 'lu-demo'), JSON.stringify({ rmCalls }))
      }
      await pu.close()
    }
    // 名册读不出 / list 抛错:一行灰字,不列行,「添加 Unit…」还在
    for (const mode of ['unreadable', 'failed']) {
      const pr = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
      await pr.addInitScript(() => localStorage.clear())
      await boot(pr, `&local=${mode}`)
      await openPanel(pr)
      await pr.waitForTimeout(250)
      const L = await readLocal(pr)
      check(`U11 名册${mode === 'failed' ? ' list() 抛错' : '读不出'}:「这台电脑」组里一行「读不出本机 Unit 列表」,不列文件夹 Unit,「添加 Unit…」还在`,
        L.some((r) => r.note && r.name === '读不出本机 Unit 列表') && !L.some((r) => r.id && r.id !== 'default') && L.some((r) => r.add), JSON.stringify(L.map((r) => r.name)))
      if (mode === 'unreadable') shots.push(await shot(pr, 'local-unreadable'))
      await pr.close()
    }
    // 在文件夹 Unit 里:默认那一行不勾、带 ↗、点它 = open('default');自己那一行打勾、右键没有「打开」「移除」;头像带角标
    {
      const ps = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
      await ps.addInitScript(() => localStorage.clear())
      await boot(ps, '&local=self')
      await ps.waitForSelector('[data-local-badge] .unitfr-badge', { timeout: 5000 }).catch(() => {})
      const badge = await ps.evaluate(() => { const b = document.querySelector('.account-card [data-local-badge] .unitfr-badge'); const a = document.querySelector('.account-card .account-avatar'); if (!b || !a) return null; const rb = b.getBoundingClientRect(), ra = a.getBoundingClientRect(); return { w: rb.width, right: rb.right - ra.right, bottom: rb.bottom - ra.bottom } })
      await openPanel(ps)
      await ps.waitForTimeout(200)
      const L = await readLocal(ps)
      const def = L.find((r) => r.id === 'default'), me = L.find((r) => r.id === 'lu-lab')
      await ps.click('[data-local-unit="lu-lab"]', { button: 'right' })
      await ps.waitForTimeout(250)
      const items = await menuOf(ps)
      await ps.mouse.move(1150, 40)
      shots.push(await shot(ps, 'local-self'))
      await ps.keyboard.press('Escape'); await ps.waitForTimeout(150)
      await ps.click('[data-unit-local]')
      await ps.waitForTimeout(250)
      const opened = (await localCalls(ps)).filter((c) => c[0] === 'open').map((c) => c[1])
      check('U12 在文件夹 Unit 里:默认那一行不勾、带 ↗,点它 = 叫出默认那台(open(\'default\'));自己那一行打勾',
        def && !def.check && def.go && me?.check && me.current && opened.at(-1) === 'default', JSON.stringify({ def, me, opened }))
      check('U12 自己那一行右键:没有「在自己的窗口打开」也没有「从列表移除…」', JSON.stringify(items) === JSON.stringify(['添加到桌面', '改名字和图标…', '在访达中显示']), JSON.stringify(items))
      check('U13 文件夹 Unit 里头像右下角叠这台 Unit 的图标(同远端 Unit 的角标几何)', !!badge && badge.w > 10 && badge.right > 0 && badge.right < 6 && badge.bottom > 0 && badge.bottom < 6, JSON.stringify(badge))
      await ps.close()
    }
    // 没有 Extend(没登录、没名册、没设备桥):点头像照样开面板,只有「这台电脑」组
    {
      const pn = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
      await pn.addInitScript(() => localStorage.clear())
      await boot(pn, '&local&noext').catch(() => {}) // 卡没挂上时 boot 等不到头像:别在这里抛,交给下面 U14a 判红
      // 账号卡跟产品同一个判别式挂(accountCardWanted):没 Extend 时只靠本机多 Unit —— 判别式漏了这一支,卡就整张没了
      const card = await pn.waitForSelector('.account-card, .ribbon-account', { timeout: 2000 }).then(() => pn.evaluate(() => {
        const c = document.querySelector('.account-card, .ribbon-account')
        return { cls: c.className, name: c.querySelector('.account-name')?.textContent.trim() ?? null, text: c.textContent, title: c.getAttribute('title') }
      })).catch(() => null)
      check('U14a 没有 Extend、没登录:头像卡照样挂上,写「未登录」,不写「登录 Forsion / 点击登录」(登录通道不在)',
        !!card && (card.name === null || card.name === '未登录') && !card.text.includes('点击登录') && !card.text.includes('登录 Forsion') && card.title === '未登录', JSON.stringify(card))
      shots.push(await shot(pn, 'local-noext-card'))
      if (card) {
        await openPanel(pn)
        await pn.waitForTimeout(250)
      }
      const L = card ? await readLocal(pn) : []
      const pop = await pn.evaluate(() => {
        const p = document.querySelector('.account-pop')
        if (!p) return null
        return {
          head: p.querySelector('.ap-name')?.textContent.trim() ?? '',
          // 头部下面什么都没有时不留分隔线(孤零零一条线贴着面板底边)
          headLine: (() => { const h = p.querySelector('.ap-head'); return h && !h.nextElementSibling ? getComputedStyle(h).borderBottomWidth : 'n/a' })(),
          items: Array.from(p.querySelectorAll(':scope > .ap-item, :scope > button.ap-item')).map((b) => b.textContent.trim()),
          text: p.textContent,
          add: !!p.querySelector('[data-local-add]'),
        }
      })
      check('U14 没有 Extend、没登录:点头像开面板(不直接去登录),只有「这台电脑」组 + 添加 Unit…;头部写「未登录」,没有点了没反应的登录行,也不留孤零零的分隔线',
        !!pop && L.filter((r) => r.sec).map((r) => r.name).join('|') === '这台电脑' && L.filter((r) => r.id && r.id !== 'default').length === 4
          && pop.add && pop.head === '未登录' && !pop.text.includes('登录 Forsion') && pop.headLine === '0px', JSON.stringify({ L: L.map((r) => r.name), pop }))
      if (pop) shots.push(await shot(pn, 'local-noext'))
      await pn.close()
    }
    // 几何:本机组 + 20 台设备,矮窗 × 110%,仍只滚 Unit 段
    {
      const pg = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 520 } })
      await pg.addInitScript(() => localStorage.clear())
      await boot(pg, '&local&many')
      await pg.evaluate(() => { document.body.style.zoom = '1.1'; window.dispatchEvent(new Event('forsion:uizoom')) })
      await pg.waitForTimeout(150)
      await openPanel(pg)
      await pg.waitForTimeout(300)
      const g = await geometry(pg)
      check('U15 本机组 + 20 台设备(1200×520 · 缩放 1.1):不出视口、不压头像,只滚 Unit 段', inside(g) && g.listScrolls && !g.bodyScrolls && g.lastVisible, JSON.stringify(g))
      await pg.close()
    }

    // ── K web ──
    const pw = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
    await pw.addInitScript(() => localStorage.clear())
    await boot(pw, '&web')
    await openPanel(pw)
    const web = await pw.evaluate(() => ({ units: !!document.querySelector('[data-testid="account-units"]'), wide: !!document.querySelector('.account-pop--units'), text: document.querySelector('.account-pop').textContent }))
    check('K web 主入口:账号面板里没有 Unit 段', !web.units && !web.wide && !web.text.includes('管理 Unit'), JSON.stringify({ units: web.units, wide: web.wide }))
    await pw.close()

    // ── W 网页主入口 × 运营方的公共 Unit 名册(&entries,AccountWebEntrySection) ──
    const ENTRIES = '[data-testid="account-web-entries"]'
    const webPage = async (q, opts = {}) => {
      const p = await browser.newPage({ locale: opts.lang === 'en' ? 'en-US' : 'zh-CN', viewport: { width: 1200, height: 720 } })
      await p.addInitScript(() => localStorage.clear())
      // 点过去 = 整页去另一个入口:接住那个域名,只看地址
      await p.context().route('https://other.example.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>other entry</p>' }))
      await boot(p, `&web${q}`)
      await openPanel(p)
      await p.waitForTimeout(300)
      return p
    }
    const entryView = (p) => p.evaluate((sel) => {
      const sec = document.querySelector(sel)
      const rows = [...document.querySelectorAll(`${sel} [data-web-entry]`)].map((b) => ({ id: b.getAttribute('data-web-entry'), current: b.getAttribute('aria-current') === 'true', text: b.textContent, check: !!b.querySelector('.ap-unit-check') }))
      const pop = document.querySelector('.account-pop')
      return { sec: !!sec, units: !!document.querySelector('[data-testid="account-units"]'), wide: pop?.classList.contains('account-pop--units') ?? false,
        first: pop?.querySelector('.ap-body > :first-child')?.getAttribute('data-testid') ?? null, title: sec?.querySelector('.ap-sec')?.textContent ?? null,
        rows, note: sec?.querySelector('.ap-unit-note')?.textContent ?? null, text: pop?.textContent ?? '' }
    }, ENTRIES)
    {
      const p = await webPage('&entries')
      const v = await entryView(p)
      check('W 名册两行、本页在里面 → 面板最上面一段「公共岛」,宽面板;没有「这台电脑 / 管理 Unit…」',
        v.sec && v.wide && v.first === 'account-web-entries' && v.title === '公共岛' && !v.units && !v.text.includes('管理 Unit') && !v.text.includes('这台电脑'), JSON.stringify(v))
      check('W 当前那行(深链接也算在入口里)打勾、不写灰字;另一行写「在线 · 地点」',
        v.rows.length === 2 && v.rows[0].current && v.rows[0].check && v.rows[0].text === '默认' && !v.rows[1].current && v.rows[1].text.includes('在线 · 远方'), JSON.stringify(v.rows))
      shots.push(await shot(p, 'W-entries'))
      // 悬停另一行 → ↗ 在新标签页打开(带切换标记)
      await p.hover('[data-web-entry="entry:other"]')
      await p.waitForTimeout(250)
      const nw = await p.evaluate(() => { const b = document.querySelector('.ap-unit-wrap:hover .ap-unit-newwin'); return b ? { op: getComputedStyle(b).opacity, title: b.getAttribute('title') } : null })
      check('W 悬停另一行 → 行尾出现「在新标签页打开」', !!nw && nw.op === '1' && nw.title === '在新标签页打开', JSON.stringify(nw))
      const [popup] = await Promise.all([p.context().waitForEvent('page', { timeout: 5000 }).catch(() => null), p.click('.ap-unit-wrap:hover .ap-unit-newwin')])
      if (popup) await popup.waitForURL('https://other.example.com/**', { timeout: 5000 }).catch(() => {})
      const popUrl = popup ? popup.url() : 'no popup'
      check('W 点 ↗ → 新标签页开另一个入口(带 unit-switch=1),本页不动', /^https:\/\/other\.example\.com\/web\/\?unit-switch=1$/.test(popUrl) && p.url().includes('harness.html'), popUrl)
      if (popup) await popup.close()
      // 点当前那行:不跳
      await p.click('[data-web-entry="entry:home"]')
      await p.waitForTimeout(300)
      check('W 点当前那行不跳', p.url().includes('harness.html'))
      // 点另一行:本标签页整页过去,带切换标记
      await Promise.all([p.waitForURL('https://other.example.com/**', { timeout: 5000 }).catch(() => {}), p.click('[data-web-entry="entry:other"]')])
      check('W 点另一行 → 本标签页整页去那个入口,地址带 unit-switch=1', p.url() === 'https://other.example.com/web/?unit-switch=1', p.url())
      await p.close()
    }
    {
      const p = await webPage('&entries=asleep')
      const v = await entryView(p)
      shots.push(await shot(p, 'W-entries-asleep'))
      await Promise.all([p.waitForURL('https://other.example.com/**', { timeout: 5000 }).catch(() => {}), p.click('[data-web-entry="entry:other"]')])
      check('W 休眠中的那行写「休眠中」,照样能点:本标签页过去等它醒来(Q8)', v.rows[1].text.includes('休眠中') && p.url() === 'https://other.example.com/web/?unit-switch=1', JSON.stringify({ url: p.url(), rows: v.rows }))
      await p.close()
    }
    {
      const p = await webPage('&entries=unlisted')
      const v = await entryView(p)
      check('W 本页不在名册里,但列表里有本页以外的行 → 照画(只要有本页以外的一行)', v.sec && v.rows.length === 2 && !v.rows.some((r) => r.current), JSON.stringify(v.rows))
      await p.close()
    }
    for (const [q, why] of [['&entries=one', '名册只有一个入口'], ['&entries=fail', '名册读不到、也没有缓存'], ['', '没有名册接口']]) {
      const p = await webPage(q)
      const v = await entryView(p)
      check(`W ${why} → 不画这一段`, !v.sec && !v.wide, JSON.stringify(v))
      await p.close()
    }
    {
      // 读过一次之后接口坏了:照画上次的(读失败 ≠ 空)
      const p = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
      await boot(p, '&web&entries')
      await openPanel(p)
      await p.waitForTimeout(300)
      await p.evaluate(() => { window.tangu.unitWebEntries = async () => ({ status: 500, json: null }) })
      await p.waitForTimeout(100)
      await p.keyboard.press('Escape')
      await p.waitForTimeout(400)
      await openPanel(p)
      await p.waitForTimeout(300)
      const v = await entryView(p)
      check('W 读过之后接口坏了 → 照画上次的名册', v.sec && v.rows.length === 2, JSON.stringify(v.rows))
      await p.close()
    }
    for (const [q, name, lang] of [['&entries&dark', 'W-entries-dark', 'zh'], ['&entries&skin=teal', 'W-entries-teal', 'zh'], ['&entries&lang=en', 'W-entries-en', 'en']]) {
      const p = await webPage(q, { lang })
      const v = await entryView(p)
      if (lang === 'en') check('W 英文:Public Units / Online · Far', v.title === 'Public Units' && v.rows[1]?.text.includes('Online · Far'), JSON.stringify({ title: v.title, rows: v.rows }))
      shots.push(await shot(p, name))
      await p.close()
    }
    // ── WD 网页上的 Unit 目录(&web&webdir,目录桥是台架桩) ──
    const groupsView = (p) => p.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} .ap-sec, ${sel} [data-web-entry]`)).map((n) => n.classList.contains('ap-sec')
      ? { sec: n.textContent.trim() }
      : { id: n.getAttribute('data-web-entry'), tag: n.tagName, current: n.getAttribute('aria-current') === 'true', name: n.querySelector('.ap-unit-name')?.textContent ?? '', state: n.querySelector('.ap-unit-state')?.textContent ?? '' }), ENTRIES)
    {
      const p = await webPage('&webdir')
      const v = await groupsView(p)
      const ids = v.filter((x) => x.id).map((x) => x.id)
      check('WD1 顺序:我的 Forsion(个人环境)→ 示例组织 → 公共岛;不列自己的设备',
        JSON.stringify(ids) === JSON.stringify(['home', 'd-org-00001', 'd-frz-00002', 'd-app-00005', 'd-pub-00003']) && v[0].name === '我的 Forsion' && v[0].state === '个人环境'
        && v.filter((x) => x.sec).map((x) => x.sec).join('|') === '示例组织|公共岛', JSON.stringify(v))
      const frz = v.find((x) => x.id === 'd-frz-00002')
      check('WD2 冻结的组织行(只有本机插件能进):网页上画灰、写「成员 · 已冻结」', frz?.tag === 'DIV' && frz.state === '成员 · 已冻结', JSON.stringify(frz))
      check('WD3 本页所在的公共入口打勾;休眠的公共行是按钮', v.find((x) => x.id === 'd-app-00005')?.current && v.find((x) => x.id === 'd-pub-00003')?.tag === 'BUTTON', JSON.stringify(v))
      shots.push(await shot(p, 'WD-directory'))
      await Promise.all([p.waitForURL('https://api.example.com/**', { timeout: 5000 }).catch(() => {}), p.context().route('https://api.example.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>gateway</p>' })), p.click('[data-web-entry="d-org-00001"]')])
      check('WD4 点组织行 → 本标签页去 云端基址 + 成员网页路径,只多 unit-switch=1', p.url() === 'https://api.example.com/api/units/d-org-00001/open?member=1&unit-switch=1', p.url())
      await p.close()
    }
    {
      const p = await webPage('&webdir=member')
      const v = await groupsView(p)
      check('WD5 成员页:当前 = 路径里的那台', v.find((x) => x.id === 'd-org-00001')?.current === true && !v.find((x) => x.id === 'd-app-00005')?.current, JSON.stringify(v))
      await p.close()
    }
    {
      const p = await webPage('&webdir=stale')
      await p.keyboard.press('Escape'); await p.waitForTimeout(300)
      await openPanel(p); await p.waitForTimeout(400)
      const v = await groupsView(p)
      check('WD6 公共来源这次没读到 → 留上次的公共行,组标题写「公共岛 · 可能不是最新」', v.some((x) => x.sec === '公共岛 · 可能不是最新') && v.some((x) => x.id === 'd-pub-00003'), JSON.stringify(v))
      shots.push(await shot(p, 'WD-directory-stale'))
      await p.close()
    }

    // ── D 桌面:账号的 Unit 目录(&directory,目录桥是台架桩) ──
    const dirView = (p) => p.evaluate((sel) => Array.from(document.querySelectorAll(`${sel} .ap-sec, ${sel} .ap-item`)).map((n) => n.classList.contains('ap-sec')
      ? { sec: n.textContent.trim() }
      : { id: n.getAttribute('data-unit-id'), pub: n.hasAttribute('data-unit-public'), tag: n.tagName, name: (n.querySelector('.ap-unit-name') ?? n).textContent.trim(), state: n.querySelector('.ap-unit-state')?.textContent.trim() ?? '' }), UNITS)
    const dirPage = async (q) => {
      const p = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 720 } })
      p.on('pageerror', (e) => console.log('[pageerror]', e.message))
      await p.addInitScript(() => localStorage.clear())
      await boot(p, q)
      await openPanel(p)
      await p.waitForTimeout(400)
      return p
    }
    {
      const p = await dirPage('&directory')
      const v = await dirView(p)
      const secs = v.filter((x) => x.sec).map((x) => x.sec)
      check('D1 组顺序:这台电脑 → 我的设备 → 示例组织 → 公共岛', secs.join('|') === '这台电脑|我的设备|示例组织|公共岛', JSON.stringify(secs))
      const pub = v.filter((x) => x.pub)
      check('D2 公共岛三行(名字按语言取):地点 + 休眠中、自己开的那台只一行写「在线 · 地点」、名册入口不写状态', JSON.stringify(pub.map((x) => x.id)) === JSON.stringify(['d-pub-00003', 'd-own-00004', 'entry:site'])
        && pub[0].state === '上海 · 休眠中' && pub[0].tag === 'BUTTON' && pub[1].state === '在线 · 北京' && pub[1].name === '我开的公共 Unit' && pub[2].state === '' && v.filter((x) => x.id === 'd-own-00004').length === 1, JSON.stringify(pub))
      const frz = v.find((x) => x.id === 'd-frz-00002')
      check('D3 冻结的组织行:灰字「成员 · 已冻结」,状态未知不写状态;插件没装 → 点不动', frz?.state === '成员 · 已冻结' && frz.tag === 'DIV', JSON.stringify(frz))
      shots.push(await shot(p, 'D-directory'))
      // 点公共入口 → 系统浏览器(openExternal 桩记账)
      await p.click(`${UNITS} [data-unit-id="d-pub-00003"]`)
      await p.waitForTimeout(300)
      const opened = await p.evaluate(() => window.__unitOpened.slice())
      check('D4 点公共入口 → 系统浏览器打开入口地址', opened.includes('https://pub.example.com/web/'), JSON.stringify(opened))
      await openPanel(p); await p.waitForTimeout(300)
      await p.click(`${UNITS} [data-unit-id="d-own-00004"]`)
      await p.waitForTimeout(500)
      const own = await p.evaluate(() => ({ active: window.__unitRemote.getState().active, key: window.__unitRemote.getState().target?.key ?? null, opened: window.__unitOpened.slice() }))
      check('D5 自己开的公共 Unit → 走设备通路(整窗切过去),不开浏览器', own.active && /^d-own-00004:/.test(own.key || '') && !own.opened.includes('https://own.example.com/web/'), JSON.stringify(own))
      await p.close()
    }
    {
      const p = await dirPage('&directory=stale')
      await p.keyboard.press('Escape'); await p.waitForTimeout(300)
      await openPanel(p); await p.waitForTimeout(500)
      const v = await dirView(p)
      check('D6 公共来源没读到 → 留上次的行,组标题「公共岛 · 可能不是最新」', v.some((x) => x.sec === '公共岛 · 可能不是最新') && v.some((x) => x.id === 'd-pub-00003'), JSON.stringify(v.filter((x) => x.sec || x.pub)))
      shots.push(await shot(p, 'D-directory-stale'))
      await p.close()
    }
    for (const [q, why] of [['&directory=404', '老服务端回 404'], ['&directory=gone', '老 Extend 没有目录桥'], ['&shared&directory=404', '老服务端 + 共享组']]) {
      const p = await dirPage(q)
      const v = await dirView(p)
      const secs = v.filter((x) => x.sec).map((x) => x.sec)
      const calls = await p.evaluate(() => window.__dirCalls)
      check(`D7 ${why} → 退回 unitsList:有「我的设备」、没有公共岛`, secs.includes('我的设备') && !secs.includes('公共岛') && (q.includes('gone') ? calls === 0 : calls >= 1)
        && (!q.includes('shared') || secs.includes('星河工作室')), JSON.stringify({ secs, calls }))
      await p.close()
    }
  } finally {
    await browser.close()
    if (vite) vite.kill()
  }
  console.log('截图:\n' + shots.join('\n'))
  const fails = results.filter((r) => !r.ok).length
  console.log(fails ? `\n❌ ${fails} 条未过` : `\n✅ 全部通过(${results.length} 条)`)
  process.exit(fails ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
