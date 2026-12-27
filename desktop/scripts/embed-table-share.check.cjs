// 笔记里嵌的多维表自带「共享 / 发布」(components/useTableShare.tsx)。跑生产 UnifiedPage(台架 `?upage&upane`),云端接口是桩,不发请求。
//   S  点分享:卡对着解析后的完整路径和当前视图;卡在视口里、挂在编辑器外面;开和关都不动编辑器选区、不选中嵌入块、不写盘。
//   F  问卷编辑页:「发布」按钮打开卡的发布页签;关掉后同上。
//   P  手机宽度:按钮在屏内、不被挤没。  R  只读的笔记里没有按钮。
// 用法:npm run check:embedshare(worktree 里设 HARNESS_URL 指独立端口);`--shot=目录` 存 1× 截图。
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const URL = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const SHOT = (process.argv.find((a) => a.startsWith('--shot=')) || '').slice('--shot='.length)
if (SHOT) fs.mkdirSync(SHOT, { recursive: true })
const results = []
const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  | ${JSON.stringify(detail)}`}`) }

const DB = { version: 1, name: 'Tasks', columns: [{ id: 'name', name: '名称', type: 'text' }, { id: 'note', name: '说明', type: 'text' }],
  rows: [{ id: 'r1', cells: { name: '第一条', note: '甲' } }, { id: 'r2', cells: { name: '第二条', note: '乙' } }],
  views: [{ id: 'v1', name: '表格', type: 'table' }, { id: 'f1', name: '报名', type: 'form', form: { fields: [{ colId: 'name' }, { colId: 'note' }] } }] }
const MD = '# 计划\n\n前面一段。\n\n![[Tasks.db]]\n\n中间一段。\n\n![[Tasks.db|报名]]\n\n' + '后面一段。\n\n'.repeat(12)

async function open(browser, width, extra = '') {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width, height: 850 } })
  page.on('pageerror', (e) => check('页面没有报错', false, String(e)))
  await page.goto(`${URL}?upage&upane${extra}&useed=${encodeURIComponent('x\n')}`, { waitUntil: 'domcontentloaded', timeout: 180000 })
  await page.waitForSelector('.unified-body .ProseMirror', { timeout: 180000 })
  await page.waitForFunction(() => !!window.__upage?.probe?.view?.(), null, { timeout: 30000 })
  await page.evaluate(async ({ md, db }) => {
    const { usePageStore } = await import('/src/amadeus/store/pageStore.ts')
    usePageStore.setState({ vaultRoot: 'cloud://harness' })
    window.__asked = []
    const ask = (what) => async (p) => { window.__asked.push([what, p]); return what === 'publishes' ? { publishes: [] } : null }
    window.amadeusCollab = { pageShare: ask('share'), viewPublishes: ask('publishes'), publishes: async () => [], quota: async () => null, publishView: ask('publish') }
    // 引用只写文件名,文件在别的文件夹里
    window.amadeus.readDatabase = async (_page, ref) => ({ status: 'ok', path: ref.includes('/') ? ref : `Projects/${ref}`, data: structuredClone(db), version: '1' })
    window.__upage.switchFile('Notes/Plan.md', md)
  }, { md: MD, db: DB })
  await page.waitForFunction(() => document.querySelectorAll('.unified-embed .amx-db-viewtabs, .unified-embed .amx-db-iconbtn').length > 1, null, { timeout: 60000 })
  await page.waitForTimeout(800)
  return page
}
const state = (page) => page.evaluate(() => {
  const v = window.__upage.probe.view()
  const c = document.querySelector('.amxc-card'), r = c?.getBoundingClientRect()
  return { sel: JSON.stringify(v.state.selection.toJSON()), focus: v.hasFocus(), writes: window.__upage.writes.length, picked: document.querySelectorAll('.ProseMirror-selectednode').length,
    card: r && { in: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, outside: !c.closest('.ProseMirror'), top: c.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 12)), tab: c.querySelector('.amxc-tabs .on')?.textContent, text: c.innerText }, asked: window.__asked }
})
const shot = (page, name) => (SHOT ? page.screenshot({ path: path.join(SHOT, `${name}.png`) }) : null)

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    const page = await open(browser, 1200)
    const btn = page.locator('.unified-embed [data-db-share]')
    check('S1 两处嵌入各有一颗按钮,提示写明是这张表', await btn.count() === 2 && await btn.first().getAttribute('title') === '共享 / 发布这张表', [await btn.count()])
    // 选中「前面一段」里的两个字
    await page.evaluate(() => {
      const v = window.__upage.probe.view(); let at = 0
      v.state.doc.descendants((n, p) => { if (!at && n.isTextblock && n.textContent.startsWith('前面')) at = p + 1 })
      v.focus(); const T = v.state.selection.constructor
      v.dispatch(v.state.tr.setSelection(T.create(v.state.doc, at, at + 2)))
    })
    await page.waitForTimeout(200)
    const before = await state(page)
    await shot(page, '1-note')
    await btn.first().click()
    await page.waitForTimeout(500)
    const opened = await state(page)
    await shot(page, '2-share')
    check('S2 卡在视口里、挂在编辑器外、没被盖住', opened.card?.in && opened.card.outside && opened.card.top, opened)
    check('S3 查的是解析后的完整路径', opened.asked.some(([w, p]) => w === 'share' && p === 'Projects/Tasks.db') && opened.asked.every(([, p]) => p === 'Projects/Tasks.db'), opened.asked)
    check('S4 打开后选区不变、没选中嵌入块', opened.sel === before.sel && opened.picked === 0, [before.sel, opened.sel, opened.picked])
    await page.locator('.amxc-x').click()
    await page.waitForTimeout(300)
    const closed = await state(page)
    check('S5 关掉后选区和焦点还在、没写盘', !closed.card && closed.sel === before.sel && closed.focus && closed.picked === 0 && closed.writes === before.writes, { before, closed })
    await btn.first().click()
    await page.mouse.click(20, 830)
    await page.waitForTimeout(300)
    const outside = await state(page)
    check('S6 点卡外面关掉也一样', !outside.card && outside.sel === before.sel && outside.picked === 0, outside)

    const form = page.locator('.unified-embed').nth(1)
    await form.scrollIntoViewIfNeeded()
    if (!await form.locator('[data-fe-publish]').count()) await form.getByText('编辑', { exact: true }).first().click()
    const pub = form.locator('[data-fe-publish]')
    await pub.waitFor({ timeout: 10000 })
    await pub.scrollIntoViewIfNeeded()
    const sel = (await state(page)).sel
    await shot(page, '3-form')
    await pub.click()
    await page.waitForTimeout(500)
    const publish = await state(page)
    await shot(page, '4-publish')
    check('F1「发布」直接到发布页签,对着这张表', publish.card?.tab === '发布' && publish.card.in && publish.card.outside && publish.asked.every(([, p]) => p === 'Projects/Tasks.db'), publish)
    check('F2 选区不变、没选中嵌入块', publish.sel === sel && publish.picked === 0, [sel, publish.sel, publish.picked])
    await page.locator('.amxc-x').click()
    await page.waitForTimeout(300)
    const after = await state(page)
    check('F3 关掉后选区不变、没写盘', !after.card && after.sel === sel && after.picked === 0 && after.writes === before.writes, after)
    await page.close()

    const phone = await open(browser, 390)
    const b = phone.locator('.unified-embed [data-db-share]').first()
    await b.scrollIntoViewIfNeeded()
    const box = await b.boundingBox()
    await shot(phone, '5-phone')
    await b.click()
    await phone.waitForTimeout(500)
    const small = await state(phone)
    await shot(phone, '6-phone-share')
    check('P1 按钮在屏内,点开的卡也在屏内', box && box.x >= 0 && box.x + box.width <= 390 && box.width >= 20 && small.card?.in, { box, card: small.card })
    await phone.close()

    const ro = await open(browser, 1200, '&uro')
    check('R1 只读的笔记里没有按钮', await ro.locator('.unified-embed .amx-db').count() > 0 && await ro.locator('[data-db-share]').count() === 0)
  } finally { await browser.close() }
  const bad = results.filter((r) => !r).length
  console.log(`\n${results.length - bad}/${results.length} 通过`)
  process.exit(bad ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
