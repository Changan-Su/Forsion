/**
 * 聊天里的多维表卡(core-database-views 的 `table` 组件):真 PluginToolCard + 真 DbCard + 真 dbStore,库在内存里(frontend/src/dbCardHarness.tsx)。
 *   切视图:卡高不变、一次不写表;「⋯」里的视图也一样
 *   「打开原表」带着没存的条件 / 停在存好的视图
 *   「存到仪表盘」:先起名、视图进表、固定的引用不带条件;没写成就什么都不放;取消不写
 *   窄卡:页签和去处永远一行;手机:可点高度 ≥ 48
 *   读不到的几种说法:回收站里真有才说「不在了」
 *   暗色、另一套皮肤、英文各一遍(标签底色真变暗、界面字真换掉)
 * 跑:npm run check:dbcard(HARNESS_URL 指向本检出起的 vite;没给就在 5219 自起,跑完自收)。
 *    DBCARD_SHOTS=<目录> 另存截图;DBCARD_ONLY=pin,phone 只跑某几组。
 */
const path = require('path')
const { spawn } = require('child_process')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const PORT = '5219'
const BASE = process.env.HARNESS_URL || `http://127.0.0.1:${PORT}/db-card-harness.html`
const SHOTS = process.env.DBCARD_SHOTS
let bad = 0
let total = 0
const check = (name, ok, detail) => { total++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  | ${JSON.stringify(detail)}`}`) }

const up = async () => { try { return (await fetch(BASE, { signal: AbortSignal.timeout(1500) })).ok } catch { return false } }

async function open(browser, qs) {
  const phone = /ui=mobile/.test(qs)
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 760 } : { width: 800, height: 640 }, deviceScaleFactor: 2, hasTouch: phone })
  const page = await ctx.newPage()
  page.errors = []
  page.on('pageerror', (e) => page.errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.goto(`${BASE}?${qs}`, { timeout: 30000 })
  await page.waitForSelector(/widget=plain/.test(qs) ? '.iui-table' : /widget=/.test(qs) ? '[data-widget-table]:not([data-widget-table="loading"])' : '[data-dbcard]:not([data-dbcard="loading"])', { timeout: 30000 })
  await page.waitForTimeout(250)
  return page
}
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null)
const height = (page) => page.evaluate(() => document.querySelector('.plugin-tool-card').getBoundingClientRect().height)
const writes = (page) => page.evaluate(() => window.__dbcard.writes.length)
const act = (page, label) => page.locator('.dbc-bar > .wgt-meta button', { hasText: label })
const board = (page) => page.evaluate(() => [...window.__dbcard.files.values()].join('\n'))
const tab = (page, name) => page.locator('.dbc-tabs [role=tab]', { hasText: name })
/** 露着就点页签,收起来了就从「⋯」里选。 */
const pick = async (page, name) => {
  if (await tab(page, name).count()) await tab(page, name).click()
  else { await page.locator('.dbc-bar > .dbc-more').click(); await page.locator('.ctx-menu .ctx-item', { hasText: name }).click() }
  await page.waitForTimeout(200)
}
const opened = (page) => page.evaluate(() => window.__dbcard.opened.at(-1))

/** 数字、日期、短值和表头各占几行;被省略的文字列;表格要不要横着滚。 */
const lines = (page) => page.evaluate(() => {
  const count = (n) => { const r = document.createRange(); r.selectNodeContents(n); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size }
  const t = document.querySelector('.iui-table'), cells = [...t.querySelectorAll('th, td')]
  return { broken: cells.filter((n) => !(n.tagName === 'TD' && n.dataset.wide === 'true') && count(n) > 1).map((n) => n.textContent), wide: [...t.querySelectorAll('td[data-wide]')].map(count), scrolls: t.scrollWidth > t.clientWidth + 1, box: [t.clientWidth, t.scrollWidth], heads: [...t.querySelectorAll('th')].length }
})

const CASES = {
  // 网页、手机聊天里连着表的小组件:表能看、能记一笔,改连接的按钮都不给;读不到就说清楚,不画卡身
  async widget(b) {
    for (const [ui, n] of [['web', 'web'], ['web&ui=mobile', 'phone']]) {
      const p = await open(b, `widget=ok&${ui}`)
      const text = await p.locator('.intelligent-ui').innerText()
      check(`${n}:卡头写着哪张表和哪个视图,合计是那个视图的`, /连着「账单」 · 十二月/.test(text) && /笔数\s*21/.test(text), text)
      check(`${n}:不撑破`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), await p.evaluate(() => [document.documentElement.scrollWidth, innerWidth]))
      await shot(p, `widget-${n}`)
      await p.locator('.wtable-chip').click()
      check(`${n}:菜单里只有打开`, (await p.locator('.ctx-menu .ctx-item').allInnerTexts()).join('|') === '打开「账单」', await p.locator('.ctx-menu').innerText())
      await p.keyboard.press('Escape')
      await p.locator('[data-act="wtable.add"]').click(); await p.waitForTimeout(700)
      const row = await p.evaluate(() => ({ last: window.__dbcard.dbs.get('账单.db').rows.at(-1), opened: window.__dbcard.opened.at(-1) }))
      check(`${n}:记一笔 = 表里新的一行,日期按视图的条件填好,并打开它`, /^\d{4}-\d\d-\d\d$/.test(row.last.cells.c4 || '') && row.opened?.params.row === row.last.id, row)
      // 手机的桥写文件不比对版本:别处刚加的行要留着;位置上换成了另一张表,就一个字也不写
      await p.evaluate(() => {
        const { dbs } = window.__dbcard, d = structuredClone(dbs.get('账单.db'))
        window.amadeus.writeDatabaseCas = undefined
        window.amadeus.writeDatabase = async (path, data) => { dbs.set(path, structuredClone(data)) }
        d.rows.push({ id: 'elsewhere', cells: { c1: '别处加的' } }); dbs.set('账单.db', d)
      })
      const ids = () => p.evaluate(() => window.__dbcard.dbs.get('账单.db').rows.map((r) => r.id))
      const count = (await ids()).length
      await p.locator('[data-act="wtable.add"]').click(); await p.waitForTimeout(700)
      const both = await ids()
      check(`${n}:记一笔不盖掉别处刚加的行`, both.includes('elsewhere') && both.length === count + 1, both.slice(-3))
      const other = await p.evaluate(() => { const { dbs } = window.__dbcard, d = { ...structuredClone(dbs.get('账单.db')), tableId: 'tbl-other', rows: [{ id: 'theirs', cells: {} }] }; dbs.set('账单.db', d); return JSON.stringify(d) })
      await p.locator('[data-act="wtable.add"]').click(); await p.waitForTimeout(700)
      check(`${n}:位置上换成了另一张表,一个字也不写`, await p.evaluate(() => JSON.stringify(window.__dbcard.dbs.get('账单.db'))) === other)
      check(`${n}:没有页面错误`, !p.errors.length, p.errors)
      await p.context().close()
    }
    for (const [state, re] of [['col', /「金额」这一列不在了[\s\S]*—[\s\S]*21/], ['gone', /「账单」现在读不到，可能还没同步过来/], ['elsewhere', /「账单」在智库「工作」里，打开那个智库就能看到/]]) {
      const p = await open(b, `widget=${state}&web`)
      const text = await p.locator('.intelligent-ui').innerText()
      check(`读不到:${state}`, re.test(text) && (state === 'col') === /笔数/.test(text) && !(await p.locator('.wtable-acts').count()), text)
      await shot(p, `widget-${state}`)
      await p.context().close()
    }
    // 桌面窄聊天栏(237 宽的卡):一格一行,日期写成改动卡那样
    for (const w of [237, 300]) {
      const p = await open(b, `widget=ok&web&w=${w}`)
      const seen = await lines(p)
      check(`窄栏 ${w}:数字、日期、分类和表头都是一行,文字列省略成一行`, !seen.broken.length && seen.wide.length > 0 && seen.wide.every((n) => n === 1), seen)
      check(`窄栏 ${w}:四列都放得下,不用横着滚`, !seen.scrolls && seen.heads === 4, seen)
      check(`窄栏 ${w}:日期写成「12月24日」`, /12月24日/.test(await p.locator('.iui-table').innerText()) && !/2026-/.test(await p.locator('.iui-table').innerText()))
      await shot(p, `widget-narrow-${w}`)
      const cut = p.locator('.iui-table tbody tr').first(), long = cut.locator('td[data-wide]').first()
      await cut.click()
      const whole = await long.evaluate((n) => n.scrollWidth <= n.clientWidth + 1 && getComputedStyle(n).whiteSpace === 'normal')
      await cut.click()
      check(`窄栏 ${w}:点一行看全文,再点收回`, whole && await long.evaluate((n) => getComputedStyle(n).whiteSpace === 'nowrap'))
      await p.context().close()
    }
    for (const lang of ['', '&en']) {
      const p = await open(b, `widget=ok&web&w=237&longhead${lang}`)
      const over = await p.locator('.iui-table th').evaluateAll((l) => l.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.textContent))
      check(`窄栏长表头${lang}:不压到隔壁那一列`, !over.length, over)
      await shot(p, `widget-longhead${lang ? '-en' : ''}`)
      await p.context().close()
    }
    for (const w of [237, 700]) {
      const p = await open(b, `widget=plain&w=${w}`)
      const seen = await lines(p)
      check(`没连表的卡 ${w}:数字、日期和表头不断行,长文字照旧换行、一个字不少`, !seen.broken.length && (w > 600 || seen.wide.some((n) => n > 1)) && /傍晚回来/.test(await p.locator('.iui-table').innerText()), seen)
      check(`没连表的卡 ${w}:去处${w > 600 ? '露着' : '收进「⋯」'}`, await p.locator('.wgt-acts .wgt-btn').count() === (w > 600 ? 4 : 1))
      await shot(p, `plain-${w}`)
      if (w < 600) {
        await p.locator('.wgt-more').click()
        check(`没连表的卡 ${w}:「⋯」里有三个去处`, /放进卡片区[\s\S]*存到仪表盘[\s\S]*放到主页/.test(await p.locator('.ctx-menu').innerText()), await p.locator('.ctx-menu').innerText())
      }
      await p.context().close()
    }
    const en = await open(b, 'widget=ok&web&en&dark')
    check('英文', /Linked to 账单/.test(await en.locator('.intelligent-ui').innerText()) && /Add a record/.test(await en.locator('.wtable-add').innerText()))
    await shot(en, 'widget-en-dark'); await en.context().close()
  },
  async tabs(b) {
    const p = await open(b, 'state=query')
    const h = await height(p)
    const seen = []
    for (const name of ['全部', '十二月', '按分类', '日历', '这次查的', '看板', '每天']) { await pick(p, name); seen.push([name, await height(p), await tab(p, name).getAttribute('aria-selected')]) }
    check('切每一种视图卡高都不变', seen.every((x) => Math.abs(x[1] - h) < 0.5 && x[2] === 'true'), { h, seen })
    const axis = await p.evaluate(() => [...document.querySelectorAll('.dash-line-axis span')].map((n) => { const r = n.getBoundingClientRect(); return { t: n.textContent, l: r.left, r: r.right, cut: n.scrollWidth > n.clientWidth + 1 } }))
    check('折线日期写成月/日,不截断、不重叠', axis.length > 2 && axis.every((a, i) => /^\d+\/\d+$/.test(a.t) && !a.cut && (!i || a.l > axis[i - 1].r)), axis)
    await p.waitForTimeout(1200)
    check('切视图一次都没写表', await writes(p) === 0, await writes(p))
    check('没有页面报错', !p.errors.length, p.errors)
    await p.context().close()
  },
  async openTable(b) {
    const p = await open(b, 'state=query')
    await p.locator('[data-act="dbcard-open"]').click()
    const a = await opened(p)
    check('「打开原表」带着没存的条件', a.type === 'amadeus-db' && a.params.dbPath === '账单.db' && a.params.draft?.f?.length === 2 && !a.params.view && a.params.requiredTable === 'tbl-bills', a)
    await tab(p, '十二月').click()
    await p.locator('[data-act="dbcard-open"]').click()
    const c = await opened(p)
    check('在存好的视图上打开,停在那个视图', !!c.params.view && !c.params.draft, c)
    await tab(p, '这次查的').click()
    await p.locator('.dbc-tr:not(.dbc-th)').first().click()
    const r = await opened(p)
    check('点一行:打开原表并带上那一行', r.params.row === 'd0' && !!r.params.draft, r)
    await p.context().close()
  },
  async pin(b) {
    const p = await open(b, 'state=query')
    await act(p, '存到仪表盘').click()
    await p.waitForSelector('.dbc-name')
    await shot(p, 'name')
    const preset = await p.locator('.dbc-name input').inputValue()
    check('先起名,预填条件的说法', /餐饮/.test(preset), preset)
    await p.locator('.dbc-name button', { hasText: '取消' }).click()
    await p.waitForTimeout(200)
    check('取消:不写表、不放', await writes(p) === 0 && !/core-database-views/.test(await board(p)), await writes(p))
    await act(p, '存到仪表盘').click()
    await p.locator('.dbc-name input').fill('餐饮支出')
    await p.locator('.dbc-name .btn.primary').click()
    await p.waitForSelector('.dbc-name', { state: 'detached' })
    await p.waitForTimeout(500)
    const views = await p.evaluate(() => window.__dbcard.dbs.get('账单.db').views)
    const mine = views.at(-1)
    check('视图存进表,原有的都在', views.length === 8 && mine.name === '餐饮支出' && mine.filters.length === 2 && mine.id !== '__draft', views.map((v) => v.name))
    const line = /component: core-database-views\/table\nparams: (\{.*\})/.exec(await board(p))
    const ref = line && JSON.parse(line[1])
    check('固定的引用只有定位,没有条件', !!ref && JSON.stringify(ref) === JSON.stringify({ db: '账单.db', t: 'tbl-bills', v: 1, view: mine.id }), ref ?? await board(p))
    check('页签停在新名字上,按钮说已在仪表盘', await tab(p, '餐饮支出').getAttribute('aria-selected') === 'true' && await act(p, '已在仪表盘').count() === 1, await p.locator('.dbc-bar').innerText())
    if (ref) {
      await p.evaluate((r) => window.__dbcard.showPins([r]), ref)
      await p.waitForSelector('[data-pin] [data-dbcard="ok"]')
      await p.waitForTimeout(300)
      await shot(p, 'pinned')
      check('固定出去的那份:有内容、没有页签', await p.locator('[data-pin] .dbc-tr').count() > 3 && await p.locator('[data-pin] .dbc-bar').count() === 0, await p.locator('[data-pin]').innerText())
    }
    check('没有页面报错', !p.errors.length, p.errors)
    await p.context().close()
  },
  async pinFails(b) {
    for (const bridge of ['', '&web']) {
      const name = bridge ? '网页的写口' : '桌面的写口'
      const p = await open(b, `state=query${bridge}`)
      await p.evaluate(() => { window.__dbcard.failWrites = true })
      await act(p, '存到仪表盘').click()
      await p.locator('.dbc-name .btn.primary').click()
      await p.waitForTimeout(1200)
      check(`${name}:表没写成,起名框还在,什么都没放`, await p.locator('.dbc-name').count() === 1 && !/core-database-views/.test(await board(p)), await board(p))
      await p.locator('.dbc-name button', { hasText: '取消' }).click()
      await p.evaluate(() => { window.__dbcard.failWrites = false })
      await p.waitForTimeout(2500)
      const names = await p.evaluate(() => window.__dbcard.dbs.get('账单.db').views.map((v) => v.name))
      check(`${name}:失败后取消,磁盘好了也不会自己多出视图`, names.length === 7 && await tab(p, '这次查的').count() === 1, names)
      await act(p, '存到仪表盘').click()
      await p.locator('.dbc-name input').fill('再试')
      await p.locator('.dbc-name .btn.primary').click()
      await p.waitForSelector('.dbc-name', { state: 'detached' })
      check(`${name}:再试一次就成,只多一份`, (await p.evaluate(() => window.__dbcard.dbs.get('账单.db').views.length)) === 8, null)
      await p.context().close()
    }
    const p = await open(b, 'state=query')
    await act(p, '存到仪表盘').click()
    await p.waitForSelector('.dbc-name')
    await p.evaluate(() => { window.__dbcard.dbs.get('账单.db').tableId = 'tbl-other' })
    await p.locator('.dbc-name .btn.primary').click()
    await p.waitForTimeout(800)
    check('起名时那个位置换成了别的表:不往里写', await writes(p) === 0 && !/core-database-views/.test(await board(p)), await writes(p))
    await p.context().close()
  },
  async narrow(b) {
    for (const w of [560, 420, 330]) {
      const p = await open(b, `state=query&w=${w}`)
      const g = await p.evaluate(() => {
        const bar = document.querySelector('.dbc-bar').getBoundingClientRect()
        return {
          h: bar.height, right: Math.max(...[...document.querySelectorAll('.dbc-bar > :not(.dbc-probe)')].map((n) => n.getBoundingClientRect().right)), edge: bar.right + 0.5,
          cut: [...document.querySelectorAll('.dbc-tr [data-kind="date"]')].some((n) => n.scrollWidth > n.clientWidth + 1),
        }
      })
      check(`宽 ${w}:一行、不出界、日期不截断`, g.h < 30 && g.right <= g.edge && !g.cut, g)
      if (w === 420) {
        await p.locator('.dbc-bar > .dbc-more').click()
        const items = await p.locator('.ctx-menu .ctx-item').allInnerTexts()
        check('三个去处收在「⋯」里', ['放进卡片区', '存到仪表盘', '放到主页'].every((x) => items.some((i) => i.includes(x))), items)
        await shot(p, 'narrow-menu')
      }
      await p.context().close()
    }
  },
  async phone(b) {
    const p = await open(b, 'state=query&ui=mobile')
    const hit = await p.evaluate(() => {
      const tall = (el) => { const r = el.getBoundingClientRect(); const x = r.left + r.width / 2; let n = 0; for (let y = Math.floor(r.top) - 30; y < r.bottom + 30; y++) { const t = document.elementFromPoint(x, y); if (t && el.contains(t)) n++ } return n }
      return { tab: tall(document.querySelectorAll('.dbc-tabs .dbc-tab')[1]), more: tall(document.querySelector('.dbc-bar > .dbc-more')), open: tall(document.querySelector('[data-act="dbcard-open"]')) }
    })
    check('手机可点高度 ≥ 48', Object.values(hit).every((n) => n >= 48), hit)
    const h = await height(p)
    await pick(p, '按分类')
    check('手机切视图卡高不变', Math.abs(await height(p) - h) < 0.5, [h, await height(p)])
    await shot(p, 'phone-chart')
    await p.context().close()
  },
  async states(b) {
    for (const [s, st, want] of [['gone', 'gone', /不在/], ['unread', 'unread', /读不/], ['dup', 'unread', /读不/], ['vault', 'otherVault', /智库/], ['none', 'ok', /没有/], ['col', 'ok', /一列不在了/]]) {
      const p = await open(b, `state=${s}`)
      await p.waitForFunction((x) => document.querySelector('[data-dbcard]').dataset.dbcard === x, st, { timeout: 5000 }).catch(() => {})
      const g = await p.evaluate(() => ({ st: document.querySelector('[data-dbcard]').dataset.dbcard, text: document.querySelector('.dbc').innerText }))
      check(`状态 ${s}`, g.st === st && want.test(g.text) && !/已删除/.test(g.text), g)
      if (s === 'col') check('列不在了时不列出别的行', !/火锅/.test(g.text), g.text)
      await shot(p, `state-${s}`)
      await p.context().close()
    }
    const same = await open(b, 'state=same')
    check('条件等于存好的视图:不另出「这次查的」', await tab(same, '这次查的').count() === 0 && await tab(same, '十二月').getAttribute('aria-selected') === 'true', await same.locator('.dbc-bar').innerText())
    await same.context().close()
    const one = await open(b, 'state=one')
    check('只有一个视图的表', await one.locator('.dbc-tr').count() > 3 && !one.errors.length, one.errors)
    await one.context().close()
  },
  async shared(b) {
    const p = await open(b, 'state=query&shared')
    await p.setViewportSize({ width: 800, height: 1250 })
    await p.waitForSelector('[data-shared] .dash-line-axis span')
    await p.waitForSelector('[data-dash-line] .dash-line-axis span')
    await p.waitForTimeout(500)
    await shot(p, 'shared')
    const g = await p.evaluate(() => {
      const read = (root) => [...root.querySelectorAll('.dash-line-axis span')].map((n) => { const r = n.getBoundingClientRect(); return { t: n.textContent, l: r.left, r: r.right } })
      const root = document.querySelector('[data-shared]')
      return { plain: root.querySelector('.plugin-tool-card').innerText, full: read(root.querySelector('.amx-db')), dash: read(root.querySelector('[data-dash-line]')) }
    })
    const fine = (a) => a.length > 2 && a.every((x, i) => /^\d+\/\d+$/.test(x.t) && (!i || x.l > a[i - 1].r))
    check('完整折线视图和仪表盘折线卡:日期不截断、不重叠、没有「其他」', fine(g.full) && fine(g.dash), g)
    check('普通小组件的卡头和三个去处照旧', ['示例组件', '放进卡片区', '存到仪表盘', '放到主页'].every((x) => g.plain.includes(x)) && !/\[object|undefined/.test(g.plain), g.plain)
    const plain = p.locator('[data-shared] .plugin-tool-card').first()
    await plain.getByText('存到仪表盘').click()
    await plain.getByText('已在仪表盘').waitFor()
    check('普通小组件照旧放得上仪表盘', /component: demo\/note/.test(await board(p)), await board(p))
    await p.context().close()
  },
  async nameStays(b) {
    const cases = [
      ['从「⋯」里打开', 330, async () => {}],
      ['表被重新读了一遍', 712, (p) => p.evaluate(() => window.__dbcard.reload())],
      ['表里的行刚变过', 712, (p) => p.evaluate(() => { window.__dbcard.dbs.get('账单.db').rows.push({ id: 'z', cells: { c1: '新的', c2: 1, c3: '餐饮', c4: '2026-12-25' } }); window.__dbcard.bump(); return window.__dbcard.reload() })],
      ['卡片外面的内容变了', 712, (p) => p.evaluate(() => window.__dbcard.rerender())],
    ]
    for (const [name, w, disturb] of cases) {
      const p = await open(b, `state=query&w=${w}`)
      if (await act(p, '存到仪表盘').count()) await act(p, '存到仪表盘').click()
      else { await p.locator('.dbc-bar > .dbc-more').click(); await p.locator('.ctx-menu .ctx-item', { hasText: '存到仪表盘' }).click() }
      await p.locator('.dbc-name input').fill('留着')
      await disturb(p)
      await p.waitForTimeout(700)
      const v = await p.locator('.dbc-name input').inputValue({ timeout: 500 }).catch(() => null)
      check(`起名框还在,填的字也在:${name}`, v === '留着', v)
      const gap = await p.locator('.dbc-name').evaluate((n) => { const b = [...document.querySelectorAll('.dbc-bar > .wgt-meta button, .dbc-bar > .dbc-more')].filter((x) => /存到仪表盘/.test(x.textContent) || x.matches('.dbc-more')).pop().getBoundingClientRect(); return Math.round(n.getBoundingClientRect().top - b.bottom) }).catch(() => null)
      check(`起名框贴着点的那个按钮(消息自己的框不能把它挪走):${name}`, gap !== null && gap >= 0 && gap <= 10, gap)
      await p.context().close()
    }
  },
  async railAndHome(b) {
    for (const [label, on] of [['放进卡片区', '已在卡片区'], ['放到主页', '已在主页']]) {
      const p = await open(b, 'state=query')
      await act(p, label).click()
      await p.locator('.dbc-name input').fill('支出')
      await p.locator('.dbc-name .btn.primary').click()
      const done = await act(p, on).waitFor({ timeout: 5000 }).then(() => true, () => false)
      check(`起名后${label}`, done && (await p.evaluate(() => window.__dbcard.dbs.get('账单.db').views.length)) === 8, await p.locator('body').innerText())
      await p.context().close()
    }
  },
  async looks(b) {
    const chip = (p) => p.evaluate(() => getComputedStyle(document.querySelector('.dbc .amx-db-chip')).backgroundColor)
    const [light, dark, teal, en] = await Promise.all(['state=query', 'state=query&dark', 'state=query&skin=teal', 'state=query&en'].map((q) => open(b, q)))
    const [l, d] = [await chip(light), await chip(dark)]
    check('暗色下标签换成暗色档', l !== d && /rgba\(.*0\.\d+\)|\/ 0\.\d+/.test(d), { l, d })
    check('皮肤真换了', await teal.evaluate(() => document.documentElement.dataset.skin) === 'teal', null)
    const text = await en.locator('.dbc').innerText()
    check('英文界面整张都换', /This query/.test(text) && /Live/.test(text) && /Open table/.test(text) && !/实时|打开原表|这次查的/.test(text), text)
    for (const [n, p] of Object.entries({ light, dark, teal, en })) { await shot(p, n); await p.context().close() }
  },
}

;(async () => {
  let vite
  if (!process.env.HARNESS_URL) {
    vite = spawn(process.execPath, [path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js'), 'frontend', '--host', '127.0.0.1', '--port', PORT, '--strictPort'], { cwd: path.resolve(__dirname, '..'), stdio: 'ignore', windowsHide: true })
    let ok = false
    for (let i = 0; i < 60 && !ok; i++) { await new Promise((r) => setTimeout(r, 500)); ok = vite.exitCode === null && await up() }
    if (!ok) { vite.kill(); throw new Error(`vite 起不来(${PORT} 被占着?)`) }
  }
  const browser = await chromium.launch({ executablePath: findChromium() })
  const only = process.env.DBCARD_ONLY?.split(',')
  const queue = Object.entries(CASES).filter(([k]) => !only || only.includes(k))
  try {
    await Promise.all([0, 1, 2].map(async () => { while (queue.length) { const [name, run] = queue.shift(); try { await run(browser) } catch (e) { check(`${name} 跑完`, false, e.message) } } }))
  } finally { await browser.close(); vite?.kill() }
  console.log(`\n${total - bad}/${total} PASS`)
  process.exit(bad ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(2) })
