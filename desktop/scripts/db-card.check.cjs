/**
 * 聊天里的多维表卡(core-database-views 的 `table` 组件):真 PluginToolCard + 真 DbCard + 真 dbStore,库在内存里(frontend/src/dbCardHarness.tsx)。
 *   切视图:卡高不变、一次不写表;「⋯」里的视图也一样
 *   「打开原表」带着没存的条件 / 停在存好的视图
 *   「存到仪表盘」:先起名、视图进表、固定的引用不带条件;没写成就什么都不放;取消不写
 *   窄卡:页签和去处永远一行;手机:可点高度 ≥ 48
 *   读不到的几种说法:回收站里真有才说「不在了」
 *   问卷(form*):表单页签、收起 / 展开、收着点不进去、填写提交、切页签高度不变、短问卷、弹层、卡片区和仪表盘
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
      const p = await open(b, `widget=plain&desktopHome&w=${w}`)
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
      const p = await open(b, `state=query&desktopHome&w=${w}`)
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
    const p = await open(b, 'state=query&shared&desktopHome')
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
  async form(b) {
    const p = await open(b, 'state=form')
    const fold = p.locator('[data-act="dbcard-fold"]')
    check('Agent 指定了表单:卡停在表单,页签带自己的图标', await tab(p, '表单').getAttribute('aria-selected') === 'true' && await tab(p, '表单').locator('svg.lucide-clipboard-list').count() === 1, await p.locator('.dbc').innerText())
    const face = await p.evaluate(() => { const f = document.querySelector('.dbc-form'); return { h: f.offsetHeight, foot: document.querySelector('.dbc-foot').innerText.replace(/\s+/g, ' ').trim(), title: !!f.querySelector('.amx-db-form-title') } })
    check('收起:和表格一样高,写着几题、几份回答;没起标题就不写', face.h === 174 && face.foot === '展开全部 17 题 0 份回答 打开问卷' && !face.title, face)
    await shot(p, 'form-folded')
    const h = await height(p)
    await pick(p, '表格')
    check('切到表格:卡高不变,空表说还没有人填', Math.abs(await height(p) - h) < 0.5 && /还没有人填/.test(await p.locator('.dbc').innerText()), [h, await height(p)])
    await shot(p, 'form-empty-table')
    await pick(p, '表单')
    check('切回来卡高不变,一次没写表', Math.abs(await height(p) - h) < 0.5 && await writes(p) === 0, [h, await height(p)])
    // 收着:Tab 走一圈进不到题目里
    await tab(p, '表单').focus()
    const seen = []
    for (let i = 0; i < 12; i++) { await p.keyboard.press('Tab'); seen.push(await p.evaluate(() => !!document.activeElement.closest('.dbc-form'))) }
    check('收着时键盘进不到题目里', !seen.includes(true), seen)
    // 点露出来的第一题:展开,不是开始填
    const at = await p.locator('.dbc-form .amx-db-form-field').first().boundingBox()
    await p.mouse.click(at.x + 80, at.y + at.height - 14)
    const mid = []
    for (let i = 0; i < 12; i++) { mid.push(await p.evaluate(() => document.querySelector('.dbc-form').offsetHeight)); await p.waitForTimeout(20) }
    await p.waitForTimeout(400)
    const full = await p.evaluate(() => ({ h: document.querySelector('.dbc-form').offsetHeight, inner: document.querySelector('.dbc-form-in').offsetHeight, fields: document.querySelectorAll('.dbc-form .amx-db-form-field').length, val: document.querySelector('.dbc-form [data-col="q1"]').innerText }))
    check('点题目露出的地方就展开到完整高度,中间有过渡', full.h > 1000 && Math.abs(full.h - full.inner) < 1 && full.fields === 16 && mid.some((x) => x > 180 && x < full.h - 10), { full, mid })
    check('按钮变成「收起」', (await fold.innerText()).trim() === '收起' && await fold.getAttribute('aria-expanded') === 'true', await fold.innerText())
    await p.setViewportSize({ width: 800, height: 1900 })
    await shot(p, 'form-open')
    await p.setViewportSize({ width: 800, height: 640 })
    // 填
    const text = p.locator('.dbc-form [data-col="q1"]')
    await text.locator('.amx-db-form-cell').click(); await p.keyboard.type('小夏'); await p.keyboard.press('Tab')
    await p.locator('.dbc-form [data-col="q6"] .fq-tile', { hasText: /^参加过/ }).click()
    await p.waitForTimeout(400)
    check('选了才出现的那道题出来了', await p.locator('.dbc-form [data-col="q7"]').isVisible(), null)
    // 收起再展开、切走再切回:字还在
    await fold.scrollIntoViewIfNeeded(); await fold.click(); await p.waitForTimeout(400)
    const back = await p.evaluate(() => ({ h: document.querySelector('.dbc-form').offsetHeight, text: document.querySelector('.dbc-form [data-col="q1"]').innerText, head: document.querySelector('.dbc-head').getBoundingClientRect().top }))
    check('收起回到原高,写的字还在,卡头还在眼前', back.h === 174 && /小夏/.test(back.text) && back.head >= 0 && back.head < 640, back)
    await pick(p, '表格'); await pick(p, '表单')
    check('切走再切回来,字也还在', /小夏/.test(await text.innerText()), await text.innerText())
    await fold.click(); await p.waitForTimeout(400)
    // 交:先漏一题,再补齐
    const submit = p.locator('.dbc-form .amx-db-form-submit')
    // 日期题的弹层也一样
    await p.locator('.dbc-form [data-col="q17"] button').first().click(); await p.waitForSelector('.amx-cal-pop'); await p.waitForTimeout(300)
    const cal = await p.evaluate(() => { const a = document.querySelector('.dbc-form [data-col="q17"] button').getBoundingClientRect(), b = document.querySelector('.amx-cal-pop').getBoundingClientRect(); return { dx: Math.abs(a.left - b.left), dy: Math.min(Math.abs(b.top - a.bottom), Math.abs(a.top - b.bottom)), inBody: !document.querySelector('.dbc').contains(document.querySelector('.amx-cal-pop')) } })
    check('日程题的弹层贴着那一题', cal.dx < 12 && cal.dy < 12 && cal.inBody, cal)
    await p.keyboard.press('Escape')
    await submit.click()
    check('漏了必填的:标出来,没写表', await p.locator('.dbc-form [data-col="q2"][data-err]').count() === 1 && await writes(p) === 0, await writes(p))
    await p.locator('.dbc-form [data-col="q2"] .fq-tile', { hasText: '城西' }).click()
    // 关联题的弹层贴着那一题,不被消息裁掉
    const link = p.locator('.dbc-form [data-col="q11"] button').first()
    await link.click(); await p.waitForSelector('.amx-db-pop'); await p.waitForTimeout(300)
    const gap = await p.evaluate(() => { const a = document.querySelector('.dbc-form [data-col="q11"] button').getBoundingClientRect(), b = document.querySelector('.amx-db-pop').getBoundingClientRect(); return { dx: Math.abs(a.left - b.left), dy: Math.min(Math.abs(b.top - a.bottom), Math.abs(a.top - b.bottom)), inBody: !document.querySelector('.dbc').contains(document.querySelector('.amx-db-pop')) } })
    check('关联题的弹层贴着那一题', gap.dx < 12 && gap.dy < 12 && gap.inBody, gap)
    await shot(p, 'form-pop')
    await p.locator('.amx-db-pop .amx-db-opt', { hasText: '山脚馆' }).click(); await p.keyboard.press('Escape'); await p.waitForTimeout(150)
    await submit.click(); await p.waitForTimeout(900)
    const saved = await p.evaluate(() => { const d = window.__dbcard.dbs.get('读者问卷.db'); return { rows: d.rows.map((r) => r.cells), views: d.views.length, cols: d.columns.length, n: window.__dbcard.writes.length, foot: document.querySelector('.dbc-foot').innerText, first: document.querySelector('.dbc-form [data-col="q1"]').innerText } })
    check('交了:表里多一行,别的没动', saved.rows.length === 1 && saved.rows[0].q1 === '小夏' && saved.rows[0].q2 === '城西' && saved.rows[0].q6 === '参加过' && JSON.stringify(saved.rows[0].q11).includes('b1') && saved.views === 2 && saved.cols === 17 && saved.n === 1, saved)
    check('回答数跟着变,问卷清空等下一份', /1 份回答/.test(saved.foot) && !/小夏/.test(saved.first) && /已提交 1 条/.test(await p.locator('.dbc-form').innerText()), saved)
    await pick(p, '表格')
    check('切到表格就看得到,只读视图的写口没放开', await p.locator('.dbc-tr:not(.dbc-th)').count() === 1 && await p.locator('.dbc-face [data-db-cell], .dbc-face input, .amx-db-addrow').count() === 0, null)
    await pick(p, '表单')
    check('切回来还是展开着', await fold.getAttribute('aria-expanded') === 'true', null)
    await p.locator('[data-act="dbcard-open"]').click()
    check('「打开问卷」停在这份问卷', JSON.stringify(await opened(p)).includes('表单') || JSON.stringify(await opened(p)).includes('s2'), await opened(p))
    check('没有页面报错', !p.errors.length, p.errors)
    await p.context().close()
  },
  // 交不成:填的字留着、不说已提交、表里不多行;磁盘好了再交一次只多一行。换了表 / 表没了:一个字也不写
  async formFails(b) {
    for (const [name, qs, how] of [['桌面', '', 'disk'], ['网页', '&web', 'disk'], ['桌面', '', 'swap'], ['网页', '&web', 'swap'], ['桌面', '', 'gone'], ['网页', '&web', 'gone'], ['桌面', '', 'retype'], ['网页', '&web', 'retype']]) {
      const p = await open(b, `state=formshort${qs}`)
      await p.locator('.dbc-form .amx-db-form-cell').click(); await p.keyboard.type('阿北'); await p.keyboard.press('Tab')
      await p.evaluate((x) => { const d = window.__dbcard; if (x === 'disk') d.failWrites = true; else if (x === 'swap') { d.dbs.get('读者问卷.db').tableId = 'tbl-other'; d.bump() } else if (x === 'retype') { d.dbs.get('读者问卷.db').columns[0].type = 'number'; d.bump() } else d.dbs.delete('读者问卷.db') }, how)
      await p.locator('.dbc-form .amx-db-form-submit').click()
      const told = await p.locator('.dbc-form [role=alert]').waitFor({ timeout: 9500 }).then(() => true, () => false)
      const g = await p.evaluate(() => ({ text: document.querySelector('.dbc').innerText, rows: window.__dbcard.dbs.get('读者问卷.db')?.rows.length ?? null, n: window.__dbcard.writes.length }))
      // 表换了或没了,整张卡会换成「读不到」,那也算说清楚了
      check(`${name}/${how}:没交成就说清楚,没写表`, g.n === 0 && (g.rows ?? 0) === 0 && !/已提交/.test(g.text) && (told ? how === 'retype' || /阿北/.test(g.text) : how !== 'disk' && /读不到|不在了/.test(g.text)), { told, ...g })
      if (how === 'disk') {
        await p.waitForTimeout(800)
        await p.evaluate(() => { window.__dbcard.failWrites = false }); await p.waitForTimeout(1500)
        const later = await p.evaluate(() => window.__dbcard.dbs.get('读者问卷.db').rows.length)
        await p.locator('.dbc-form .amx-db-form-submit').click(); await p.waitForTimeout(1200)
        const rows = await p.evaluate(() => window.__dbcard.dbs.get('读者问卷.db').rows.map((r) => r.cells.q1))
        check(`${name}:没交成的不会过后自己写进去,再交一次只多一行`, later === 0 && rows.join() === '阿北', { later, rows })
      }
      await p.context().close()
    }
  },
  async formKinds(b) {
    const plain = await open(b, 'state=form&plain&answers=3')
    check('没指定视图:先停在表格', await tab(plain, '表格').getAttribute('aria-selected') === 'true' && await tab(plain, '这次查的').count() === 0 && await plain.locator('.dbc-tr:not(.dbc-th)').count() === 3, await plain.locator('.dbc').innerText())
    await plain.context().close()

    const titled = await open(b, 'state=formtitled')
    check('起过标题的照常写', /来馆小调查/.test(await titled.locator('.amx-db-form-title').innerText()) && /两分钟就好/.test(await titled.locator('.dbc-form').innerText()), null)
    await titled.context().close()

    const short = await open(b, 'state=formshort')
    const h = await height(short)
    check('放得下的短问卷:没有「展开全部」,高度和别的视图一样', await short.locator('[data-act="dbcard-fold"]').count() === 0 && await short.evaluate(() => document.querySelector('.dbc-form').offsetHeight) === 174, h)
    await shot(short, 'form-short')
    await short.locator('.dbc-form .amx-db-form-submit').click(); await short.waitForTimeout(200)
    check('短问卷漏填:标出来', await short.locator('.dbc-form [data-err]').count() === 1, null)
    await short.locator('.dbc-form .amx-db-form-cell').click(); await short.keyboard.type('阿北'); await short.keyboard.press('Tab')
    await short.locator('.dbc-form .amx-db-form-submit').click(); await short.waitForTimeout(700)
    check('短问卷不用展开就能交', (await short.evaluate(() => window.__dbcard.dbs.get('读者问卷.db').rows.map((r) => r.cells.q1))).join() === '阿北', null)
    await short.context().close()

    const go = await open(b, 'state=formgo')
    await go.locator('[data-act="dbcard-fold"]').click(); await go.waitForTimeout(400)
    await go.locator('.dbc-form [data-col="q1"] .amx-db-form-cell').click(); await go.keyboard.type('甲'); await go.keyboard.press('Tab')
    await go.locator('.dbc-form [data-col="q2"] .fq-tile').first().click()
    await go.locator('.dbc-form .amx-db-form-submit').click(); await go.waitForTimeout(700)
    check('交完要去表格的问卷:卡切到表格', await tab(go, '表格').getAttribute('aria-selected') === 'true' && await go.locator('.dbc-tr:not(.dbc-th)').count() === 1, await go.locator('.dbc').innerText())
    await go.context().close()

    const none = await open(b, 'state=empty')
    check('没有问卷的空表:说还没有记录', /还没有记录/.test(await none.locator('.dbc').innerText()), await none.locator('.dbc').innerText())
    await none.context().close()

    for (const [name, qs, face] of [['手机', 'ui=mobile', 220], ['窄卡', 'w=330', 220], ['暗色', 'dark', 174]]) {
      const p = await open(b, `state=form&${qs}`)
      const read = () => p.evaluate(() => ({ h: document.querySelector('.dbc-form').offsetHeight, over: document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.dbc-form-in *')].some((n) => n.getBoundingClientRect().right > document.querySelector('.dbc-form').getBoundingClientRect().right + 1), foot: (() => { const f = document.querySelector('.dbc-foot'), k = [...f.children].map((n) => n.getBoundingClientRect()); return k.at(-1).right <= f.getBoundingClientRect().right + 7 && k.every((r, i) => !i || r.left >= k[i - 1].right - 7) })() }))
      const a = await read()
      const before = await height(p)
      await pick(p, '表格')
      check(`${name}:收起时不出界、切视图卡高不变`, a.h === face && !a.over && a.foot && Math.abs(await height(p) - before) < 0.5, { a, before, after: await height(p) })
      await pick(p, '表单')
      await shot(p, `form-${qs.replace(/\W/g, '')}`)
      await p.locator('[data-act="dbcard-fold"]').click(); await p.waitForTimeout(400)
      const c = await read()
      check(`${name}:展开也不出界`, c.h > 900 && !c.over, c)
      await shot(p, `form-${qs.replace(/\W/g, '')}-open`)
      await p.context().close()
    }

    const en = await open(b, 'state=form&en&answers=1')
    const text = (await en.locator('.dbc-foot').innerText()).replace(/\s+/g, ' ').trim()
    check('英文', text === 'Show all 17 questions 1 answer Open form', text)
    await en.context().close()

    for (const [where, folds] of [['cards', true], ['dashboard', false], ['home', false]]) {
      const p = await open(b, `state=form&at=${where}`)
      await p.evaluate(() => window.__dbcard.showPins([{ v: 1, db: '读者问卷.db', view: 's2', t: 'tbl-survey' }]))
      await p.waitForSelector('[data-pin] .dbc-form'); await p.waitForTimeout(300)
      const pin = p.locator('[data-pin]')
      await pin.scrollIntoViewIfNeeded()
      check(`${where}:先折叠,${folds ? '能' : '不能'}原地展开`, await pin.locator('[data-act="dbcard-fold"]').count() === (folds ? 1 : 0) && await pin.locator('.dbc-form').evaluate((n) => n.offsetHeight) < 230, await pin.innerText())
      await shot(p, `form-pin-${where}`)
      const box = await pin.locator('.dbc-form').boundingBox()
      await p.mouse.click(box.x + 60, box.y + 60); await p.waitForTimeout(400)
      const tall = await pin.locator('.dbc-form').evaluate((n) => n.offsetHeight)
      check(`${where}:点一下${folds ? '就展开' : '去完整问卷'}`, folds ? tall > 900 : tall < 230 && /表单|s2/.test(JSON.stringify(await opened(p) ?? null)), [tall, await opened(p)])
      await p.context().close()
    }
  },
  async railAndHome(b) {
    const places = (p) => p.locator('.dbc-bar > .wgt-meta button:visible').allInnerTexts()
    const web = await open(b, 'state=query&web')
    const labels = await places(web)
    check('网页的今日安排不接收卡片，只提供卡片区和仪表盘', labels.join('|') === '放进卡片区|存到仪表盘', labels)
    await shot(web, 'places-web')
    await web.context().close()
    const boards = (p) => p.evaluate(() => Object.fromEntries(window.__dbcard.files))
    const rail = 'Dashboards/卡片区.dashboard.md'
    const home = 'Dashboards/主页.dashboard.md'
    for (const [label, on, target, other] of [['放进卡片区', '已在卡片区', rail, home], ['放到主页', '已在主页', home, rail]]) {
      const p = await open(b, 'state=query&desktopHome')
      const buttons = await places(p)
      check(`桌面点「${label}」前能看到三个去处`, buttons.join('|') === '放进卡片区|存到仪表盘|放到主页', buttons)
      const before = await boards(p)
      await act(p, label).click()
      await p.locator('.dbc-name input').fill('支出')
      await p.locator('.dbc-name .btn.primary').click()
      const done = await act(p, on).waitFor({ timeout: 5000 }).then(() => true, () => false)
      const views = await p.evaluate(() => window.__dbcard.dbs.get('账单.db').views)
      const mine = views.at(-1)
      check(`起名后${label}`, done && views.length === 8 && mine.name === '支出', await p.locator('body').innerText())
      const after = await boards(p)
      const line = /component: core-database-views\/table\nparams: (\{.*\})/.exec(after[target])
      const ref = line && JSON.parse(line[1])
      check(`${label}只添一条指向新视图的引用`, after[target]?.includes('已有内容') &&
        after[target].match(/^```widget$/gm)?.length === 1 && ref?.db === '账单.db' && ref.t === 'tbl-bills' && ref.view === mine.id, after[target])
      check(`${label}不改另一份仪表盘`, !!before[other] && before[other] === after[other], after[other])
      await shot(p, target === home ? 'placed-home' : 'placed-rail')
      await p.context().close()
    }
  },
  async looks(b) {
    const chip = (p) => p.evaluate(() => getComputedStyle(document.querySelector('.dbc .amx-db-chip')).backgroundColor)
    const light = await open(b, 'state=query')
    const dark = await open(b, 'state=query&dark')
    const teal = await open(b, 'state=query&skin=teal')
    const en = await open(b, 'state=query&en')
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
