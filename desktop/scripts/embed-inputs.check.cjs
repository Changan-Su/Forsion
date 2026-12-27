// 嵌入体里住着**真表单控件**(多维表搜索框/公式框/单元格、插件表单…),它们与外层编辑器
// 撞过两次,都是 2026-09-01 用户实报:
//   ① 按键漏进 ProseMirror:公式框里按删除键,整张表变回 `![[任务.db|表格]]` 源码。
//      根因在 unified/embedLayer 的 widget 装饰没写 stopEvent —— PM 的 eventBelongsToView 一路走到
//      view.dom,baseKeymap 的 Backspace 拿**外层**选区跑 joinBackward,选区落进本节点 →
//      「光标在节点内 → 让位露源码」生效。
//   ② 丝滑光标把它们的原生 caret 一起藏了:`html.sc-on .milkdown .ProseMirror{caret-color:transparent}`
//      会继承进这些控件,而自绘覆盖层对 input/textarea 一律不画 → 一个光标都没有。
// K1 嵌入内按键不动文档 / K2 嵌入外按键照常生效(防修过头)/ K3 双击不进源码 / K4 丝滑光标下
// 嵌入内控件仍有原生 caret / K5 负对照:同一页的编辑器本体仍是 transparent(自绘覆盖层接管)。
// K6 切视图保住 React 实例/搜索 / K7 数据库引用露源码时表格照样渲染(2026-10-13 起文件引用类嵌入同 Obsidian:
//   光标进那一行 / 点 </> 都只是把源码露在嵌入上方,嵌入不收) / K8 v3 数据库不抢 Shift 选字。
// K11 坏 JSON 的按钮块回落普通代码块、改好当场变回按钮(R-13)/ K12 按钮块悬停不冒代码块工具条(R-14)。
// K13 选中格子时按键归表、点回正文就归正文,表自己刷新不把焦点抢回去。
// 用法:node scripts/e2e-editor.cjs --check=embed-inputs
const fs = require('fs'), os = require('os'), path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse())
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const URL = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const PM = '.unified-body .ProseMirror'
const NOTE = 'DbEmbed.md'
// 嵌入前后各留一段:joinBackward 得有东西可合并,合没合并一眼看得出(段数 3 → 2)。
const MD = '前一段。\n\n![[任务.db|表格]]\n\n后一段。\n'
const DB = {
  version: 1, name: '任务',
  views: [{ id: 'v1', name: '表格', type: 'table' }, { id: 'v2', name: '第二视图', type: 'table' }],
  columns: [
    { id: 'c1', name: '任务', type: 'text' },
    { id: 'c3', name: '工时', type: 'number' },
    { id: 'c4', name: '单价', type: 'number' },
    { id: 'f1', name: '小计', type: 'formula', formula: '{工时}*{单价}' },
  ],
  rows: [
    { id: 't1', cells: { c1: '首页视觉稿', c3: 8, c4: 200 } },
    { id: 't2', cells: { c1: '接口联调', c3: 5, c4: 300 } },
  ],
}

const results = []
const record = (name, ok, detail) => {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

/** 每例一张干净的页:?upage 起 → 种 .db 与正文 → 等表格画出来。extra 追加查询串(如 '&caret')。 */
async function fresh(browser, extra = '', md = MD) {
  const p = await browser.newPage({ locale: 'zh-CN' })
  p.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await p.goto(`${URL}?upage${extra}`, { waitUntil: 'domcontentloaded' })
  await p.waitForSelector(PM, { timeout: 20000 })
  await p.evaluate(([note, md, db]) => {
    window.__upage.vault.set('任务.db', JSON.stringify(db))
    window.__upage.switchFile(note, md)
  }, [NOTE, md, DB])
  await p.waitForSelector('.amx-db', { timeout: 20000 })
  await p.waitForTimeout(400)
  return p
}

/** 文档现状:段落数 + 前后两段还在不在 + 这篇被写过几次。 */
const docState = (p) =>
  p.evaluate(([s, note]) => ({
    paras: document.querySelectorAll(`${s} > p`).length,
    head: document.body.innerText.includes('前一段。'),
    tail: document.body.innerText.includes('后一段。'),
    table: !!document.querySelector('.amx-db'),
    writes: window.__upage.writes.filter((w) => w.path === note).length,
  }), [PM, NOTE])

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })

  // ── K1:公式框里连按删除键 —— 表还在、文档一个字没动、一次没落盘。
  if (!process.argv.includes('--lifecycle')) {
    const p = await fresh(browser)
    // ⚠️ 必须先把 PM 光标放到「嵌入后那段的段首」再去开列菜单:光标停在文档最开头时
    // baseKeymap 的 Backspace 本来就是 no-op —— 那样即使漏进来也**看不出**(本仪器第一版就是
    // 这么假绿的)。段首才触发 joinBackward:合并 → 选区落进嵌入所在段 → 表退化成源码。
    const head = await p.evaluate((s) => {
      const b = document.querySelector(s).querySelector(':scope > p:last-of-type').getBoundingClientRect()
      return { x: b.left + 2, y: b.top + b.height / 2 }
    }, PM)
    await p.mouse.click(head.x, head.y)
    await p.waitForTimeout(200)
    await p.click('.amx-db-thbtn:has-text("小计")')
    await p.waitForSelector('.amx-db-formula-in', { timeout: 5000 })
    await p.click('.amx-db-formula-in')
    await p.keyboard.type('2')
    for (let i = 0; i < 3; i++) await p.keyboard.press('Backspace')
    await p.waitForTimeout(1300) // 过防抖落盘窗
    const st = await docState(p)
    record('K1 公式框内 Backspace 不漏进文档(表仍在渲染态)',
      st.table && st.paras === 3 && st.head && st.tail && st.writes === 0, JSON.stringify(st))
    await p.close()
  }

  // ── K2:防修过头 —— 嵌入**外**的 Backspace 必须照常合并段落(否则这次修法把编辑器一起废了)。
  {
    const p = await fresh(browser)
    const at = await p.evaluate((s) => {
      const last = document.querySelector(s).querySelector(':scope > p:last-of-type')
      const b = last.getBoundingClientRect()
      return { x: b.right - 2, y: b.top + b.height / 2 }
    }, PM)
    await p.mouse.click(at.x, at.y) // 落在正文末尾:真点击才让 PM 认下选区
    await p.waitForTimeout(200)
    await p.keyboard.press('Backspace')
    await p.waitForTimeout(300)
    const tail = await p.evaluate((s) => document.querySelector(s).querySelector(':scope > p:last-of-type').textContent, PM)
    record('K2 嵌入外 Backspace 照常生效(正文真删了一个字)', tail === '后一段', `tail=${tail}`)
    await p.close()
  }

  // ── K13:选中的格子收键盘,正文一个字不动;回到正文后表不许再抢焦点。
  {
    const p = await fresh(browser)
    const tail = p.locator(`${PM} > p`).last()
    const box = await tail.boundingBox()
    await p.mouse.click(box.x + 2, box.y + box.height / 2) // 段首:漏一个 Backspace 就会合并段落
    const at = (row, col) => p.locator(`[data-row="${row}"] [data-db-cell="${col}"]`)
    const val = (row, col) => p.evaluate(([r, c]) => window.__dbStore.getState().entries['任务.db'].data.rows.find((x) => x.id === r)?.cells[c], [row, col])
    const inGrid = () => p.evaluate(() => !!document.activeElement?.hasAttribute('data-grid-input'))
    await at('t1', 'c1').click()
    await p.waitForTimeout(150)
    await p.keyboard.press('Backspace'); await p.waitForTimeout(150)
    const cleared = await val('t1', 'c1')
    await p.keyboard.press('ControlOrMeta+z'); await p.waitForTimeout(200)
    record('K13 选中后 Backspace 只清格子,撤销也归表', !cleared && (await val('t1', 'c1')) === '首页视觉稿' && await inGrid(), JSON.stringify({ cleared, back: await val('t1', 'c1') }))
    const a = await at('t1', 'c3').boundingBox(), b = await at('t2', 'c4').boundingBox()
    await p.mouse.move(a.x + 8, a.y + 8); await p.mouse.down(); await p.mouse.move(b.x + 8, b.y + 8, { steps: 6 }); await p.mouse.up()
    await p.keyboard.press('Delete'); await p.waitForTimeout(150)
    const gone = [await val('t1', 'c3'), await val('t1', 'c4'), await val('t2', 'c3'), await val('t2', 'c4')]
    await p.keyboard.press('ControlOrMeta+z'); await p.waitForTimeout(200)
    const st = await docState(p)
    record('K13 拖出一片再清空、撤销,笔记没选字没落盘', gone.every((v) => v == null || v === '') && (await val('t2', 'c4')) === 300 && st.paras === 3 && st.table && st.writes === 0 &&
      !(await p.evaluate(() => String(getSelection()))), JSON.stringify({ gone, st }))
    await at('t1', 'c1').click()
    await p.keyboard.type('新标题'); await p.keyboard.press('Enter'); await p.waitForTimeout(150)
    record('K13 选中后直接打字替换整格', (await val('t1', 'c1')) === '新标题', String(await val('t1', 'c1')))
    const end = await tail.boundingBox()
    await p.mouse.click(end.x + end.width - 2, end.y + end.height / 2)
    await p.evaluate(() => window.__dbStore.getState().mutate('任务.db', (d) => ({ ...d, rows: d.rows.map((r) => (r.id === 't2' ? { ...r, cells: { ...r.cells, c1: '别处改的' } } : r)) })))
    await p.waitForTimeout(200)
    await p.keyboard.type('接着写'); await p.waitForTimeout(200)
    record('K13 点回正文后表格刷新不抢焦点', (await tail.innerText()).includes('接着写') && !(await inGrid()) && (await val('t1', 'c1')) === '新标题', await tail.innerText())
    await p.close()
  }

  // ── K3:双击数据库不能拆成引用源码。源码有显式入口,内容区双击留给选词和控件。
  {
    const p = await fresh(browser)
    await p.dblclick('.unified-embed')
    await p.waitForTimeout(400)
    const src = await p.evaluate(() => ({
      table: !!document.querySelector('.amx-db'),
      raw: document.body.innerText.includes('![[任务.db'),
    }))
    record('K3 双击数据库保持渲染态', src.table && !src.raw, JSON.stringify(src))
    await p.close()
  }

  // ── K6:写回嵌入视图名不能重挂数据库,否则搜索、输入焦点及弹层状态全丢。
  {
    const p = await fresh(browser)
    await p.locator('.amx-db-search').click()
    await p.locator('.amx-db-search').fill('首页')
    await p.evaluate(() => { window.__dbBefore = document.querySelector('.amx-db') })
    await p.getByRole('tab', { name: '第二视图', exact: true }).click()
    await p.waitForTimeout(300)
    const st = await p.evaluate(() => ({
      same: window.__dbBefore === document.querySelector('.amx-db'),
      query: document.querySelector('.amx-db-search')?.value,
      view: document.querySelector('.amx-db-viewtab[aria-selected="true"]')?.textContent,
      source: window.__upage.probe.view().state.doc.textContent,
    }))
    record('K6 切换视图原地更新且保留搜索,引用正确回写', st.same && st.query === '首页' && st.view === '第二视图' && st.source.includes('![[任务.db|第二视图]]'), JSON.stringify(st))
    await p.getByRole('tab', { name: '表格', exact: true }).click()
    await p.waitForTimeout(150)
    record('K6 连续切回仍找到同一个嵌入并回写正确位置', await p.evaluate(() => window.__upage.probe.view().state.doc.textContent.includes('![[任务.db|表格]]')))
    // 模拟撤销/外部文档事务,不是 DbTable 自己的 pickView:初值 prop 更新必须同步到现有实例。
    await p.evaluate(() => {
      const v = window.__upage.probe.view()
      v.state.doc.descendants((n, pos) => {
        if (n.isTextblock && n.textContent === '![[任务.db|表格]]') {
          v.dispatch(v.state.tr.insertText('![[任务.db|第二视图]]', pos + 1, pos + n.nodeSize - 1))
          return false
        }
      })
    })
    await p.waitForTimeout(200)
    record('K6 外部引用视图变化同步 UI,实例与搜索不丢', await p.evaluate(() =>
      window.__dbBefore === document.querySelector('.amx-db') && document.querySelector('.amx-db-search')?.value === '首页' && document.querySelector('.amx-db-viewtab[aria-selected="true"]')?.textContent === '第二视图'))
    await p.close()
  }

  // ── K7:光标进引用那一行 / 点 </> = 源码露在表格上方,表格实例不动;离开就收起。
  {
    const p = await fresh(browser)
    const srcShown = async () => (await p.locator(PM).innerText()).includes('![[任务.db')
    const same = () => p.evaluate(() => window.__dbBefore === document.querySelector('.amx-db'))
    await p.evaluate(() => { window.__dbBefore = document.querySelector('.amx-db') })
    const idle = await srcShown()
    await p.evaluate(() => {
      const v = window.__upage.probe.view()
      let pos = 0
      v.state.doc.descendants((n, at) => { if (n.isTextblock && n.textContent.startsWith('![[任务.db')) pos = at + 3 })
      v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, pos)))
      v.focus()
    })
    await p.waitForTimeout(200)
    record('K7 光标进入数据库引用位置:源码露出,表格仍是同一个实例', !idle && await srcShown() && await same() && await p.locator('.amx-db').count() === 1)
    await p.locator(`${PM} > p`).last().click()
    await p.waitForTimeout(200)
    record('K7 离开引用后源码收起,表格还在', !(await srcShown()) && await same())
    await p.hover('.unified-embed')
    await p.click('.unified-embed > .amx-src-btn')
    await p.waitForTimeout(200)
    record('K7 显式源码按钮:源码露出,表格不收', await srcShown() && await same() && await p.locator('.amx-db').count() === 1)
    await p.close()
  }

  // ── K8:旧块宿主仍用于仪表盘/插件,全局捕获监听不能抢数据库的 Shift+双击选词。
  {
    const p = await browser.newPage({ locale: 'zh-CN' })
    await p.goto(`${URL}?embed`, { waitUntil: 'domcontentloaded' })
    await p.waitForSelector('[data-block-id="e1"]')
    await p.evaluate((db) => {
      window.__dbStore.setState({ entries: { '任务.db': { status: 'ok', path: '任务.db', data: db } } })
      const ps = window.__pageStore
      ps.setState({ blocks: { ...ps.getState().blocks, e1: { id: 'e1', type: 'markdown', content: '![[ 任务.db |表格]]' } } })
    }, DB)
    await p.waitForSelector('.amx-db')
    await p.locator('.amx-db-name').dblclick({ modifiers: ['Shift'] })
    await p.waitForTimeout(200)
    record('K8 旧块宿主数据库内 Shift+双击不进入源码', await p.locator('.embed-src-input').count() === 0)
    // 同一宿主显式按钮仍可用。
    await p.hover('[data-block-id="e1"]')
    await p.click('[data-block-id="e1"] > .amx-src-btn:not(.amx-open-btn)')
    record('K8 旧块宿主仍可显式查看源码', await p.locator('.embed-src-input').count() === 1)
    await p.keyboard.press('Escape')
    await p.evaluate(() => {
      document.activeElement?.blur()
      window.__dndSelect(['e1'])
    })
    record('K8 选中数据库整块不展示 Markdown 引用行', await p.locator('[data-block-id="e1"] .embed-src-line').count() === 0)
    await p.keyboard.press('Enter')
    record('K8 选中数据库 Enter 聚焦内容,不进入源码', await p.evaluate(() =>
      !document.querySelector('.embed-src-input') && !!document.activeElement?.closest('.amx-db')))
    await p.locator('.amx-db-rowopen').first().click()
    await p.waitForSelector('.amx-db-peek')
    await p.evaluate(() => {
      // Portal 的容器/按钮不是 input,捕获期的全局块快捷键也必须知道它属于数据库。
      document.querySelector('.amx-db-peek').focus()
      window.__peekKeyReached = false
      document.querySelector('.amx-db-peek').addEventListener('keydown', () => { window.__peekKeyReached = true }, { once: true })
      window.__dndSelect(['e1'])
    })
    await p.keyboard.press('Backspace')
    await p.waitForTimeout(100)
    record('K8 详情 Portal 按键不删除外层已选数据库块', await p.evaluate(() =>
      window.__peekKeyReached && !!window.__pageStore.getState().blocks.e1 && !!document.querySelector('.amx-db-peek')))
    await p.keyboard.press('Escape')
    await p.close()
  }

  // ── K9:同一库两处不同视图也必须定位到自己,不能因稳定 key 合并实例或回写到另一处。
  {
    const p = await fresh(browser, '', '前一段。\n\n![[任务.db|表格]]\n\n中间一段。\n\n![[任务.db|第二视图]]\n\n后一段。\n')
    await p.waitForFunction(() => document.querySelectorAll('.amx-db').length === 2)
    await p.evaluate(() => { window.__dbBoth = [...document.querySelectorAll('.amx-db')] })
    await p.locator('.amx-db').nth(1).getByRole('tab', { name: '表格', exact: true }).click()
    await p.waitForTimeout(200)
    const st = await p.evaluate(() => ({
      identities: [...document.querySelectorAll('.amx-db')].every((el, i) => window.__dbBoth[i] === el),
      refs: Array.from(window.__upage.probe.view().state.doc.content.content).filter((n) => n.textContent.startsWith('![[任务.db')).map((n) => n.textContent),
      active: [...document.querySelectorAll('.amx-db-viewtab[aria-selected="true"]')].map((el) => el.textContent),
    }))
    record('K9 同库两处嵌入身份各自保留,只改目标引用', st.identities && st.refs.join('|') === '![[任务.db|表格]]|![[任务.db|表格]]' && st.active.join('|') === '表格|表格', JSON.stringify(st))
    await p.locator('.amx-db').nth(0).getByRole('tab', { name: '第二视图', exact: true }).click()
    await p.waitForTimeout(150)
    record('K9 同文后再切第一处也不会改到第二处', await p.evaluate(() => {
      const refs = window.__upage.probe.view().state.doc.content.content.filter((n) => n.textContent.startsWith('![[任务.db')).map((n) => n.textContent)
      return refs.join('|') === '![[任务.db|第二视图]]|![[任务.db|表格]]'
    }))
    await p.close()
  }

  // ── K4/K5:丝滑光标开着时,嵌入体里的真表单控件必须还有原生 caret;编辑器本体照旧 transparent。
  //    两条必须同页量:只量 K4 的话,万一 sc-on 压根没开,它恒绿(那正是这个 bug 的假绿形态)。
  if (!process.argv.includes('--lifecycle')) {
    const p = await fresh(browser, '&caret')
    await p.click('.amx-db-thbtn:has-text("小计")')
    await p.waitForSelector('.amx-db-formula-in', { timeout: 5000 })
    const c = await p.evaluate(() => {
      const cc = (sel) => {
        const el = document.querySelector(sel)
        return el ? getComputedStyle(el).caretColor : 'NO-ELEMENT'
      }
      return {
        scOn: document.documentElement.classList.contains('sc-on'),
        editor: cc('.unified-body .ProseMirror'),
        search: cc('.amx-db-search'),
        formula: cc('.amx-db-formula-in'),
      }
    })
    const transparent = (v) => v === 'transparent' || v === 'rgba(0, 0, 0, 0)'
    record('K4 丝滑光标下嵌入内控件仍有原生 caret',
      c.scOn && !transparent(c.search) && !transparent(c.formula), JSON.stringify(c))
    record('K5 负对照:同页编辑器本体仍是 transparent(自绘覆盖层接管)',
      c.scOn && transparent(c.editor), JSON.stringify({ scOn: c.scOn, editor: c.editor }))
    await p.close()
  }

  // ── 按钮块(```forsion-button,embedLayer 接管的代码块)─────────────────────────────────────────────
  const btnPage = async (md) => {
    const p = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 900 } })
    p.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await p.goto(`${URL}?upage&useed=${encodeURIComponent(md)}`, { waitUntil: 'domcontentloaded' })
    await p.waitForSelector(PM, { timeout: 20000 })
    await p.waitForTimeout(800)
    return p
  }
  // K11 JSON 写坏的按钮块(R-13):回落成普通代码块 —— 看得见源码、点进去能改,改好了当场变回按钮。
  {
    const p = await btnPage('段一\n\n```forsion-button\n{"v":1,"label":"坏的,少引号}\n```\n\n段尾\n')
    const st = await p.evaluate((PM) => {
      const pre = document.querySelector(PM + ' pre')
      const r = pre.getBoundingClientRect()
      return { h: Math.round(r.height), embed: !!pre.querySelector('.unified-embed'), text: pre.querySelector('code')?.innerText ?? '' }
    }, PM)
    record('K11 坏 JSON 的按钮块回落普通代码块:源码可见(不再整块隐身)', !st.embed && st.h > 30 && st.text.includes('坏的'), JSON.stringify(st))
    // 就地把少的引号补上 → 当场渲染成按钮。
    await p.evaluate(() => {
      const v = window.__upage.probe.view()
      let at = -1
      v.state.doc.descendants((n, pos) => { if (at < 0 && n.type.name === 'code_block') { at = pos + 1 + n.textContent.indexOf('}'); return false } return true })
      v.dispatch(v.state.tr.insertText('"', at))
    })
    await p.waitForTimeout(400)
    const fixed = await p.evaluate((PM) => !!document.querySelector(PM + ' pre .amx-btnblock'), PM)
    record('K11 源码改好后当场变回按钮', fixed)
    await p.close()
  }
  // K12 悬停按钮块不冒代码块工具条(R-14):工具条的语言下拉一改,按钮就回不去了;`</>` 也不再压在别的钮上。
  {
    const p = await btnPage('段一\n\n```forsion-button\n{"v":1,"label":"好的按钮"}\n```\n\n```js\nlet a = 1\n```\n\n段尾\n')
    const pres = await p.$$(`${PM} pre`)
    const hover = async (el) => {
      const b = await el.boundingBox()
      await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
      await p.waitForTimeout(300)
    }
    await hover(pres[0])
    const btn = await p.evaluate((PM) => {
      const t = document.querySelector(PM + ' pre').querySelector('.amx-code-tools')
      return { tools: !!t && getComputedStyle(t).opacity !== '0' && getComputedStyle(t).display !== 'none', src: !!document.querySelector(PM + ' pre .amx-src-btn') }
    }, PM)
    await hover(pres[1])
    const code = await p.evaluate((PM) => {
      const t = document.querySelectorAll(PM + ' pre')[1].querySelector('.amx-code-tools')
      return !!t && getComputedStyle(t).opacity === '1'
    }, PM)
    record('K12 悬停按钮块:没有代码块工具条(只有按钮自己的 `</>`);普通代码块照常有', !btn.tools && btn.src && code, JSON.stringify({ btn, code }))
    await p.close()
  }

  await browser.close()
  const pass = results.filter(Boolean).length
  console.log(`\n${pass}/${results.length} 通过`)
  process.exit(results.every(Boolean) ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
