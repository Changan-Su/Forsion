/**
 * 右栏「主视图规则」端到端契约(真 Electron × 桩引擎 × 隔离 home)。2026-10-20 用户定方案 B
 * (方案页 docs/ToBeImproved/右栏主视图规则方案_2026-10-20):主视图自带一组右栏视图,排在 Space 规则、用户规则前面。
 *
 *  0 首启(隔离 home = 新装):右栏自己展开,前台概览,不出「概览搬到右栏」提示
 *  1 Tangu,主区对话:右栏 = 概览 / Tangu 详情 / 文件 / 大纲,前台概览
 *  2 对话旁开一篇笔记:右栏换成 对话面板 / 大纲 / 反链 / 关系图,前台对话面板;主区前台仍是笔记(焦点没被拽到右栏)
 *  3 笔记就地换成 PDF:右栏只剩对话面板
 *  4 点回对话标签:右栏换回 概览 / 详情 / 文件 / 大纲,前台概览(换组顶组首)
 *  5 右栏收起后切到 PDF:右栏照旧收着;展开看到的是 PDF 那组
 *  6 关掉规则带进来的对话面板再重载:不被补回(存档记着对到的组);负对照:删掉存档里记的组,重载后补回
 *  7 笔记 Space,主区换成对话:右栏 = 概览 / 详情 / 文件 / 大纲,没有对话面板(不再两个对话并排)
 *  8 配方 Space 右栏写了主区对话 `chat`:按侧栏身份 chat-panel 开出来
 *  9 升级:造一份老存档(组键没有概览、右栏收着、用户关掉了「文件」、没有判定键)重载 → 右栏仍收着,组首多出概览不算换组、
 *    只补概览(「文件」不回来);
 *    对话里出提示,点它展开到概览;重载后不再出
 *
 * 需先 npm run build。用法:npm run check:rightrules(截图落 SHOT_DIR,缺省系统临时目录)
 */
const fs = require('fs')
const path = require('path')
const { launch, boot, enterSpace, makeReporter, shotDir, sleep } = require('./lib/uiux-electron.cjs')

const R = makeReporter()
const SHOTS = shotDir('rightrules')

/** 最小合法 PDF(一页一行字),xref 偏移现算。 */
function tinyPdf() {
  const stream = 'BT /F1 18 Tf 40 100 Td (Spec) Tj ET'
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offs = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

const RECIPE = {
  id: 'rr-recipe', name: { zh: '右栏配方', en: 'Right recipe' }, icon: 'target',
  layout: { main: [{ type: 'agents-detail' }], left: [], right: [{ type: 'chat' }, { type: 'outline' }] },
}

/** 右栏(图标标签、不是左栏的那几组)的标签类型与前台;展开没展开看右边那颗边钮。 */
const rightNow = (win) => win.evaluate(() => {
  const tabs = [...document.querySelectorAll('.dv-tab')].filter((t) => t.querySelector('.wb-tab--icon:not(.wb-tab--left)') && t.getBoundingClientRect().width > 0)
  const type = (t) => t.querySelector('.wb-tab')?.getAttribute('data-view-type') || ''
  const real = tabs.filter((t) => !['sidebar-empty', '__extend'].includes(type(t)))
  return {
    open: document.querySelector('.dv-edge-right')?.getAttribute('aria-pressed') === 'true',
    tabs: real.map(type),
    front: real.filter((t) => t.classList.contains('dv-active-tab')).map(type)[0] ?? null,
  }
})
/** 主区前台标签的类型。 */
const mainFront = (win) => win.evaluate(() => {
  const t = [...document.querySelectorAll('.dv-tab.dv-active-tab')].find((x) => x.querySelector('.wb-tab:not(.wb-tab--icon)'))
  return t?.querySelector('.wb-tab')?.getAttribute('data-view-type') ?? null
})
const link = (win, href) => win.evaluate((h) => { const a = document.createElement('a'); a.href = h; document.body.appendChild(a); a.click(); a.remove() }, href)
const setRight = async (win, open) => {
  if ((await rightNow(win)).open !== open) { await win.locator('.dv-edge-right').first().click(); await sleep(700) }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const TANGU = ['tangu-summary', 'tangu-details', 'workspace', 'outline']
const NOTE = ['chat-panel', 'outline', 'amadeus-backlinks', 'amadeus-graph']

async function main() {
  const ctx = await launch({ tag: 'rightrules', beforeLaunch: ({ home, vault }) => {
    fs.writeFileSync(path.join(vault, 'Alpha.md'), '# Alpha\n\n## One\n\ntext\n')
    fs.writeFileSync(path.join(vault, 'Spec.pdf'), tinyPdf(), 'latin1')
    const dir = path.join(home, 'spaces', RECIPE.id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'space.json'), JSON.stringify(RECIPE))
  } })
  const { win } = ctx
  try {
    await boot(ctx.app, win, { space: 'tangu', width: 1512, height: 950 })
    // boot 为设缺省 Space 重载过一次:「新装」只在判出它的那次启动作数,所以把判定和布局清掉、在这次启动重判(只清一次)
    await win.addInitScript(() => {
      if (sessionStorage.getItem('rr-fresh-boot')) return
      sessionStorage.setItem('rr-fresh-boot', '1')
      for (const k of Object.keys(localStorage)) if (/^(tangu2_layout|tangu2_named_layouts|forsion\.summaryMoved)/.test(k)) localStorage.removeItem(k)
    })
    await win.reload({ waitUntil: 'domcontentloaded' }); await win.waitForSelector('.dv-groupview', { timeout: 30000 }); await sleep(2000)
    await enterSpace(win, 'tangu')
    const row = win.locator('.t2s-srow[data-sel-id="fx-p1"]').first()
    await row.waitFor({ timeout: 20000 }); await row.click(); await sleep(1200)
    const hint = () => win.locator('[data-testid="summary-moved-hint"]').count()
    let r = await rightNow(win)
    const verdict = await win.evaluate(() => localStorage.getItem('forsion.summaryMoved.v1'))
    R.check('0 首启:判定 fresh,右栏自己展开、前台概览、不出提示', verdict === 'fresh' && r.open && r.front === 'tangu-summary' && (await hint()) === 0, `verdict=${verdict} ${JSON.stringify(r)}`)
    await setRight(win, true)
    r = await rightNow(win)
    R.check('1 Tangu 对话:右栏 = 概览 / 详情 / 文件 / 大纲,前台概览', same(r.tabs, TANGU) && r.front === 'tangu-summary', JSON.stringify(r))

    await link(win, 'forsion://note/Alpha.md'); await sleep(2200)
    r = await rightNow(win)
    const m2 = await mainFront(win)
    R.check('2 开笔记:右栏 = 对话面板 / 大纲 / 反链 / 关系图,前台对话面板', same(r.tabs, NOTE) && r.front === 'chat-panel', JSON.stringify(r))
    R.check('2 主区前台仍是笔记', m2 === 'amadeus-editor', String(m2))
    await win.screenshot({ path: path.join(SHOTS, '2-tangu-note.png') })

    await link(win, 'forsion://open?view=amadeus-pdf&pdfPath=Spec.pdf'); await sleep(2200) // 主区就地换成 PDF
    r = await rightNow(win)
    R.check('3 笔记换成 PDF:右栏只剩对话面板', same(r.tabs, ['chat-panel']) && r.front === 'chat-panel', `${JSON.stringify(r)} main=${await mainFront(win)}`)

    await win.locator('.dv-tab').filter({ has: win.locator('.wb-tab[data-view-type="chat"]') }).first().click(); await sleep(1200)
    r = await rightNow(win)
    R.check('4 回到对话:右栏换回 概览 / 详情 / 文件 / 大纲,前台概览', same(r.tabs, TANGU) && r.front === 'tangu-summary', JSON.stringify(r))

    await setRight(win, false)
    await win.locator('.dv-tab').filter({ has: win.locator('.wb-tab[data-view-type="amadeus-pdf"]') }).first().click(); await sleep(1200)
    r = await rightNow(win)
    R.check('5 收着时切到 PDF:右栏照旧收着', !r.open && r.tabs.length === 0, JSON.stringify(r))
    await setRight(win, true)
    r = await rightNow(win)
    R.check('5 展开看到 PDF 那组', same(r.tabs, ['chat-panel']) && r.front === 'chat-panel', JSON.stringify(r))

    // 6 用户把规则带进来的对话面板关掉 → 重载:同组不再对账,不被补回来。负对照:删掉存档里记的组再重载,它就被补回来了
    const reload = async () => { await sleep(1500); await win.reload({ waitUntil: 'domcontentloaded' }); await win.waitForSelector('.dv-groupview', { timeout: 30000 }); await sleep(3000) }
    await win.locator('.dv-tab').filter({ has: win.locator('.wb-tab[data-view-type="chat-panel"]') }).first().click({ button: 'right' })
    await win.locator('.ctx-menu button').filter({ hasText: '关闭' }).first().click(); await sleep(800)
    R.check('6 关掉对话面板', (await rightNow(win)).tabs.length === 0, JSON.stringify(await rightNow(win)))
    await reload()
    r = await rightNow(win)
    R.check('6 重载:关掉的没被补回来', r.tabs.length === 0 && (await mainFront(win)) === 'amadeus-pdf', `${JSON.stringify(r)} main=${await mainFront(win)}`)
    const stripped = await win.evaluate(() => { // 键带账号作用域后缀(tangu2_layout_v4:account:…),逐个剥
      let n = 0
      for (const k of Object.keys(localStorage).filter((x) => x.startsWith('tangu2_layout_v4'))) {
        const b = JSON.parse(localStorage.getItem(k))
        if (!b?.sidebars?.right || !('rule' in b.sidebars.right)) continue
        delete b.sidebars.right.rule
        localStorage.setItem(k, JSON.stringify(b))
        n++
      }
      return n > 0
    })
    const rules = () => win.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tangu2_')).map((k) => {
      try { const b = JSON.parse(localStorage.getItem(k)); return `${k.split(':')[0]}=${b?.sidebars ? b.sidebars.right.rule : Object.entries(b || {}).map(([n, v]) => `${n}:${v?.sidebars?.right?.rule}`).join(',')}` } catch { return k }
    }).join(' '))
    const before = await rules()
    await win.reload({ waitUntil: 'domcontentloaded' }); await win.waitForSelector('.dv-groupview', { timeout: 30000 }); await sleep(3000)
    r = await rightNow(win)
    const all = await win.evaluate(() => [...document.querySelectorAll('.wb-tab[data-view-type]')].map((t) => t.getAttribute('data-view-type')).join(','))
    R.check('6 负对照:存档里没记组 → 重载后按规则补回', stripped && same(r.tabs, ['chat-panel']), `stripped=${stripped} ${JSON.stringify(r)} main=${await mainFront(win)} | before: ${before} | after: ${await rules()} | all: ${all}`)

    await enterSpace(win, 'amadeus'); await sleep(1200)
    await link(win, 'forsion://note/Alpha.md'); await sleep(2000)
    await setRight(win, true)
    r = await rightNow(win)
    R.check('7 笔记 Space 笔记:右栏 = 对话面板 / 大纲 / 反链 / 关系图', same(r.tabs, NOTE), JSON.stringify(r))
    await link(win, 'forsion://open?view=chat'); await sleep(2200)
    r = await rightNow(win)
    R.check('7 主区换成对话:右栏 = 概览 / 详情 / 文件 / 大纲,没有对话面板', same(r.tabs, TANGU) && r.front === 'tangu-summary', `${JSON.stringify(r)} main=${await mainFront(win)}`)
    await win.screenshot({ path: path.join(SHOTS, '7-amadeus-chat.png') })

    const entered = await enterSpace(win, RECIPE.id); await sleep(1500)
    await setRight(win, true)
    r = await rightNow(win)
    R.check('8 配方右栏写的 chat → 开成对话面板', entered && same(r.tabs, ['chat-panel', 'outline']), `entered=${entered} ${JSON.stringify(r)}`)
    await win.screenshot({ path: path.join(SHOTS, '8-recipe.png') })

    // 9 升级:右栏收着存一份,再把它改成概览上线前的样子(组键没有概览、暂存里没有概览、没有判定键)
    await enterSpace(win, 'tangu'); await sleep(1200)
    await win.locator('.t2s-srow[data-sel-id="fx-p1"]').first().click(); await sleep(1200)
    await setRight(win, true)
    await win.locator('.dv-tab:has(.wb-tab--icon:not(.wb-tab--left)):has([data-view-type="outline"])').first().click(); await sleep(600)
    await setRight(win, false); await sleep(1500)
    const aged = await win.evaluate(() => {
      let n = 0
      for (const k of Object.keys(localStorage).filter((x) => x.startsWith('tangu2_layout'))) {
        let b; try { b = JSON.parse(localStorage.getItem(k)) } catch { continue }
        const rr = b?.sidebars?.right
        if (!rr || typeof rr.rule !== 'string' || !rr.rule.startsWith('tangu-summary|')) continue
        rr.rule = rr.rule.slice('tangu-summary|'.length)
        // 老布局里没有概览;用户还关掉过「文件」(升级不许把它补回来)。暂存和停放在 Dockview JSON 里的面板都去掉
        const drop = (t) => t === 'tangu-summary' || t === 'workspace'
        rr.stash = (rr.stash || []).filter((v) => !drop(v.type))
        const dv = b.dockview || {}
        const gone = new Set(Object.entries(dv.panels || {}).filter(([, p]) => p?.params?.__loc === 'right' && drop(p?.params?.__type)).map(([id]) => id))
        for (const id of gone) delete dv.panels[id]
        const walk = (n) => {
          if (!n) return
          if (Array.isArray(n.data)) n.data.forEach(walk)
          else if (n.data && Array.isArray(n.data.views)) {
            n.data.views = n.data.views.filter((id) => !gone.has(id))
            if (gone.has(n.data.activeView)) n.data.activeView = n.data.views[0]
          }
        }
        walk(dv.grid?.root)
        rr.visible = false
        localStorage.setItem(k, JSON.stringify(b)); n++
      }
      localStorage.removeItem('forsion.summaryMoved.v1')
      return n
    })
    await reload()
    r = await rightNow(win)
    const v9 = await win.evaluate(() => localStorage.getItem('forsion.summaryMoved.v1'))
    R.check('9 升级:右栏仍收着,判定 pending', aged > 0 && !r.open && v9 === 'pending', `aged=${aged} verdict=${v9} ${JSON.stringify(r)}`)
    await win.locator('[data-testid="summary-moved-hint"]').first().waitFor({ timeout: 8000 }).catch(() => {})
    R.check('9 升级:对话里出「概览搬到右栏」提示', (await hint()) === 1, `hint=${await hint()}`)
    await win.screenshot({ path: path.join(SHOTS, '9-upgrade-hint.png') })
    await win.locator('[data-testid="summary-moved-hint"] .t2-bgstrip-main').first().click(); await sleep(1200)
    r = await rightNow(win)
    // 顺序不卡:收着时停放的面板由 reconcileParkedSidebar 接回,暂存里新多的概览经 openView 排在末尾
    R.check('9 点提示:右栏展开、前台概览;用户关掉的「文件」没被补回来', r.open && r.front === 'tangu-summary' && same([...r.tabs].sort(), ['outline', 'tangu-details', 'tangu-summary']), JSON.stringify(r))
    await reload()
    R.check('9 点过后重载不再出提示', (await hint()) === 0 && (await win.evaluate(() => localStorage.getItem('forsion.summaryMoved.v1'))) === 'done', `hint=${await hint()}`)
  } finally {
    await ctx.close()
  }
  console.log(`截图:${SHOTS}`)
  process.exitCode = R.summary() ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
