// 块转成页面 + Notion 键位 + 块菜单搜索 + 页面行(方案 docs/ToBeImproved/块转页面与Notion借鉴方案_2026-12-04)。
// 台架:?upage&utp(内存 vault 带页表 / 反链 / 回收站,见 harness.tsx 的 `&utp`)。
// 用法:node scripts/e2e-editor.cjs --check=turnpage [--only=T1,T9]
//  T1 标题整节转页面:子页面正文 / 原处页面行 / 别处 [[原页#锚]] 改指新页   T2 ⌘Z:原文回来、子页面进回收站、别处链接改回
//  T3 ⌘⇧Z:子页面按原内容建回来、链接再改过去   T4 列表项(带子项)   T5 一段话(正文空)   T6 多块合成一页
//  T7 建子页面期间原处被改 → 只建不删   T8 表格格子里不转   T9 ⌘⌥0–9 照 Notion   T10 ⌘⌥T 全部折叠 ⇄ 展开
//  T11 ⌘⇧U 回父页   T12 块菜单搜索格   T13 页面行画法   T14 左栏新建子页面 → 父页末尾一行   T15 子页面改过 → 撤销不删
//  T16 代码块转页面 → 缺省页名
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const URL = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const ONLY = ((process.argv.find((a) => a.startsWith('--only=')) || '').slice('--only='.length)).split(',').filter(Boolean)
const PM = '.unified-body .ProseMirror'
const results = []
function check(name, ok, detail) {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${detail}` : ''}`)
}
const want = (g) => !ONLY.length || ONLY.includes(g)
// 台架在 macOS 上跑(chromium 认 MacIntel → ⌘⌥);别的系统走 Ctrl+Shift。
const MAC = process.platform === 'darwin'
const turnKey = (d) => (MAC ? `Meta+Alt+Digit${d}` : `Control+Shift+Digit${d}`)
const UNDO = MAC ? 'Meta+z' : 'Control+z'
const REDO = MAC ? 'Meta+Shift+z' : 'Control+Shift+z'

async function open(browser, md, other) {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 900 } })
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  const q = `?upage&utp&useed=${encodeURIComponent(md)}${other != null ? `&useed2=${encodeURIComponent(other)}` : ''}`
  await page.goto(`${URL}${q}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForSelector(PM, { timeout: 120000 })
  await page.evaluate(() => {
    window.__toasts = []
    window.addEventListener('amadeus:toast', (e) => window.__toasts.push(e.detail.text))
  })
  await page.waitForTimeout(500)
  return page
}
const shape = (page) => page.evaluate(() => {
  const v = window.__upage.probe.view()
  const out = []
  const walk = (n, depth) => n.forEach((c) => {
    const label = c.type.name + (c.type.name === 'heading' ? c.attrs.level : '') + (c.attrs.checked != null ? (c.attrs.checked ? '[x]' : '[ ]') : '')
    if (c.isTextblock) out.push('  '.repeat(depth) + label + ':' + JSON.stringify(c.textContent))
    else if (c.isLeaf) out.push('  '.repeat(depth) + label)
    else { out.push('  '.repeat(depth) + label); walk(c, depth + 1) }
  })
  walk(v.state.doc, 0)
  return out.join(' / ')
})
const caretAtText = (page, text) => page.evaluate((text) => {
  const v = window.__upage.probe.view()
  let hit = null
  v.state.doc.descendants((n, p) => {
    if (hit != null) return false
    if (n.isTextblock && n.textContent.includes(text)) { hit = p + 1 + n.textContent.indexOf(text) + 1; return false }
    return true
  })
  const S = v.state.selection.constructor
  v.dispatch(v.state.tr.setSelection(S.near(v.state.doc.resolve(hit))))
  v.focus()
  return hit
}, text)
const vget = (page, p) => page.evaluate((p) => window.__upage.vault.get(p) ?? null, p)
const vkeys = (page) => page.evaluate(() => [...window.__upage.vault.keys()].sort())
const toasts = (page) => page.evaluate(() => window.__toasts.slice())
const flushDisk = async (page) => { await page.evaluate(() => window.__upage.probe.flush?.()); await page.waitForTimeout(300) }
async function waitFor(page, fn, arg, ms = 4000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await page.evaluate(fn, arg)
    if (v || Date.now() > end) return v
    await page.waitForTimeout(80)
  }
}
const hasKey = (page, p, on = true, ms) => waitFor(page, ({ p, on }) => window.__upage.vault.has(p) === on, { p, on }, ms)

const SECTION_MD = '# 周会\n\n开场白。\n\n## 竞品调研\n\n调研内容一。\n\n### 细节\n\n细节内容 ^abc\n\n## 下周计划\n\n计划内容。\n'
const OTHER_MD = '参考 [[Unified#竞品调研]]、[[Unified#细节]]、[[Unified#^abc]]、[[Unified#下周计划]]。\n'
const OTHER_AFTER = '参考 [[竞品调研]]、[[竞品调研#细节]]、[[竞品调研#^abc]]、[[Unified#下周计划]]。\n'
const CHILD = 'Unified.fd/竞品调研.md'

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    /** 打开标题整节那份种子,把「竞品调研」一节转成页面,等子页面落盘、原处换好、别处链接改完。 */
    const turnSection = async () => {
      const page = await open(browser, SECTION_MD, OTHER_MD)
      await caretAtText(page, '竞品调研')
      await page.keyboard.press(turnKey(9))
      await hasKey(page, CHILD)
      await waitFor(page, (s) => document.querySelector(s)?.textContent.includes('竞品调研') && !document.querySelector(s)?.textContent.includes('调研内容一'), PM)
      await waitFor(page, (t) => window.__upage.vault.get('Other.md') === t, OTHER_AFTER)
      return page
    }
    if (want('T15')) {
      // 子页面改过 → ⌘Z 只撤原页,子页面留着(提示)
      const page = await turnSection()
      await page.evaluate((p) => window.__upage.vault.set(p, window.__upage.vault.get(p) + '\n改过一句。\n'), CHILD)
      await page.locator(PM).focus()
      await page.keyboard.press(UNDO)
      await waitFor(page, (s) => document.querySelector(s)?.textContent.includes('调研内容一'), PM)
      await waitFor(page, () => window.__toasts.some((t) => t.includes('已改过')), null)
      await waitFor(page, (t) => window.__upage.vault.get('Other.md') === t, OTHER_MD)
      const kept = await vget(page, CHILD)
      const other2 = await vget(page, 'Other.md')
      check('T15 子页面改过 → ⌘Z 恢复原文、子页面留着并提示、别处链接改回', kept != null && kept.includes('改过一句') && other2 === OTHER_MD && (await toasts(page)).some((t) => t.includes('已改过')),
        JSON.stringify({ kept: kept && kept.slice(-12), other2 }))
      await page.close()
    }
    if (want('T1') || want('T2') || want('T3')) {
      const page = await turnSection()
      const child = await vget(page, CHILD)
      const sh = await shape(page)
      const row = await page.evaluate((s) => {
        const p = document.querySelector(`${s} p.amx-pagerow`)
        return p ? { text: p.innerText.trim(), page: !!p.querySelector('.wikilink.wikilink-page'), icon: !!p.querySelector('.wikilink-page svg.wikilink-ic') } : null
      }, PM)
      await flushDisk(page)
      const disk = await vget(page, 'Unified.md')
      const other = await vget(page, 'Other.md')
      const ts = await toasts(page)
      if (want('T1')) {
        check('T1a 标题整节进子页面(标题成页名、不进正文;下一个同级标题之后不带)',
          child != null && child.includes('调研内容一。') && child.includes('### 细节') && child.includes('细节内容 ^abc') && !child.includes('竞品调研') && !child.includes('下周计划'),
          JSON.stringify(child))
        check('T1b 原处一行 [[竞品调研]],其余不动', sh.includes('paragraph:"[[竞品调研]]"') && sh.includes('heading2:"下周计划"') && !sh.includes('调研内容一') && sh.includes('开场白'), sh)
        check('T1c 原页落盘是那行双链', disk.includes('[[竞品调研]]') && !disk.includes('## 竞品调研') && disk.includes('## 下周计划'), JSON.stringify(disk))
        check('T1d 原处画成页面行(图标 + 页名)', row && row.text === '竞品调研' && row.page && row.icon, JSON.stringify(row))
        check('T1e 别处 [[原页#锚]] 改指新页:成页名的标题去锚、小标题与块 ID 带过去、没搬走的不动', other === OTHER_AFTER, JSON.stringify(other))
        check('T1f 提示「已转成页面」', ts.some((t) => t.includes('已转成页面「竞品调研」')), JSON.stringify(ts))
      }
      if (want('T2') || want('T3')) {
        await page.locator(PM).focus()
        await page.keyboard.press(UNDO)
        await waitFor(page, (s) => document.querySelector(s)?.textContent.includes('调研内容一'), PM)
        await hasKey(page, CHILD, false)
        await waitFor(page, (t) => window.__upage.vault.get('Other.md') === t, OTHER_MD)
        const sh2 = await shape(page)
        const trashed = await page.evaluate(() => window.__upage.trashed.slice())
        const other2 = await vget(page, 'Other.md')
        check('T2 ⌘Z:原文回来、子页面进回收站、别处链接改回原页',
          sh2.includes('heading2:"竞品调研"') && sh2.includes('调研内容一') && !sh2.includes('[[竞品调研]]') && trashed.includes(CHILD) && other2 === OTHER_MD,
          JSON.stringify({ sh2, trashed, other2 }))
        if (want('T3')) {
          await page.keyboard.press(REDO)
          await hasKey(page, CHILD, true)
          await waitFor(page, (t) => window.__upage.vault.get('Other.md') === t, OTHER_AFTER)
          const sh3 = await shape(page)
          const child3 = await vget(page, CHILD)
          check('T3 ⌘⇧Z:页面行回来、子页面按原内容建回来、链接再改过去',
            sh3.includes('paragraph:"[[竞品调研]]"') && child3 === child && (await vget(page, 'Other.md')) === OTHER_AFTER,
            JSON.stringify({ sh3, same: child3 === child }))
        }
      }
      await page.close()
    }

    if (want('T4')) {
      const page = await open(browser, '- 项目A\n  - 子一\n  - 子二\n- 项目B\n')
      await caretAtText(page, '项目A')
      await page.keyboard.press(turnKey(9))
      await hasKey(page, 'Unified.fd/项目A.md')
      await waitFor(page, (s) => !document.querySelector(s)?.textContent.includes('子一'), PM)
      const child = await vget(page, 'Unified.fd/项目A.md')
      const sh = await shape(page)
      const row = await page.evaluate((s) => !!document.querySelector(`${s} li p.amx-pagerow`), PM)
      await flushDisk(page)
      const disk = await vget(page, 'Unified.md')
      check('T4 列表项:页名 = 这一项,子项进正文;原处留一项 `- [[项目A]]`(画成页面行)',
        /- 子一\n- 子二/.test(child || '') && sh.includes('paragraph:"[[项目A]]"') && sh.includes('项目B') && row && /- \[\[项目A\]\]\n- 项目B/.test(disk),
        JSON.stringify({ child, sh, disk }))
      await page.close()
    }

    if (want('T5')) {
      const page = await open(browser, '一段话会变成页名。\n\n另一段。\n')
      await caretAtText(page, '一段话')
      await page.keyboard.press(turnKey(9))
      const p = 'Unified.fd/一段话会变成页名。.md'
      await hasKey(page, p)
      await waitFor(page, (s) => document.querySelector(`${s} p.amx-pagerow`), PM)
      const child = await vget(page, p)
      const sh = await shape(page)
      check('T5 一段话:页名 = 这段文字,正文空(同 Notion)', child === '' && sh.includes('paragraph:"[[一段话会变成页名。]]"') && sh.includes('另一段'), JSON.stringify({ child, sh }))
      await page.close()
    }

    if (want('T6')) {
      const page = await open(browser, '甲段。\n\n乙段。\n\n丙段。\n')
      await caretAtText(page, '甲段')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Shift+ArrowDown')
      await page.waitForTimeout(150)
      await page.keyboard.press(turnKey(9))
      await hasKey(page, 'Unified.fd/甲段。.md')
      await waitFor(page, (s) => !document.querySelector(s)?.textContent.includes('乙段'), PM)
      const child = await vget(page, 'Unified.fd/甲段。.md')
      const sh = await shape(page)
      check('T6 多块选中合成一页(页名取第一块),原处一行', /甲段。\n\n乙段。/.test(child || '') && sh.includes('paragraph:"[[甲段。]]"') && sh.includes('丙段') && !sh.includes('乙段'), JSON.stringify({ child, sh }))
      await page.close()
    }

    if (want('T7')) {
      const page = await open(browser, '改动段。\n\n别的段。\n')
      await page.evaluate(() => { window.__upage.casDelayMs = 500 })
      await caretAtText(page, '改动段')
      await page.keyboard.press(turnKey(9))
      await page.waitForTimeout(120)
      await page.keyboard.type('X')
      await page.evaluate(() => { window.__upage.casDelayMs = 0 })
      await hasKey(page, 'Unified.fd/改动段。.md')
      await waitFor(page, () => window.__toasts.some((t) => t.includes('原文先留着')), null)
      const sh = await shape(page)
      check('T7 建子页面期间原处被改 → 子页面建好、原文不删、提示', sh.includes('改X动段') || sh.includes('改动段'), JSON.stringify({ sh, toasts: await toasts(page) }))
      check('T7b 原处没换成页面行', !sh.includes('[[改动段。]]') && (await toasts(page)).some((t) => t.includes('原文先留着')), sh)
      await page.close()
    }

    if (want('T8')) {
      const page = await open(browser, '| a | b |\n| --- | --- |\n| 格子 | c |\n')
      const before = await vkeys(page)
      await caretAtText(page, '格子')
      await page.keyboard.press(turnKey(9))
      await page.waitForTimeout(700)
      const after = await vkeys(page)
      const sh = await shape(page)
      check('T8 表格格子里不转(不建页、不改表、提示)', JSON.stringify(before) === JSON.stringify(after) && sh.includes('格子') && (await toasts(page)).some((t) => t.includes('不能转成页面')), JSON.stringify({ after, toasts: await toasts(page) }))
      await page.close()
    }

    if (want('T9')) {
      const cases = [
        [1, 'heading1:"甲。"'], [2, 'heading2:"甲。"'], [3, 'heading3:"甲。"'], [4, 'list_item[ ]'],
        [5, 'bullet_list'], [6, 'ordered_list'], [7, 'blockquote'], [8, 'code_block:"甲。"'],
      ]
      const got = []
      for (const [d, expect] of cases) {
        const page = await open(browser, '甲。\n')
        await caretAtText(page, '甲')
        await page.keyboard.press(turnKey(d))
        await page.waitForTimeout(250)
        const sh = await shape(page)
        got.push({ d, ok: sh.includes(expect) && (d !== 5 || !sh.includes('[ ]')), sh })
        await page.close()
      }
      check('T9a ⌘⌥1–8 照 Notion:标题 1–3 / 待办 / 无序 / 有序 / 折叠 / 代码', got.every((g) => g.ok), JSON.stringify(got.filter((g) => !g.ok)))
      const page = await open(browser, '# 甲。\n')
      await caretAtText(page, '甲')
      await page.keyboard.press(turnKey(0))
      await page.waitForTimeout(250)
      const sh0 = await shape(page)
      check('T9b ⌘⌥0 = 正文', sh0.startsWith('paragraph:"甲。"'), sh0)
      // 多块选中:⌘⌥2 整批转
      await page.close()
      const p2 = await open(browser, '甲段。\n\n乙段。\n')
      await caretAtText(p2, '甲段')
      await p2.keyboard.press('Escape')
      await p2.keyboard.press('Shift+ArrowDown')
      await p2.keyboard.press(turnKey(2))
      await p2.waitForTimeout(250)
      const sh2 = await shape(p2)
      check('T9c 多块选中 ⌘⌥2 整批转标题 2', sh2.includes('heading2:"甲段。"') && sh2.includes('heading2:"乙段。"'), sh2)
      await p2.close()
    }

    if (want('T10')) {
      const page = await open(browser, '# 一\n\n内容一\n\n# 二\n\n内容二\n')
      await caretAtText(page, '内容一')
      const folded = () => page.evaluate((s) => document.querySelectorAll(`${s} .amx-heading-folded`).length, PM)
      await page.keyboard.press(MAC ? 'Meta+Alt+KeyT' : 'Control+Shift+KeyT')
      await page.waitForTimeout(250)
      const a = await folded()
      await page.keyboard.press(MAC ? 'Meta+Alt+KeyT' : 'Control+Shift+KeyT')
      await page.waitForTimeout(250)
      const b = await folded()
      check('T10 ⌘⌥T:全部折叠 → 再按全部展开', a === 2 && b === 0, JSON.stringify({ a, b }))
      await page.close()
    }

    if (want('T11')) {
      const page = await open(browser, '父页。\n')
      await page.evaluate(() => window.__upage.switchFile('Unified.fd/子页.md', '子页正文。\n'))
      await page.waitForTimeout(900)
      // 台架没有 amadeus.loadPage(读页会失败、把 pendingPage 清掉):直接记下导航去了哪
      await page.evaluate(() => { window.__went = []; window.__upage.pageStore.setState({ loadPage: (p) => { window.__went.push(p); return Promise.resolve() } }) })
      await caretAtText(page, '子页正文')
      await page.keyboard.press(MAC ? 'Meta+Shift+KeyU' : 'Control+Shift+KeyU')
      await page.waitForTimeout(200)
      const went = await page.evaluate(() => window.__went.slice())
      await page.evaluate(() => window.__upage.switchFile('Unified.md'))
      await page.waitForTimeout(900)
      await caretAtText(page, '父页')
      await page.keyboard.press(MAC ? 'Meta+Shift+KeyU' : 'Control+Shift+KeyU')
      await page.waitForTimeout(200)
      const went2 = await page.evaluate(() => window.__went.slice())
      check('T11 ⌘⇧U:子页面里回父页;不在子页面里不动', JSON.stringify(went) === '["Unified.md"]' && went2.length === 1, JSON.stringify({ went, went2 }))
      await page.close()
    }

    if (want('T12')) {
      const page = await open(browser, '丙段。\n\n丁段。\n')
      await caretAtText(page, '丙段')
      await page.keyboard.press('Meta+Alt+Slash')
      await page.waitForTimeout(300)
      const a = await page.evaluate(() => ({ menu: !!document.querySelector('.unified-block-menu'), inSearch: !!document.activeElement?.closest('.ubm-search') }))
      await page.keyboard.type('h1')
      await page.waitForTimeout(150)
      const res = await page.evaluate(() => [...document.querySelectorAll('.ubm-results button')].map((b) => b.textContent.trim()))
      await page.keyboard.press('Enter')
      await page.waitForTimeout(250)
      const sh = await shape(page)
      check('T12a ⌘⌥/ 打开块菜单、焦点在搜索格;打 h1 筛出「标题 1」,↵ 转换', a.menu && a.inSearch && res[0]?.startsWith('标题 1') && sh.includes('heading1:"丙段。"'), JSON.stringify({ a, res, sh }))
      // 焦点不在搜索格时打字也进搜索格(不关菜单、字不落进正文)
      await caretAtText(page, '丁段')
      await page.keyboard.press('Meta+Alt+Slash')
      await page.waitForTimeout(300)
      await page.keyboard.press('ArrowDown')
      await page.waitForTimeout(80)
      const onItem = await page.evaluate(() => document.activeElement?.getAttribute('role'))
      await page.keyboard.type('yanse')
      await page.waitForTimeout(150)
      const b = await page.evaluate(() => ({ q: document.querySelector('.ubm-search input')?.value, menu: !!document.querySelector('.unified-block-menu') }))
      const shb = await shape(page)
      check('T12b 焦点在菜单项上打字 → 字进搜索格,正文不动', onItem === 'menuitem' && b.q === 'yanse' && b.menu && shb.includes('paragraph:"丁段。"'), JSON.stringify({ onItem, b, shb }))
      await page.keyboard.press('Escape')
      await page.waitForTimeout(100)
      const c1 = await page.evaluate(() => ({ q: document.querySelector('.ubm-search input')?.value, menu: !!document.querySelector('.unified-block-menu') }))
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)
      const c2 = await page.evaluate(() => !!document.querySelector('.unified-block-menu'))
      check('T12c Esc 先清空搜索格、再按才关菜单', c1.q === '' && c1.menu && !c2, JSON.stringify({ c1, c2 }))
      await page.keyboard.press('Meta+Alt+Slash')
      await page.waitForTimeout(300)
      await page.keyboard.type('zzqqxx')
      await page.waitForTimeout(150)
      const d = await page.evaluate(() => ({ empty: document.querySelector('.ubm-empty')?.textContent, menu: !!document.querySelector('.unified-block-menu') }))
      check('T12d 没有匹配:显示「没有匹配的操作」,菜单不关', d.empty === '没有匹配的操作' && d.menu, JSON.stringify(d))
      await page.keyboard.press('Escape')
      await page.keyboard.type('红色背景')
      await page.waitForTimeout(200)
      const res2 = await page.evaluate(() => [...document.querySelectorAll('.ubm-results button')].map((b) => b.textContent.trim()))
      await page.keyboard.press('Enter')
      await page.waitForTimeout(250)
      const color = await page.evaluate(() => { const v = window.__upage.probe.view(); let a = null; v.state.doc.descendants((n) => { if (a == null && n.textContent.includes('丁段')) { a = JSON.stringify(n.attrs) + JSON.stringify(n.marks.map((m) => m.attrs)) } return a == null }); return a })
      check('T12e 颜色组可搜:「红色背景」↵ 上色', res2[0] === '红色背景' && /red/.test(color || ''), JSON.stringify({ res2: res2.slice(0, 3), color }))
      await caretAtText(page, '丁段')
      await page.keyboard.press('Meta+Alt+Slash')
      await page.waitForTimeout(300)
      await page.keyboard.type('删除')
      await page.waitForTimeout(150)
      const res3 = await page.evaluate(() => [...document.querySelectorAll('.ubm-results button')].map((b) => b.textContent.trim()))
      await page.keyboard.press('Enter')
      await page.waitForTimeout(250)
      const sh3 = await shape(page)
      check('T12f 操作组可搜:「删除」↵ 删掉这块', res3.includes('删除') && !sh3.includes('丁段'), JSON.stringify({ res3, sh3 }))
      await page.close()
    }

    if (want('T13')) {
      const page = await open(browser, '[[Embedded]]\n\n[[不存在的页]]\n\n文字 [[Embedded]] 混排。\n\n[[Embedded#标题]]\n\n[[Embedded|别名]]\n\n| [[Embedded]] | b |\n| --- | --- |\n| c | d |\n')
      await page.waitForTimeout(500)
      const rows = await page.evaluate((s) => [...document.querySelectorAll(`${s} p.amx-pagerow`)].map((p) => p.innerText.trim()), PM)
      check('T13 页面行只画「一段里只有一条指向已有笔记、不带锚」的那几行(别名照显示;未解析 / 混排 / 带锚 / 表格格子不画)',
        JSON.stringify(rows) === JSON.stringify(['Embedded', '别名']), JSON.stringify(rows))
      await page.close()
    }

    if (want('T14')) {
      const page = await open(browser, '父页第一段。\n', '别处。\n')
      // 裸名按「同目录 → 本页 .fd 子页面 → 全库」解析:子页面的裸名从父页解析得到它自己;同目录有同名笔记时才带路径。
      const r = await page.evaluate(async () => {
        const m = await import('/src/amadeus/unified/turnPageLinks.ts')
        const a = await m.appendPageRow('Other.md', 'Other.fd/新页.md', ['Embedded.md', 'Other.fd/新页.md', 'Other.md', 'Unified.md'])
        const a2 = await m.appendPageRow('Other.md', 'Other.fd/重名.md', ['Embedded.md', 'Other.fd/重名.md', 'Other.md', 'Unified.md', '重名.md'])
        const b = await m.appendPageRow('Unified.md', 'Unified.fd/新页.md', ['Embedded.md', 'Other.md', 'Unified.fd/新页.md', 'Unified.md'])
        return { a, a2, b }
      })
      await page.waitForTimeout(200)
      const other = await vget(page, 'Other.md')
      const sh = await shape(page)
      check('T14a 父页没开:带基线写,末尾加一行 [[新页]];同目录有同名笔记 → 带路径', r.a && r.a2 && other === '别处。\n\n[[新页]]\n\n[[Other.fd/重名]]\n', JSON.stringify({ r, other }))
      check('T14b 父页开着:走它的编辑器插在末尾', r.b && /paragraph:"\[\[新页\]\]"$/.test(sh), sh)
      await page.close()
    }

    if (want('T17')) {
      // 列表里多选两项 → 一页(子页面里是一只列表),原处一项
      // 列表项上 Esc + Shift+↓ 不往下扩(现有行为);列表里多选靠拖一段文字跨过几项 —— 这里直接放一个跨两项的文字选区
      const page = await open(browser, '- 甲项\n- 乙项\n- 丙项\n')
      await page.evaluate(() => {
        const v = window.__upage.probe.view()
        const at = (t) => { let h = null; v.state.doc.descendants((n, p) => { if (h == null && n.isTextblock && n.textContent.includes(t)) h = p + 2; return h == null }); return h }
        v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, at('甲项'), at('乙项'))))
        v.focus()
      })
      await page.waitForTimeout(150)
      await page.keyboard.press(turnKey(9))
      await hasKey(page, 'Unified.fd/甲项.md')
      await waitFor(page, (s) => !document.querySelector(s)?.textContent.includes('乙项'), PM)
      const child = await vget(page, 'Unified.fd/甲项.md')
      const sh = await shape(page)
      check('T17 同一列表里多选两项 → 合成一页(两项原样成列表),原处一项', /- 甲项\n- 乙项/.test(child || '') && sh.includes('paragraph:"[[甲项]]"') && sh.includes('丙项') && !sh.includes('乙项'), JSON.stringify({ child, sh, toasts: await toasts(page), sel: await page.evaluate(() => window.__upage.probe.view().state.selection.toJSON()) }))
      await page.close()
    }

    if (want('T18')) {
      // 当页名会丢东西 → 那一行照样留进正文:超长段落、带双链 / 加粗的标题
      const long = '这一段话特别长'.repeat(10) + '。'
      const page = await open(browser, `${long}\n\n## 关于 [[Embedded]] 的 **讨论**\n\n小节正文。\n`)
      await caretAtText(page, '这一段话')
      await page.keyboard.press(turnKey(9))
      const n1 = await waitFor(page, () => [...window.__upage.vault.keys()].find((k) => k.startsWith('Unified.fd/')) ?? null, null)
      const c1 = n1 ? await vget(page, n1) : null
      await caretAtText(page, '关于')
      await page.keyboard.press(turnKey(9))
      const n2 = await waitFor(page, () => [...window.__upage.vault.keys()].filter((k) => k.startsWith('Unified.fd/')).find((k) => k.includes('讨论')) ?? null, null)
      const c2 = n2 ? await vget(page, n2) : null
      check('T18a 超长段落:页名截 60 字,整段留在子页面正文', n1 && [...n1.split('/').pop().replace(/\.md$/, '')].length === 60 && c1 === `${long}\n`, JSON.stringify({ n1, c1 }))
      check('T18b 标题带双链 / 加粗:页名是纯文字,标题原样留在正文首行', n2 === 'Unified.fd/关于 Embedded 的 讨论.md' && /^## 关于 \[\[Embedded\]\] 的 \*\*讨论\*\*\n\n小节正文。/.test(c2 || ''), JSON.stringify({ n2, c2 }))
      await page.close()
    }

    if (want('T19')) {
      // 连转两次、撤两次:两篇子页面都进回收站
      const page = await open(browser, '第一段。\n\n第二段。\n\n第三段。\n')
      await caretAtText(page, '第一段')
      await page.keyboard.press(turnKey(9))
      await hasKey(page, 'Unified.fd/第一段。.md')
      await page.waitForTimeout(300)
      await caretAtText(page, '第二段')
      await page.keyboard.press(turnKey(9))
      await hasKey(page, 'Unified.fd/第二段。.md')
      await page.waitForTimeout(300)
      await page.locator(PM).focus()
      await page.keyboard.press(UNDO)
      await page.waitForTimeout(500)
      await page.keyboard.press(UNDO)
      await hasKey(page, 'Unified.fd/第一段。.md', false)
      await hasKey(page, 'Unified.fd/第二段。.md', false)
      const keys = await vkeys(page)
      const sh = await shape(page)
      check('T19 连转两次、撤两次:两段都回来、两篇子页面都进回收站', !keys.some((k) => k.startsWith('Unified.fd/')) && sh.includes('paragraph:"第一段。"') && sh.includes('paragraph:"第二段。"'), JSON.stringify({ keys, sh }))
      await page.close()
    }

    if (want('T20')) {
      // 转完紧跟着打字:打字单独一步;撤两次(打字、转换)→ 再重做转换,子页面建回来、页面行回来
      const page = await open(browser, '要转的段。\n\n另一段。\n')
      await caretAtText(page, '要转的段')
      await page.keyboard.press(turnKey(9))
      await hasKey(page, 'Unified.fd/要转的段。.md')
      await caretAtText(page, '另一段')
      await page.keyboard.type('Z')
      await page.waitForTimeout(100)
      await page.keyboard.press(UNDO)
      await page.waitForTimeout(250)
      const a = await shape(page)
      await page.keyboard.press(UNDO)
      await hasKey(page, 'Unified.fd/要转的段。.md', false)
      await page.keyboard.press(REDO)
      await hasKey(page, 'Unified.fd/要转的段。.md', true)
      const b = await shape(page)
      check('T20 转完紧跟着打字:⌘Z 先撤打字,再撤转换;⌘⇧Z 重做转换时子页面建回来',
        a.includes('paragraph:"[[要转的段。]]"') && !a.includes('Z') && b.includes('paragraph:"[[要转的段。]]"') && (await vget(page, 'Unified.fd/要转的段。.md')) === '', JSON.stringify({ a, b }))
      await page.close()
    }

    if (want('T21')) {
      // 建子页面期间前面插进一段一模一样的:换的仍是原来那一段(区间跟着映射)
      const page = await open(browser, '开头。\n\n草稿。\n')
      await page.evaluate(() => { window.__upage.casDelayMs = 500 })
      await caretAtText(page, '草稿')
      await page.keyboard.press(turnKey(9))
      await page.waitForTimeout(100)
      await page.evaluate(() => {
        const v = window.__upage.probe.view()
        const para = v.state.schema.nodes.paragraph.create(null, v.state.schema.text('草稿。'))
        v.dispatch(v.state.tr.insert(0, para))
      })
      await page.evaluate(() => { window.__upage.casDelayMs = 0 })
      await hasKey(page, 'Unified.fd/草稿。.md')
      await waitFor(page, (s) => document.querySelector(`${s} p.amx-pagerow`), PM)
      const sh = await shape(page)
      check('T21 建页期间前面插进同样一段:换掉的是原来那段,插进来的留着', sh === 'paragraph:"草稿。" / paragraph:"开头。" / paragraph:"[[草稿。]]"', sh)
      await page.close()
    }

    if (want('T16')) {
      const page = await open(browser, '前文。\n\n```js\nconst a = 1\n```\n')
      await caretAtText(page, 'const a')
      await page.keyboard.press(turnKey(9))
      const name = await waitFor(page, () => [...window.__upage.vault.keys()].find((k) => k.startsWith('Unified.fd/')) ?? null, null)
      const child = name ? await vget(page, name) : null
      check('T16 代码块转页面:缺省页名、整块进正文', name === 'Unified.fd/未命名.md' && /```js\nconst a = 1\n```/.test(child || ''), JSON.stringify({ name, child }))
      await page.close()
    }
  } finally {
    await browser.close()
  }
  const pass = results.filter(Boolean).length
  console.log(`\n${pass}/${results.length} 通过`)
  process.exit(pass === results.length ? 0 : 1)
}

main().catch((e) => { console.error(e); process.exit(1) })
