// [[ / @ 补全面板的回归仪器(npm run check:wikisuggest;真 Chromium × 生产 UnifiedPage 台架)。
// 由来:2026-09-27 编辑器评审 L-02/L-03/L-04/L-08,四条都只在真浏览器里量得出来:
//   L-02 在已闭合的 [[链接]] 里改目标名,选中候选后变成 `[[新名]]旧尾]]` —— 须只替换目标名,保留 #锚点/|别名;
//   L-03 代码块 / 行内代码里的 [[ 与 @ 照样弹面板、劫持 Enter/Tab —— 代码里须恒字面;
//   L-04 编辑器失焦后面板不关、继续在 window 捕获阶段劫持 ↑↓/Enter —— 失焦即关,按键只在编辑器持焦时拦;
//   L-08 输入法组字时 ↓/Enter 被面板抢走(拼音选词回车直接插入候选)—— 组字一律放行。
//   L-13 [[ 空查询最近优先;`名#` 列标题、`名#^` 只列已有块 ID(`[[#` = 本篇);解析不到 / 带锚点不给「新建」;fm 别名是候选。
//   L-14 正文 #标签 渲染成可点胶囊(光标行露源码)、点击发 amadeus:open-tag、`#` 补全(打字才弹、Esc 闩锁、代码里不弹)。
//   L-18 汉字 / 中文标点紧挨 `@` 照弹提及面板,ASCII 邮箱形态(`mail@Me`)不弹(拍板 #18,与 mdMarks 同一个字符类)。
//   L-21 `[[` 面板 Esc 闩锁:Esc 后接着打字 / 移光标不重弹,紧跟的回车不改写正文;删掉 `[[` 重打才解闩。
//        合成 KeyboardEvent 的 isComposing 到不了页面,必须走 CDP Input.imeSetComposition 起真组合。
//   G-01 全库还没建的笔记(别处写过 [[Forsion]],库里没有 Forsion.md)也是候选(12-04 用户,Obsidian 同款):灰字「未创建」,
//        排在真笔记后、空查询不列、已解析 / 文件类 / 只出现在本篇里的(正在敲的半截:`[[` 自动补 `]]`、存盘就成了链接)不列,
//        精确同名时不再另给「新建链接」行;回车原样插 `[[名字]]`。
//   I-21 `:emoji:` 短代码补全:冒号后 ≥2 个 ASCII 字母才弹(`10:30` / `http:` / `key:value` / `std::vector` / `备注:说明` 不弹),
//        回车插 emoji 字符本身(`:sm` 整段换掉);Esc 闩锁;组字中不弹、回车放行给输入法;代码里恒字面。
// 用法:npm run check:wikisuggest(自带起停 vite);或已起 vite 后 HARNESS_URL=… node scripts/wiki-suggest.check.cjs
//       ONLY=L-04 只跑某一节。
const fs = require('fs')
const os = require('os')
const path = require('path')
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

const BASE = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const PM = '.unified-body .ProseMirror'
const LINE_START = process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home'
const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
// ONLY=L-04 只跑一节(逗号分隔多节),负对照时省时间。
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null
const tryTest = async (name, fn) => {
  if (ONLY && !ONLY.includes(name)) return
  try {
    await fn()
  } catch (e) {
    check(`${name}(异常)`, false, String((e && e.message) || e).slice(0, 160))
  }
}

async function open(browser, md, pages, setup) {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 900 } })
  if (setup) await setup(page)
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  await page.goto(`${BASE}?upage&useed=${encodeURIComponent(md)}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForSelector(PM, { timeout: 120000 })
  await page.waitForTimeout(400)
  // 走 harness 挂的 window.__pageStore:`import('/src/…/pageStore.ts')` 在 vite HMR 之后会拿到
  // 不带 `?t=` 的另一份模块实例,候选池静默为空(自己踩过)。
  await page.evaluate((pages) => window.__pageStore.setState({ pages, files: [] }), pages)
  return page
}
/** 真鼠标点到第 n 个顶层段落的行尾(编辑器真持焦)。 */
async function clickEnd(page, sel) {
  const c = await page.evaluate((s) => {
    const el = document.querySelector(s)
    const r = document.createRange()
    r.selectNodeContents(el)
    const b = r.getBoundingClientRect()
    return { x: b.right - 1, y: b.top + b.height / 2 }
  }, sel)
  await page.mouse.click(c.x, c.y)
  await page.waitForTimeout(150)
}
const items = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.wiki-suggest .wiki-item')].map((e) => (e.dataset.active !== undefined ? '*' : '') + e.textContent))
const popupCount = (page) => page.locator('.wiki-suggest').count()
/** 落盘文本(防抖 ~800ms 后)。 */
async function saved(page) {
  await page.waitForTimeout(1300)
  return page.evaluate(() => {
    const w = window.__upage.writes
    return w.length ? w[w.length - 1].text : null
  })
}
const docText = (page) => page.evaluate(() => window.__upage.probe.view().state.doc.textContent)
/** 等 PM 选区追上 DOM 选区:原生 ←→ 移光标后 PM 要等异步 selectionchange 才知道,紧跟着由 PM 键位处理的键
 *  (Backspace 等)会拿旧光标动手。10-02 实测连按 11 次 → 后立刻读,20 次 16 次是旧值,L-02b 因此偶红
 *  (删掉了标题而不是链接里的旧名);等它追上一般只要 ~15ms,比写死延时在高负载下稳。 */
const waitCaret = (page) =>
  page
    .waitForFunction(() => {
      const v = window.__upage.probe.view()
      const s = document.getSelection()
      if (!s || !s.focusNode) return false
      try { return v.posAtDOM(s.focusNode, s.focusOffset) === v.state.selection.head } catch { return false }
    }, null, { timeout: 3000, polling: 'raf' })
    .catch(() => {})

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const PAGES = ['Alpha.md', 'Beta.md', 'Unified.md']

  await tryTest('pinyin', async () => {
    const page = await open(browser, '# 测试\n\n正文\n', ['研究/项目周报.md', '工作/项目周报.md', 'Unified.md'])
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' [[xmzb')
    await page.waitForFunction(() => [...document.querySelectorAll('.wiki-item')].some((el) => el.textContent.includes('项目周报')))
    await page.keyboard.press('Enter')
    const md = await saved(page)
    check('双链首字母补全写入中文原路径和显示名', typeof md === 'string' && md.includes('[[研究/项目周报|项目周报]]') && !md.includes('xmzb'), JSON.stringify(md))
    await page.close()
  })
  await tryTest('pinyin-cold', async () => {
    const page = await open(browser, '# 测试\n\n正文\n', ['hax.md', 'hbxx.md', '项目.md'])
    await page.evaluate(() => {
      window.amadeus.pageAliases = () => new Promise((resolve) => { window.__finishAliases = () => resolve({ '项目.md': ['hx'] }) })
    })
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' [[hx')
    await page.waitForFunction(() => !!window.__finishAliases && [...document.querySelectorAll('.wiki-item')].some((e) => e.textContent.includes('hbxx')))
    await page.keyboard.press('ArrowDown')
    const before = (await items(page)).find((r) => r.startsWith('*'))
    await page.evaluate(() => window.__finishAliases())
    await page.waitForFunction(() => document.querySelector('.wiki-item')?.textContent.includes('别名'))
    const after = (await items(page)).find((r) => r.startsWith('*'))
    await page.keyboard.press('Enter')
    check('双链异步别名重排后，回车仍插主动选中的原笔记', before === '*hbxx' && before === after && (await saved(page))?.includes('[[hbxx]]'), JSON.stringify({ before, after }))
    await page.close()

    let release
    const gate = new Promise((done) => { release = done })
    const p2 = await open(browser, '# 测试\n\n正文\n', ['项目周报.md'], (p) => p.route('**/*pinyinlite*', async (route) => { await gate; await route.continue() }))
    await clickEnd(p2, `${PM} > p`)
    await p2.keyboard.type(' @notamatch')
    await p2.waitForFunction(() => !document.querySelector('.wiki-suggest .wiki-item'))
    await p2.keyboard.press('Enter') // @ 的 allowCreate=false，空面板把 Enter 留给正文。
    await p2.keyboard.type('next')
    release()
    const md = await saved(p2)
    check('拼音表冷加载期间，无候选的 @ 提及仍能正常换行', typeof md === 'string' && md.includes('正文 @notamatch\n\nnext') && !md.includes('[['), JSON.stringify(md))
    await p2.close()
  })
  await tryTest('pinyin-intent', async () => {
    for (const action of ['confirm', 'compose', 'move']) {
      const page = await open(browser, '# 测试\n\nfirst\n\nother [[abc\n', ['XABC.md', '报告.md'])
      await page.evaluate(() => {
        window.amadeus.pageAliases = () => new Promise((done) => { window.__finishAliases = () => done({ '报告.md': ['abc'] }) })
      })
      await clickEnd(page, `${PM} > p`)
      await page.keyboard.type(' [[abc')
      await page.waitForFunction(() => !!window.__finishAliases && document.querySelector('.wiki-item')?.textContent === 'XABC')
      await page.keyboard.press('Enter')
      if (action === 'compose') await page.locator(PM).dispatchEvent('compositionstart')
      if (action === 'move') {
        await page.evaluate(() => {
          const v = window.__upage.probe.view(), st = v.state
          let at
          st.doc.descendants((n, pos) => { if (n.isTextblock && n.textContent.includes('other [[abc')) at = pos + 1 + n.content.size })
          v.dispatch(st.tr.setSelection(st.selection.constructor.create(st.doc, at)))
        })
      }
      await page.evaluate(() => window.__finishAliases())
      if (action === 'confirm') {
        await page.waitForFunction(() => window.__upage.probe.view().state.doc.textContent.includes('[[报告|abc]]'))
        check('双链默认回车等待精确别名再插入', (await docText(page)).includes('first [[报告|abc]]'))
      } else {
        await page.waitForTimeout(150)
        check(`待确认时${action === 'compose' ? '开始组字' : '移到另一处相同查询'}不会改写原文`, (await docText(page)).includes('first [[abc]]other [[abc') && !(await docText(page)).includes('报告'))
      }
      await page.close()
    }
  })
  await tryTest('pinyin-root', async () => {
    const pages = ['研究/项目周报.md', '项目周报.md', '研究/草稿.md']
    const page = await open(browser, '# 初始\n\n正文\n', pages)
    await page.evaluate(() => window.__upage.switchFile('研究/草稿.md', '# 草稿\n\n同名查找\n'))
    await page.waitForFunction(() => window.__upage.probe.view().state.doc.textContent.includes('同名查找'))
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' [[xmzb')
    const rootRow = page.locator('.wiki-item').filter({ hasText: /^项目周报\/$/ })
    await rootRow.click()
    const md = await saved(page)
    check('同目录有同名文档时选库根候选会保存库根路径', md?.includes('[[/项目周报|项目周报]]'), JSON.stringify(md))
    await page.close()
  })

  // ── L-02:已闭合链接里改目标名 → 只替换目标名这一段 ──
  // 光标进链接 = 回到行首再 → 若干格(`see [[` 共 6 格);在里面打字才弹(T38 契约)。
  const editLink = async (md, rightN, act) => {
    const page = await open(browser, md, PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.press(LINE_START)
    for (let i = 0; i < rightN; i++) await page.keyboard.press('ArrowRight')
    await waitCaret(page)
    await act(page)
    await page.keyboard.type('Be', { delay: 30 })
    await page.waitForTimeout(250)
    const shown = await items(page)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
    await page.keyboard.type('Z', { delay: 30 }) // 光标应落在 `]]` 之后
    const out = await saved(page)
    await page.close()
    return { shown, out }
  }
  await tryTest('L-02', async () => {
    let r = await editLink('# T\n\nsee [[Alpha]] end\n', 6, async () => {})
    check('L-02a 旧名前打字弹候选', r.shown[0] === '*Beta', JSON.stringify(r.shown))
    check('L-02a 旧名被整段替换,不留 `Alpha]]` 尾巴', r.out === '# T\n\nsee [[Beta]]Z end\n', JSON.stringify(r.out))
    r = await editLink('# T\n\nsee [[Alpha]] end\n', 11, async (p) => {
      for (let i = 0; i < 5; i++) await p.keyboard.press('Backspace')
    })
    check('L-02b 删光旧名重打 → 不叠第二个 `]]`', r.out === '# T\n\nsee [[Beta]]Z end\n', JSON.stringify(r.out))
    r = await editLink('# T\n\nsee [[Alpha|al]] end\n', 6, async (p) => {
      for (let i = 0; i < 5; i++) await p.keyboard.press('Shift+ArrowRight')
    })
    check('L-02c 带别名:只换目标名,别名保留', r.out === '# T\n\nsee [[Beta|al]]Z end\n', JSON.stringify(r.out))
    r = await editLink('# T\n\nsee [[Alpha#Sec|al]] end\n', 6, async () => {})
    check('L-02d 带锚点+别名:锚点与别名都保留', r.out === '# T\n\nsee [[Beta#Sec|al]]Z end\n', JSON.stringify(r.out))
    // 光标在别名里打字 = 在改别名,不是改目标 → 不给目标候选
    const page = await open(browser, '# T\n\nsee [[Alpha|al]] end\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.press(LINE_START)
    for (let i = 0; i < 14; i++) await page.keyboard.press('ArrowRight') // `see [[Alpha|al` 之后
    await page.keyboard.type('x', { delay: 30 })
    await page.waitForTimeout(250)
    check('L-02e 在 |别名 里打字不弹目标候选', (await popupCount(page)) === 0, JSON.stringify(await items(page)))
    await page.close()
  })

  // ── L-03:代码块 / 行内代码里 [[ 与 @ 恒字面,不弹面板、不劫持 Enter/Tab ──
  await tryTest('L-03', async () => {
    const PAGES3 = ['Alpha.md', 'Beta.md', 'Test plan.md']
    const codeText = (p) => p.evaluate(() => {
      let t = null
      window.__upage.probe.view().state.doc.descendants((n) => { if (n.type.name === 'code_block') t = n.textContent })
      return t
    })
    let page = await open(browser, '# T\n\n```bash\necho hi\n```\n\npara\n', PAGES3)
    const c = await page.evaluate((PM) => {
      const e = document.querySelector(PM + ' pre code') || document.querySelector(PM + ' pre')
      const r = document.createRange()
      r.selectNodeContents(e)
      const rects = r.getClientRects()
      const b = rects[rects.length - 1]
      return { x: b.right - 1, y: b.top + b.height / 2 }
    }, PM)
    // 这一组测「补全不吞代码块里的 `[[` / Enter / Tab」,要把代码块的括号自动配对(R-27,设置 → 笔记,缺省开)关掉:
    // 开着时敲 `[[` 当场补出 `]]`、回车把它推到下一行(与 VS Code 同),L-03c 用「代码里没有 `]]`」判定补全没有把
    // `[[ab` 吞成 `[[…]]`,自动配对补出的 `]]` 会让这条判据失效 —— 两件事互不相干,这里只量补全。
    await page.evaluate(() => localStorage.setItem('amadeus.notes.codeAutoPair', '0'))
    await page.mouse.click(c.x, c.y)
    await page.waitForTimeout(150)
    await page.keyboard.press('Enter')
    await page.keyboard.type('if [[ -f x', { delay: 20 })
    await page.waitForTimeout(200)
    check('L-03a 代码块里 `[[` 不弹面板', (await popupCount(page)) === 0, JSON.stringify(await items(page)))
    await page.keyboard.press('Enter')
    await page.keyboard.type('x=[[ab', { delay: 20 })
    await page.waitForTimeout(150)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.keyboard.type('@Test', { delay: 20 })
    await page.waitForTimeout(200)
    check('L-03b 代码块里 `@Test` 不弹提及面板', (await popupCount(page)) === 0, JSON.stringify(await items(page)))
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
    const code = await codeText(page)
    check('L-03c 代码块里 Enter/Tab 照常落进代码(不被补全吞成 [[…]])',
      typeof code === 'string' && code.startsWith('echo hi\nif [[ -f x\nx=[[ab') && code.includes('@Test\n') && !code.includes(']]'),
      JSON.stringify(code))
    await page.evaluate(() => localStorage.removeItem('amadeus.notes.codeAutoPair'))
    await page.close()

    page = await open(browser, '# T\n\nuse `x` here\n', PAGES3)
    const ic = await page.evaluate((PM) => {
      const e = document.querySelector(PM + ' code')
      const r = document.createRange()
      r.selectNodeContents(e)
      const b = r.getBoundingClientRect()
      return { x: b.right - 1, y: b.top + b.height / 2 }
    }, PM)
    await page.mouse.click(ic.x, ic.y)
    await page.waitForTimeout(100)
    const inCodeMark = await page.evaluate(() => window.__upage.probe.view().state.selection.$head.marks().some((m) => m.type.spec.code))
    await page.keyboard.type('[[al', { delay: 20 })
    await page.waitForTimeout(200)
    check('L-03d 行内代码里 `[[` 不弹面板', inCodeMark && (await popupCount(page)) === 0, `inCode=${inCodeMark} ${JSON.stringify(await items(page))}`)
    await page.keyboard.type(' @Al', { delay: 20 })
    await page.waitForTimeout(200)
    check('L-03e 行内代码里 `@` 不弹提及面板', (await popupCount(page)) === 0, JSON.stringify(await items(page)))
    await page.keyboard.press('Enter')
    const out = await saved(page)
    check('L-03f 行内代码原样落盘(未被改写成双链)', typeof out === 'string' && out.includes('`x[[al @Al`') && !out.includes(']]'), JSON.stringify(out))
    await page.close()

    // slash 同一根因:行内代码里 ` /h` 不弹命令菜单(对照:正文里照弹)
    page = await open(browser, '# T\n\nuse `x` here\n', PAGES3)
    await page.mouse.click(ic.x, ic.y)
    await page.waitForTimeout(100)
    await page.keyboard.type(' /h', { delay: 20 })
    await page.waitForTimeout(200)
    check('L-03g 行内代码里 ` /h` 不弹 slash 菜单', (await page.locator('.slash-menu').count()) === 0)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/h', { delay: 20 })
    await page.waitForTimeout(200)
    check('L-03g 对照:正文行首 `/h` 照弹 slash 菜单', (await page.locator('.slash-menu').count()) === 1)
    await page.close()
  })

  // ── L-04:编辑器失焦即关,按键不再被全局劫持;Esc 闩锁不因失焦而清 ──
  await tryTest('L-04', async () => {
    const bodyText = (p) => p.evaluate(() => window.__upage.probe.view().state.doc.textContent)
    const recordTitleKeys = (p) => p.evaluate(() => {
      window.__titleKeys = []
      document.querySelector('.amx-title-input').addEventListener('keydown', (e) => window.__titleKeys.push(e.key))
    })
    // a:点空白处失焦 → 面板关,Enter 不再往正文插链接
    let page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' [[Al', { delay: 20 })
    await page.waitForTimeout(200)
    const before = await popupCount(page)
    await page.mouse.click(5, 880)
    await page.waitForTimeout(300)
    check('L-04a 点空白失焦 → [[ 面板关', before === 1 && (await popupCount(page)) === 0, `before=${before} after=${await popupCount(page)}`)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    check('L-04a 失焦后 Enter 不再往正文插链接', !(await bodyText(page)).includes('[[Alpha]]'), JSON.stringify(await bodyText(page)))
    // 回到编辑器接着写:面板照常回来(闸只管失焦,不把补全一起废掉)
    // 正文括号成对(bodyAutoPair)之后 `[[Al` 已是 `[[Al]]`:失焦时行尾渲染成链接,点行尾点中的是链接而不是正文。
    // 改点行首的字拿回焦点,再把光标放回 `]]` 之前接着打。
    const c0 = await page.evaluate((s) => {
      const r = document.createRange(); r.selectNodeContents(document.querySelector(s)); const b = r.getBoundingClientRect()
      return { x: b.left + 2, y: b.top + b.height / 2 }
    }, `${PM} > p`)
    await page.mouse.click(c0.x, c0.y)
    await page.waitForTimeout(150)
    await page.evaluate(() => {
      const v = window.__upage.probe.view(), st = v.state
      let at = -1
      st.doc.descendants((n, pos) => { if (at < 0 && n.isTextblock && n.textContent.includes(']]')) at = pos + 1 + n.textContent.lastIndexOf(']]'); return at < 0 })
      v.dispatch(st.tr.setSelection(st.selection.constructor.create(st.doc, at)))
    })
    await page.keyboard.type('p', { delay: 20 })
    await page.waitForTimeout(250)
    check('L-04a 回到编辑器接着打字 → 面板照常回来', (await items(page))[0] === '*Alpha', JSON.stringify(await items(page)))
    await page.close()

    // b:点标题框 → 面板关,Enter 落进标题框(↓ 在标题框里本身会走进正文,单测 Enter;↓ 见 c)
    page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' [[Al', { delay: 20 })
    await page.waitForTimeout(200)
    await page.click('.amx-title-input')
    await page.waitForTimeout(300)
    check('L-04b 点标题框 → [[ 面板关', (await popupCount(page)) === 0)
    await recordTitleKeys(page)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(400)
    const keys = await page.evaluate(() => window.__titleKeys)
    check('L-04b Enter 落进标题框(不被面板吞)', keys.includes('Enter'), JSON.stringify(keys))
    check('L-04b 标题框里的 Enter 不往正文插链接', !(await bodyText(page)).includes('[[Alpha]]'), JSON.stringify(await bodyText(page)))
    await page.close()

    // c:slash 菜单同一根因
    page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' /h', { delay: 20 })
    await page.waitForTimeout(200)
    const sBefore = await page.locator('.slash-menu').count()
    await page.click('.amx-title-input')
    await page.waitForTimeout(300)
    check('L-04c 点标题框 → slash 菜单关', sBefore === 1 && (await page.locator('.slash-menu').count()) === 0, `before=${sBefore}`)
    await recordTitleKeys(page)
    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(150)
    check('L-04c ↓ 落进标题框(不被 slash 菜单吞)', (await page.evaluate(() => window.__titleKeys)).includes('ArrowDown'))
    await page.close()

    // d:@ 面板 Esc 掉 → 失焦 → 点回同一处:被 Esc 的同一个 @ 不重弹(失焦不清闩锁)
    page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' @Al', { delay: 20 })
    await page.waitForTimeout(200)
    const mBefore = await popupCount(page)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
    await page.click('.amx-title-input')
    await page.waitForTimeout(250)
    await clickEnd(page, `${PM} > p`)
    await page.waitForTimeout(250)
    check('L-04d Esc 掉的 @ 面板失焦再回来不重弹', mBefore === 1 && (await popupCount(page)) === 0, `before=${mBefore} after=${await popupCount(page)}`)
    await page.close()
  })

  // ── L-08:输入法组字中 ↓ / Enter 放行给输入法,不被面板抢走 ──
  // 合成键的 isComposing 到不了页面:CDP imeSetComposition 起真组合,再派 keyCode 229 的 ↓ / Enter。
  await tryTest('L-08', async () => {
    const PAGES8 = ['Alpha.md', 'Alpine.md', 'Unified.md']
    const imeRun = async (trigger) => {
      const page = await open(browser, '# T\n\nx\n', PAGES8)
      await clickEnd(page, `${PM} > p`)
      await page.keyboard.type(trigger, { delay: 20 })
      await page.waitForTimeout(250)
      const opened = await popupCount(page)
      const s = await page.context().newCDPSession(page)
      await s.send('Input.imeSetComposition', { text: 'ha', selectionStart: 2, selectionEnd: 2 })
      await page.waitForTimeout(250)
      const k = async (key) => {
        await s.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: 229 })
        await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: 229 })
        await page.waitForTimeout(150)
      }
      const composing = await items(page)
      await k('ArrowDown')
      const afterDown = await items(page)
      await k('Enter')
      await page.waitForTimeout(150)
      const doc = await docText(page)
      await page.close()
      return { opened, composing, afterDown, doc }
    }
    let r = await imeRun(' [[Al')
    check('L-08a [[ 组字中 ↓ 不移动面板高亮', r.opened === 1 && r.afterDown.length > 0 && r.afterDown[0].startsWith('*'), `${JSON.stringify(r.composing)} → ${JSON.stringify(r.afterDown)}`)
    // `]]` 是正文括号成对自动补的(bodyAutoPair),不能再拿「有没有 `]]`」判;判没插进候选名。
    check('L-08a [[ 组字中 Enter 不插入候选', !/\[\[Alp(ha|ine)/.test(r.doc), JSON.stringify(r.doc))
    r = await imeRun(' @Al')
    check('L-08b @ 组字中 Enter 不插入候选', r.opened === 1 && !r.doc.includes('[['), JSON.stringify(r.doc))
  })

  // ── L-13:[[ 空查询最近优先;`名#` 列标题、`名#^` 只列已有块 ID;解析不到 / 带锚点不给「新建」;别名候选 ──
  await tryTest('L-13', async () => {
    const PAGES13 = ['Alpha.md', 'Beta.md', 'Unified.md', 'Zed.md']
    const ALPHA = '---\naliases: [甲方]\n---\n# One\n\npara ^blk1\n\n## Two\n\n```\n# 注释\n```\n'
    const run = async (typed, { recents, enter = false } = {}) => {
      const page = await open(browser, '# Here\n\nx\n', PAGES13)
      await page.evaluate(({ ALPHA, recents }) => {
        window.__upage.vault.set('Alpha.md', ALPHA)
        if (recents) window.__upage.setRecents(recents)
      }, { ALPHA, recents })
      await clickEnd(page, `${PM} > p`)
      await page.keyboard.type(typed, { delay: 30 })
      await page.waitForTimeout(400)
      const shown = await items(page)
      let out = null
      if (enter) {
        await page.keyboard.press('Enter')
        out = await saved(page)
      }
      await page.close()
      return { shown, out }
    }
    let r = await run(' [[', { recents: ['Zed.md', 'Beta.md'] })
    check('L-13a `[[` 空查询最近优先', r.shown[0] === '*Zed' && r.shown[1] === 'Beta', JSON.stringify(r.shown))
    r = await run(' [[Alpha#', { enter: true })
    check('L-13b `[[Alpha#` 列目标笔记的标题(围栏里的 # 不算),默认高亮第一个标题而非「新建」', JSON.stringify(r.shown) === '["*OneH1","TwoH2"]', JSON.stringify(r.shown))
    check('L-13b 回车插入 `[[Alpha#One]]`', typeof r.out === 'string' && r.out.includes('x [[Alpha#One]]'), JSON.stringify(r.out))
    r = await run(' [[Alpha#^')
    check('L-13c `[[Alpha#^` 只列已有块 ID', JSON.stringify(r.shown) === '["*^blk1para"]', JSON.stringify(r.shown))
    r = await run(' [[Nope#', { enter: true })
    check('L-13d 目标解析不到:不弹面板,回车不插 `[[Nope#]]`', r.shown.length === 0 && !String(r.out).includes('[[Nope#]]'), `${JSON.stringify(r.shown)} ${JSON.stringify(r.out)}`)
    r = await run(' [[甲方', { enter: true })
    check('L-13e fm 别名是候选,选中插 `[[Alpha|甲方]]`', r.shown[0] === '*甲方别名 → Alpha' && String(r.out).includes('x [[Alpha|甲方]]'), `${JSON.stringify(r.shown)} ${JSON.stringify(r.out)}`)
    r = await run(' [[#')
    check('L-13f `[[#` 列本篇标题', r.shown[0] === '*HereH1', JSON.stringify(r.shown))
  })

  // ── L-14:正文 #标签 胶囊(非光标行)+ 点击发 open-tag + `#` 补全(打字才弹、Esc 闩锁、代码里不弹) ──
  await tryTest('L-14', async () => {
    const MD = '# T\n\n正文 #项目 与 #work/urgent 在此,#1 不是标签\n\n`#code` 行内\n\nx\n'
    const tagPage = async () => {
      const page = await open(browser, MD, PAGES)
      await page.evaluate(() => {
        window.__upage.vault.set('Other.md', '#work/urgent #项目\n\n#work/urgent')
        window.__tagEvents = []
        window.addEventListener('amadeus:open-tag', (e) => window.__tagEvents.push(e.detail.tag))
      })
      return page
    }
    const pills = (page, nth) => page.evaluate(({ PM, nth }) => [...document.querySelectorAll(`${PM} > p`)][nth].querySelectorAll('.amx-tag-pill').length, { PM, nth })
    let page = await tagPage()
    await clickEnd(page, `${PM} > p:last-child`)
    const tags0 = await page.evaluate((PM) => [...document.querySelectorAll(`${PM} .amx-tag-pill`)].map((e) => e.dataset.tag), PM)
    check('L-14a 非光标行的 #标签 渲染成胶囊(#1 与行内代码里的不算)', JSON.stringify(tags0) === '["项目","work/urgent"]', JSON.stringify(tags0))
    // 点胶囊 → 发 open-tag,不落光标、不改文档
    const box = await page.evaluate((PM) => { const r = document.querySelector(`${PM} .amx-tag-pill`).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }, PM)
    const before = await docText(page)
    await page.mouse.click(box.x, box.y)
    await page.waitForTimeout(200)
    const ev = await page.evaluate(() => window.__tagEvents)
    check('L-14b 点胶囊 → amadeus:open-tag(项目),文档不变', JSON.stringify(ev) === '["项目"]' && (await docText(page)) === before, JSON.stringify(ev))
    // 光标进标签那一行 → 露源码(无胶囊)
    await clickEnd(page, `${PM} > p:nth-of-type(1)`)
    await page.waitForTimeout(150)
    check('L-14c 光标所在行不装饰(字面源码)', (await pills(page, 0)) === 0, String(await pills(page, 0)))
    // 光标挪到已有标签末尾(没打字)不弹
    await page.keyboard.press(LINE_START)
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight') // `正文 #项目` 之后
    await page.waitForTimeout(200)
    check('L-14d 光标路过已有 #标签 不弹补全(不劫持 ↑↓)', (await page.locator('.tag-suggest').count()) === 0)
    // `#` 补全:打字才弹 → 选中补全标签 + 空格,落盘字面 #work/urgent
    await clickEnd(page, `${PM} > p:last-child`)
    await page.keyboard.type(' #wo', { delay: 30 })
    await page.waitForTimeout(300)
    const shown = await page.evaluate(() => [...document.querySelectorAll('.tag-suggest .wiki-item')].map((e) => (e.dataset.active !== undefined ? '*' : '') + e.querySelector('.wiki-item-name').textContent))
    check('L-14e 打 `#wo` 弹已有标签候选', shown[0] === '*#work/urgent', JSON.stringify(shown))
    await page.keyboard.press('Enter')
    await page.keyboard.type('Z', { delay: 30 })
    const out = await saved(page)
    check('L-14e 回车补全成 `#work/urgent ` 落盘', typeof out === 'string' && out.endsWith('x #work/urgent Z\n'), JSON.stringify(out))
    // Esc 闩锁:Esc 后继续打字不再弹
    await page.keyboard.type(' #项', { delay: 30 })
    await page.waitForTimeout(250)
    const opened = await page.locator('.tag-suggest').count()
    await page.keyboard.press('Escape')
    await page.keyboard.type('x', { delay: 30 })
    await page.waitForTimeout(250)
    check('L-14f Esc 关掉后同一个 # 继续打字不再弹', opened === 1 && (await page.locator('.tag-suggest').count()) === 0, `opened=${opened}`)
    await page.close()
    // 行首孤 `#`(标题语法)不弹;代码块里不弹
    page = await tagPage()
    await clickEnd(page, `${PM} > p:last-child`)
    await page.keyboard.press('Enter')
    await page.keyboard.type('#', { delay: 30 })
    await page.waitForTimeout(200)
    check('L-14g 行首孤 # 不弹(标题语法不被劫持)', (await page.locator('.tag-suggest').count()) === 0)
    await page.close()
    page = await open(browser, '# T\n\n```\nx\n```\n', PAGES)
    await page.evaluate(() => window.__upage.vault.set('Other.md', '#work/urgent'))
    const c = await page.evaluate((PM) => { const r = document.createRange(); r.selectNodeContents(document.querySelector(PM + ' pre code') || document.querySelector(PM + ' pre')); const b = r.getBoundingClientRect(); return { x: b.right - 1, y: b.top + b.height / 2 } }, PM)
    await page.mouse.click(c.x, c.y)
    await page.waitForTimeout(150)
    await page.keyboard.type(' #wo', { delay: 30 })
    await page.waitForTimeout(250)
    check('L-14h 代码块里 # 不弹、不装饰', (await page.locator('.tag-suggest').count()) === 0 && (await page.locator(`${PM} .amx-tag-pill`).count()) === 0)
    await page.close()
  })

  // ── L-18(拍板 #18):汉字 / 中文标点紧挨 `@` 照弹提及面板;ASCII 邮箱形态不弹(与 mdMarks 标记解析同一个字符类)──
  await tryTest('L-18', async () => {
    const shownAfter = async (prefix) => {
      const page = await open(browser, '# T\n\nx\n', ['Alpha.md', 'Meeting Notes.md', 'Unified.md'])
      await clickEnd(page, `${PM} > p`)
      await page.keyboard.type(prefix, { delay: 30 })
      await page.keyboard.type('@Me', { delay: 30 })
      await page.waitForTimeout(250)
      const r = await items(page)
      await page.close()
      return r
    }
    const cjk = await shownAfter('请联系')
    check('L-18a `请联系@Me` 弹提及面板', cjk.some((x) => x.includes('Meeting Notes')), JSON.stringify(cjk))
    const punct = await shownAfter('请联系：')
    check('L-18b `请联系：@Me`(中文标点后)弹提及面板', punct.some((x) => x.includes('Meeting Notes')), JSON.stringify(punct))
    const mail = await shownAfter(' mail')
    check('L-18c `mail@Me`(ASCII 邮箱形态)不弹', mail.length === 0, JSON.stringify(mail))
  })

  // ── L-21:`[[` 面板 Esc 闩锁(同 @ / / / #)—— 关掉的同一个 `[[` 继续打字 / 移光标都不重弹,回车不改写正文 ──
  await tryTest('L-21', async () => {
    let page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' [[Al', { delay: 30 })
    await page.waitForTimeout(250)
    const opened = await popupCount(page)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
    await page.keyboard.type('p', { delay: 30 })
    await page.waitForTimeout(250)
    check('L-21a Esc 后接着打字不重弹', opened === 1 && (await popupCount(page)) === 0, `opened=${opened} ${JSON.stringify(await items(page))}`)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
    const out = await saved(page)
    check('L-21a 紧跟的回车不把 `Alp` 改写成 `[[Alpha]]`', typeof out === 'string' && out.includes('x [[Alp\n') && !out.includes('[[Alpha]]'), JSON.stringify(out))
    await page.close()
    page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' [[Alp', { delay: 30 })
    await page.waitForTimeout(250)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
    await page.keyboard.press('ArrowLeft')
    await page.waitForTimeout(250)
    check('L-21b Esc 后只移光标不重弹', (await popupCount(page)) === 0)
    // 触发真的没了(删掉 `[[`)再重打 → 闩锁解除,照常弹
    await page.keyboard.press('End')
    for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace')
    await page.keyboard.type('[[Be', { delay: 30 })
    await page.waitForTimeout(250)
    check('L-21c 删掉 `[[` 重打 → 照常弹', (await items(page))[0] === '*Beta', JSON.stringify(await items(page)))
    await page.close()
  })

  // ── I-21:`:emoji:` 短代码补全(数据 = lib/emoji,与页面图标选择器同一张表)──
  await tryTest('I-21', async () => {
    const emo = (page) => page.evaluate(() => [...document.querySelectorAll('.emoji-suggest .wiki-item')].map((e) => (e.dataset.active !== undefined ? '*' : '') + e.textContent))
    const emoCount = (page) => page.locator('.emoji-suggest').count()
    let page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' :s', { delay: 30 })
    await page.waitForTimeout(200)
    const one = await emoCount(page)
    await page.keyboard.type('mil', { delay: 30 })
    await page.waitForTimeout(250)
    const shown = await emo(page)
    check('I-21a `:s`(1 个字母)不弹,`:smil` 弹 emoji 候选(首项高亮、带命中关键词)', one === 0 && shown.length > 0 && shown[0].startsWith('*') && /smile/.test(shown[0]), JSON.stringify(shown))
    await page.keyboard.press('Enter')
    await page.keyboard.type('Z', { delay: 30 })
    const out = await saved(page)
    const want = shown[0] ? shown[0].slice(1).replace(/smile.*$/, '') : '?'
    check('I-21b 回车 = `:smil` 整段换成 emoji 字符本身,不插换行', typeof out === 'string' && out === `# T\n\nx ${want}Z\n`, JSON.stringify(out))
    // 不该弹的写法:时间、URL、键值、C++ 作用域、半角冒号的中文句、行内代码
    const quiet = {}
    for (const t of [' 10:30', ' http://ex', ' key:value', ' std::vector', ' 备注:说明']) {
      await page.keyboard.type(t, { delay: 20 })
      await page.waitForTimeout(200)
      quiet[t] = await emoCount(page)
      await page.keyboard.press('Escape')
    }
    await page.close()
    // 行内代码里:光标放进 `co|de` 再打 `:smile`
    page = await open(browser, '# T\n\nx `code` y\n', PAGES)
    await page.evaluate(() => {
      const view = window.__upage.probe.view()
      let at = -1
      view.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text === 'code') at = pos + 2; return at < 0 })
      view.focus()
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.near(view.state.doc.resolve(at))))
    })
    await page.waitForTimeout(150)
    await page.keyboard.type(' :smile', { delay: 30 })
    await page.waitForTimeout(200)
    quiet['`co :smile|de`'] = await emoCount(page)
    check('I-21c `10:30` / `http:` / `key:value` / `std::vector` / `备注:说明` / 行内代码里都不弹', Object.values(quiet).every((n) => n === 0), JSON.stringify(quiet))
    await page.close()
    // Esc 闩锁:关掉后接着打字不重弹;紧跟回车 = 换行(不插 emoji)
    page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' :he', { delay: 30 })
    await page.waitForTimeout(200)
    const opened = await emoCount(page)
    await page.keyboard.press('Escape')
    await page.keyboard.type('a', { delay: 30 })
    await page.waitForTimeout(200)
    const reopened = await emoCount(page)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
    const doc = await page.evaluate(() => window.__upage.probe.view().state.doc.childCount)
    check('I-21d Esc 闩锁:关掉后接着打字不重弹,回车照常换行', opened === 1 && reopened === 0 && doc === 3, `opened=${opened} reopened=${reopened} blocks=${doc}`)
    await page.close()
    // 输入法:`:` 之后起真组合(拼音还在候选窗里)不弹;组字中的回车放行给输入法(不插 emoji)
    page = await open(browser, '# T\n\nx\n', PAGES)
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' :', { delay: 30 })
    const s = await page.context().newCDPSession(page)
    await s.send('Input.imeSetComposition', { text: 'smile', selectionStart: 5, selectionEnd: 5 })
    await page.waitForTimeout(250)
    const during = await emoCount(page)
    await s.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 })
    await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 })
    await page.waitForTimeout(150)
    await s.send('Input.insertText', { text: '微笑' })
    await page.waitForTimeout(250)
    const t = await docText(page)
    check('I-21e 组字中不弹,组字回车不插 emoji;上屏汉字后也不弹', during === 0 && (await emoCount(page)) === 0 && t.endsWith('x :微笑'), `during=${during} ${JSON.stringify(t)}`)
    await page.close()
  })

  await tryTest('G-01', async () => {
    const page = await open(browser, '# 测试\n\n正文\n', ['Alpha.md', 'Forsaken.md'])
    await page.evaluate(() => {
      window.__ghostCalls = 0
      window.amadeus.unresolvedLinks = async () => {
        window.__ghostCalls++
        return [
          { name: 'Forsion', count: 3, from: ['a.md', 'b.md', 'c.md'] },
          { name: 'Fors', count: 1, from: ['Unified.md'] }, // 只出现在本篇:正在敲的半截
          { name: 'Forsplan.pdf', count: 1, from: ['a.md'] }, // 文件类名字:不当笔记候选
          { name: 'alpha', count: 1, from: ['a.md'] }, // 索引晚一拍:现在已经解析得到
          { name: '资料/Forslog', count: 1, from: ['b.md'] },
        ]
      }
    })
    await clickEnd(page, `${PM} > p`)
    await page.keyboard.type(' [[')
    await page.waitForSelector('.wiki-suggest .wiki-item')
    await page.waitForFunction(() => window.__ghostCalls > 0)
    await page.waitForTimeout(200)
    const empty = await items(page)
    check('G-01a 空查询不列还没建的笔记', !empty.some((r) => r.includes('未创建')), JSON.stringify(empty))
    await page.keyboard.type('fors')
    await page.waitForTimeout(300)
    const rows = await items(page)
    const ghostRows = rows.filter((r) => r.includes('未创建'))
    const iForsaken = rows.findIndex((r) => r.includes('Forsaken')), iForsion = rows.findIndex((r) => r.includes('Forsion'))
    check('G-01b 别处写过的未建名字是候选(灰字「未创建」),排在真笔记后', iForsion > iForsaken && iForsaken >= 0 && ghostRows.some((r) => r.startsWith('Forsion') || r.startsWith('*Forsion')) && ghostRows.some((r) => r.includes('资料/Forslog')), JSON.stringify(rows))
    check('G-01c 只在本篇出现的半截名、文件类名字、已解析的不列', !rows.some((r) => /^\*?Fors未创建/.test(r)) && !rows.some((r) => r.includes('Forsplan.pdf')) && !rows.some((r) => /^\*?alpha/.test(r)), JSON.stringify(rows))
    check('G-01d 还没建的那行字是灰的', await page.evaluate(() => {
      const row = [...document.querySelectorAll('.wiki-suggest .wiki-item')].find((e) => e.textContent.startsWith('Forsion'))
      return !!row && row.classList.contains('wiki-ghost')
    }))
    await page.keyboard.type('ion')
    await page.waitForTimeout(250)
    const exact = await items(page)
    check('G-01e 精确同名:只有「未创建」那一行,不再另给「新建链接」', exact.some((r) => r.includes('Forsion') && r.includes('未创建')) && !exact.some((r) => r.includes('新建链接')), JSON.stringify(exact))
    await page.keyboard.press('Enter')
    const md = await saved(page)
    check('G-01f 回车原样插 [[Forsion]]', typeof md === 'string' && md.includes('[[Forsion]]') && !md.includes('[[Forsion]]]]'), JSON.stringify(md))
    await page.close()
  })

  const fails = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - fails}/${results.length} passed, ${fails} failed`)
  await browser.close()
  process.exit(fails ? 1 : 0)
}

main().catch((e) => {
  console.error('SCRIPT ERROR:', e)
  process.exit(1)
})
