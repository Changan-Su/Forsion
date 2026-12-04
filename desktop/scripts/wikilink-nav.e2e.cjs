/**
 * 双链跳转之后的那一圈(真 Electron × 真渲染层 × 真主进程 × 临时库;2026-12-04 用户报的几件):
 *
 *   A 文件里点双链跳到另一篇:左栏工作区列表的高亮跟过去,原来那一行不再亮
 *   B 打开一篇已经开着的笔记(自动跳到那个标签):标签栏把那个标签滚进看得见的地方
 *   C 光标点在「带双链的那一行」行尾后面的空白里 / 方向键走进只有一条双链的那一行:落在行尾,不是行首
 *   D 双链右键「重命名…」:文件改了名、这条链接(所在笔记正开着)跟着变;再在这篇里打字落盘,盘上仍是新名
 *   M Mini Panel(笔记 Space)里点双链跳转进历史:顶上露前进后退,点它 / 快捷键回得去,且一直是 Mini 那一格
 *
 * ⚠️ 量的是 out/ 里的产物,源码改了没 `npm run build` 就是白测。库是临时夹具,不碰本机真实库。
 * 跑:npm run e2e:wikinav(界面缩放用 UI_ZOOM=1.1 指定,用户的 dev 是 110%);ONLY=A,C 只跑某几节。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')

const ROOT = path.join(__dirname, '..')
const ZOOM = Number(process.env.UI_ZOOM || 1)
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null
const want = (k) => !ONLY || ONLY.includes(k)
const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

const MANY = Array.from({ length: 14 }, (_, i) => `长名字的笔记第${String(i + 1).padStart(2, '0')}篇`)

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) {
    console.error('缺 out/main/main.js —— 先跑 npm run build')
    process.exit(1)
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-wikinav-'))
  const vault = path.join(home, 'vault')
  const userData = path.join(home, 'userdata')
  fs.mkdirSync(vault, { recursive: true })
  fs.mkdirSync(`${userData}-dev`, { recursive: true })
  fs.writeFileSync(path.join(vault, '甲笔记.md'), [
    '# 甲', '',
    '参见 [[乙笔记]] 的说明。', '',
    '另见 [[乙笔记]]', '',
    '[[乙笔记]]', '',
    '普通的一行文字', '',
    '链到还没建的 [[Forsion]] 页。', '',
    '收在文件夹里的 [[丙笔记]]。', '',
    '数据在 [[预算.db]]', '',
    '草图在 [[白板.excalidraw.md]]', '',
  ].join('\n'))
  fs.writeFileSync(path.join(vault, '预算.db'), JSON.stringify({ version: 1, name: '预算', columns: [{ id: 'name', name: '名称', type: 'text' }], rows: [{ id: 'r1', cells: { name: '咖啡' } }] }))
  fs.writeFileSync(path.join(vault, '白板.excalidraw.md'), ['---', '', 'excalidraw-plugin: parsed', 'tags: [excalidraw]', '', '---', '', '', '## Drawing', '```json',
    JSON.stringify({ type: 'excalidraw', version: 2, source: 'Forsion Amadeus', elements: [], appState: { viewBackgroundColor: '#ffffff' }, files: {} }), '```', '%%'].join('\n'))
  fs.mkdirSync(path.join(vault, '资料'), { recursive: true })
  fs.writeFileSync(path.join(vault, '资料', '丙笔记.md'), '# 丙\n\n收在「资料」文件夹里。\n')
  fs.writeFileSync(path.join(vault, '乙笔记.md'), '# 乙\n\n乙的正文,回到 [[甲笔记]]。\n')
  for (const n of MANY) fs.writeFileSync(path.join(vault, `${n}.md`), `# ${n}\n\n正文。\n`)
  fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  const shot = (tag) => path.join(os.tmpdir(), `forsion-wikinav-${tag}-z${ZOOM}.png`)

  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: 'http://127.0.0.1:1' },
  })
  try {
    const win = await app.firstWindow()
    await win.setViewportSize({ width: 1280, height: 860 })
    await win.waitForSelector('#root', { timeout: 40_000 })
    await win.waitForTimeout(2500)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
    await win.evaluate(`localStorage.setItem('forsion_default_space', 'amadeus'); ${ZOOM === 1 ? `localStorage.removeItem('forsion_ui_zoom')` : `localStorage.setItem('forsion_ui_zoom', '${ZOOM}')`}`)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('#root', { timeout: 40_000 })
    await win.waitForSelector('.am-app', { timeout: 40_000 })
    await win.waitForTimeout(2500)
    if (!(await win.locator('.t2s-srow', { hasText: '甲笔记' }).first().count().catch(() => 0))) {
      await win.click('.dv-edge-left').catch(() => {})
      await win.waitForTimeout(800)
    }
    const treeRow = (name) => win.locator('.t2s-srow', { hasText: name }).first()
    const openFromTree = async (name, opts) => {
      await treeRow(name).click(opts)
      await win.waitForTimeout(1500)
    }
    const link = (text) => win.locator('.amx-pane .wikilink[data-wiki]', { hasText: text }).first()
    /** 左栏树上亮着的行:active = 当前笔记,sel = 选中态;bg = 行的计算背景(看用户眼里「亮」的到底是哪个)。 */
    const TREE = `(() => [...document.querySelectorAll('.t2s-srow')].filter((r) => r.classList.contains('active') || r.classList.contains('sel'))
      .map((r) => ({ name: (r.querySelector('.t2s-srow-title')?.textContent || '').trim(), cls: [...r.classList].filter((c) => c === 'active' || c === 'sel').join(' '), bg: getComputedStyle(r).backgroundColor })))()`
    const tree = () => win.evaluate(TREE)

    await openFromTree('甲笔记')
    await win.waitForSelector('.amx-pane .wikilink[data-wiki]', { timeout: 20_000 })
    await win.waitForTimeout(800)

    // ── A 点双链跳转:树高亮跟过去 ─────────────────────────────────────────────
    if (want('A')) {
      const before = await tree()
      await link('乙笔记').click()
      await win.waitForTimeout(1800)
      const tab = await win.evaluate(`document.querySelector('.dv-groupview .dv-active-tab .wb-tab-name')?.textContent || ''`)
      const after = await tree()
      const lit = after.map((r) => r.name)
      check('A 点双链跳到乙:树上亮的只剩乙,甲不再亮', tab.includes('乙笔记') && lit.includes('乙笔记') && !lit.includes('甲笔记'),
        JSON.stringify({ 活动标签: tab, 之前: before, 之后: after }))
      await win.screenshot({ path: shot('tree') })
      await openFromTree('甲笔记')
      // 目标收在折叠着的文件夹里:跳过去之后树上得看得见它亮着(展开那个文件夹),甲也不再亮
      const folded = await win.locator('.t2s-srow', { hasText: '丙笔记' }).count()
      await link('丙笔记').click()
      await win.waitForTimeout(1800)
      const after2 = await tree()
      const row = await win.evaluate(`(() => { const r = [...document.querySelectorAll('.t2s-srow')].find((x) => (x.querySelector('.t2s-srow-title')?.textContent || '').trim() === '丙笔记'); if (!r) return null
        const b = r.getBoundingClientRect(), sc = r.closest('.t2s-scroll, [class*="scroll"]')?.getBoundingClientRect() || { top: 0, bottom: innerHeight }
        return { active: r.classList.contains('active'), inView: b.top >= sc.top - 1 && b.bottom <= sc.bottom + 1 } })()`)
      check('A2 跳到折叠文件夹里的丙:文件夹展开、丙亮着且在可见区,甲不再亮', folded === 0 && !!row && row.active && row.inView && !after2.some((r) => r.name === '甲笔记'),
        JSON.stringify({ 跳之前树上有没有丙: folded, 丙: row, 亮的: after2 }))
      await openFromTree('甲笔记')
    }

    // ── C 行尾后的空白:点进去 / 方向键走进去,光标都落在行尾 ────────────────────────
    if (want('C')) {
      const CARET = `(() => {
        const s = getSelection(); if (!s || !s.rangeCount) return null
        const p = s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement).closest('p, li, h1, h2')
        if (!p) return { inP: false }
        const before = document.createRange(); before.setStart(p, 0); before.setEnd(s.anchorNode, s.anchorOffset)
        const after = document.createRange(); after.setStart(s.anchorNode, s.anchorOffset); after.setEnd(p, p.childNodes.length)
        return { inP: true, text: p.textContent, before: before.toString(), after: after.toString() }
      })()`
      const atEnd = (at, key) => !!at && at.inP && at.text.startsWith(key) && at.after.replace(/\[\[[^\]]*\]\]/g, '').trim() === '' && at.before.trim().length > 0
      const lineGeom = (key) => win.evaluate(`(() => {
        const pm = document.querySelector('.amx-pane .ProseMirror')
        const ps = [...pm.querySelectorAll('p')]
        const p = ps.find((x) => x.textContent.startsWith(${JSON.stringify(key)}))
        if (!p) return null
        const r = p.getBoundingClientRect(), pr = pm.getBoundingClientRect(), pane = pm.closest('.amx-pane').getBoundingClientRect()
        const range = document.createRange(); range.selectNodeContents(p)
        const rects = [...range.getClientRects()].filter((x) => x.width > 0)
        const textRight = rects.length ? Math.max(...rects.map((x) => x.right)) : r.left
        return { y: r.top + r.height / 2, textRight, pmRight: pr.right, paneRight: pane.right }
      })()`)
      const lines = ['参见', '另见', '乙笔记', '普通的一行文字']
      const home = async () => { await win.locator('.amx-pane .ProseMirror h1').first().click(); await win.waitForTimeout(250) }
      for (const key of lines) {
        const g = await lineGeom(key)
        if (!g) { check(`C 「${key}」那一行没找到`, false); continue }
        const xs = { 紧贴行尾: g.textRight + 10, 行尾右边: Math.min(g.pmRight - 6, g.textRight + 160), 正文右缘: g.pmRight - 2, 正文外的页边: Math.min(g.paneRight - 8, g.pmRight + 24) }
        for (const [label, x] of Object.entries(xs)) {
          await home()
          await win.mouse.click(x, g.y)
          await win.waitForTimeout(400)
          const at = await win.evaluate(CARET)
          check(`C 点「${key}…」那一行${label}的空白:光标在行尾`, atEnd(at, key), JSON.stringify({ x: Math.round(x), ...at }))
        }
      }
      // 方向键:从上一行(更长)的行尾往下走进只有双链的那一行 / 从下面往上走进它
      for (const [from, dir, key] of [['另见', 'ArrowDown', '乙笔记'], ['普通的一行文字', 'ArrowUp', '乙笔记'], ['参见', 'ArrowDown', '另见']]) {
        const g = await lineGeom(from)
        await home()
        await win.mouse.click(g.textRight + 10, g.y)
        await win.keyboard.press('End')
        await win.waitForTimeout(200)
        await win.keyboard.press(dir)
        await win.waitForTimeout(400)
        const at = await win.evaluate(CARET)
        check(`C 从「${from}」行尾按 ${dir} 走进「${key}」那一行:光标在行尾`, atEnd(at, key), JSON.stringify(at))
      }
      await win.screenshot({ path: shot('caret') })
    }

    // ── B 打开已开着的笔记 → 标签栏滚到那个标签 ───────────────────────────────
    if (want('B')) {
      const STRIP = `(() => {
        const g = [...document.querySelectorAll('.dv-groupview')].sort((a, b) => b.querySelectorAll('.dv-tab').length - a.querySelectorAll('.dv-tab').length)[0]
        const list = g?.querySelector('.dv-tabs-container')
        const act = g?.querySelector('.dv-tab.dv-active-tab')
        if (!g || !list || !act) return null
        const lr = list.getBoundingClientRect(), ar = act.getBoundingClientRect()
        return { name: act.textContent.trim(), tabs: g.querySelectorAll('.dv-tab').length, overflow: list.scrollWidth > list.clientWidth + 2,
          scrollLeft: Math.round(list.scrollLeft), visible: ar.left >= lr.left - 1 && ar.right <= lr.right + 1, act: [Math.round(ar.left), Math.round(ar.right)], list: [Math.round(lr.left), Math.round(lr.right)] }
      })()`
      // 一篇篇 ⌘ 点开新标签:每开一个,刚开的那枚都得整枚看得见(这是「打开后标签栏跟过去」的主症状:新标签落在溢出区外)
      const hidden = []
      let s0 = null
      for (const n of MANY) {
        await openFromTree(n, { modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
        s0 = await win.evaluate(STRIP)
        if (s0 && s0.overflow && !(s0.visible && s0.name.includes(n.slice(-4)))) hidden.push({ n, ...s0 })
      }
      check('B0 一篇篇开新标签(已溢出):刚开的那枚每次都整枚看得见', !!s0 && s0.overflow && s0.tabs >= 10 && hidden.length === 0, JSON.stringify({ 末次: s0, 没露全的: hidden.slice(0, 3), 共: hidden.length }))
      await win.screenshot({ path: shot('tabs-opened') })
      // 从树上点最早那篇(甲笔记已开着 → 自动跳到它的标签)
      await openFromTree('甲笔记')
      const s1 = await win.evaluate(STRIP)
      check('B1 树上点开着的甲笔记:跳到它的标签,标签栏滚到看得见它', !!s1 && s1.name.includes('甲笔记') && s1.visible, JSON.stringify(s1))
      // 再点最后一篇:同理滚回去
      await openFromTree(MANY[MANY.length - 1])
      const s2 = await win.evaluate(STRIP)
      check('B2 再点最后开的那篇:标签栏滚回去看得见它', !!s2 && s2.name.includes(MANY[MANY.length - 1].slice(-4)) && s2.visible, JSON.stringify(s2))
      // 中间一篇
      await openFromTree(MANY[4])
      const s3 = await win.evaluate(STRIP)
      check('B3 点中间那篇:看得见', !!s3 && s3.visible, JSON.stringify(s3))
      await win.screenshot({ path: shot('tabs') })
    }
    // ── M Mini Panel 里的前进后退(笔记 Space 的 Mini 那一格:点双链 / 下拉换笔记都进历史,胶囊与快捷键可回)──
    if (want('M')) {
      const miniWin = () => app.windows().find((w) => !w.isClosed() && w.url().includes('window=mini'))
      await win.evaluate(() => window.tangu.openMini({ spaceId: 'amadeus', params: { notePath: '甲笔记.md' } }))
      let mini
      for (let i = 0; i < 200 && !mini; i++) { mini = miniWin(); if (!mini) await win.waitForTimeout(50) }
      if (!mini) throw new Error('Mini 窗没开出来')
      await mini.waitForSelector('.wikilink[data-wiki]', { timeout: 30_000 })
      await mini.waitForTimeout(800)
      const M_STATE = `(() => {
        const b = document.querySelector('.mini-card-chat-navigation [data-press="back"]')
        const f = document.querySelector('.mini-card-chat-navigation [data-press="forward"]')
        const pm = document.querySelector('.mini-panel-view .ProseMirror')
        const view = document.querySelector('.mini-panel-view')
        const shell = document.querySelector('.mini-card-shell')
        const cap = document.querySelector('.mini-card-chat-navigation')
        const first = pm?.firstElementChild
        return { view: view?.getAttribute('data-view') || '', text: pm?.textContent || '', nav: !!b, back: !!b && !b.disabled, fwd: !!f && !f.disabled,
          // 胶囊不压正文:胶囊底边 ≤ 正文第一块的顶边
          overlap: cap && first ? Math.round(cap.getBoundingClientRect().bottom - first.getBoundingClientRect().top) : null,
          shell: !!shell }
      })()`
      const mstate = () => mini.evaluate(M_STATE)
      const isJia = (st) => st.text.includes('参见'), isYi = (st) => st.text.includes('乙的正文'), isBing = (st) => st.text.includes('收在「资料」')
      const until = async (pred) => { let st; for (let i = 0; i < 60; i++) { st = await mstate(); if (pred(st)) return st; await mini.waitForTimeout(100) } return st }
      const m0 = await mstate()
      check('M0 Mini 开在甲上:还没有历史,不露前进后退', m0.view === 'mini-amadeus' && isJia(m0) && !m0.nav, JSON.stringify({ ...m0, text: m0.text.slice(0, 30) }))
      await mini.locator('.wikilink[data-wiki]', { hasText: '乙笔记' }).first().click()
      const m1 = await until((st) => isYi(st) && st.nav)
      check('M1 Mini 里点双链跳到乙:还在 Mini 那一格里(不换成主区编辑器),顶上露出前进后退、后退可点、胶囊不压正文',
        m1.view === 'mini-amadeus' && isYi(m1) && m1.nav && m1.back && !m1.fwd && (m1.overlap ?? 1) <= 0, JSON.stringify({ ...m1, text: m1.text.slice(0, 30) }))
      await mini.screenshot({ path: shot('mini-nav') })
      await mini.click('.mini-card-chat-navigation [data-press="back"]')
      const m2 = await until((st) => isJia(st))
      check('M2 点后退:回到甲,仍是 Mini 那一格,前进可点', m2.view === 'mini-amadeus' && isJia(m2) && m2.fwd, JSON.stringify({ ...m2, text: m2.text.slice(0, 30) }))
      await mini.click('.mini-card-chat-navigation [data-press="forward"]')
      const m3 = await until((st) => isYi(st))
      check('M3 点前进:又到乙', m3.view === 'mini-amadeus' && isYi(m3), JSON.stringify({ ...m3, text: m3.text.slice(0, 30) }))
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
      await mini.locator('.mini-panel-view').first().click({ position: { x: 4, y: 4 } }).catch(() => {})
      await mini.keyboard.press(`${mod}+Alt+ArrowLeft`)
      const m4 = await until((st) => isJia(st))
      await mini.keyboard.press(`${mod}+Shift+BracketRight`)
      const m5 = await until((st) => isYi(st))
      check('M4 快捷键:⌘⌥← 后退到甲、⌘⇧] 前进到乙(与主窗同一组)', isJia(m4) && isYi(m5) && m5.view === 'mini-amadeus',
        JSON.stringify({ m4: m4.text.slice(0, 20), m5: m5.text.slice(0, 20) }))
      // 在乙里点双链去丙,再一路退两步回到甲(历史是一条链,不是只记一步)
      await mini.locator('.wikilink[data-wiki]', { hasText: '甲笔记' }).first().click()
      await until((st) => isJia(st))
      await mini.locator('.wikilink[data-wiki]', { hasText: '丙笔记' }).first().click()
      const m6 = await until((st) => isBing(st))
      await mini.click('.mini-card-chat-navigation [data-press="back"]')
      const m7 = await until((st) => isJia(st))
      await mini.click('.mini-card-chat-navigation [data-press="back"]')
      const m8 = await until((st) => isYi(st))
      check('M5 甲 → 乙 → 甲 → 丙 再连退两步:丙 → 甲 → 乙', isBing(m6) && isJia(m7) && isYi(m8) && m8.view === 'mini-amadeus',
        JSON.stringify({ m6: m6.text.slice(0, 20), m7: m7.text.slice(0, 20), m8: m8.text.slice(0, 20) }))
      await mini.getByRole('button', { name: '关闭 Mini Panel', exact: true }).click().catch(() => {})
      for (let i = 0; i < 100 && miniWin(); i++) await win.waitForTimeout(50)
    }
    // ── D 双链右键「重命名…」──────────────────────────────────────────────
    if (want('D')) {
      await openFromTree('甲笔记')
      await win.waitForSelector('.amx-pane .wikilink[data-wiki]', { timeout: 20_000 })
      await link('乙笔记').click({ button: 'right' })
      await win.waitForSelector('.amx-link-menu [data-act="rename"]', { timeout: 5000 })
      const items = await win.evaluate(`[...document.querySelectorAll('.amx-link-menu button')].map((b) => b.dataset.act)`)
      await win.click('.amx-link-menu [data-act="rename"]')
      await win.waitForSelector('.dialog .dialog-input', { timeout: 5000 })
      const initial = await win.inputValue('.dialog .dialog-input')
      await win.fill('.dialog .dialog-input', '乙改了名')
      await win.press('.dialog .dialog-input', 'Enter')
      await win.waitForTimeout(2500)
      const disk = () => ({ old: fs.existsSync(path.join(vault, '乙笔记.md')), now: fs.existsSync(path.join(vault, '乙改了名.md')), jia: fs.readFileSync(path.join(vault, '甲笔记.md'), 'utf8') })
      const d1 = disk()
      const shown = await win.evaluate(`[...document.querySelectorAll('.amx-pane .wikilink[data-wiki]')].map((e) => e.textContent.trim())`)
      check('D1 双链右键有「重命名…」,初始是现名;改名后文件换了名、甲里的链接(盘上和编辑器里)都是新名',
        items.includes('rename') && initial === '乙笔记' && !d1.old && d1.now && d1.jia.includes('[[乙改了名]]') && !d1.jia.includes('[[乙笔记]]') && shown.includes('乙改了名') && !shown.includes('乙笔记'),
        JSON.stringify({ 菜单: items, 初始: initial, 盘: { ...d1, jia: d1.jia.slice(0, 120) }, 编辑器里的链接: shown }))
      // 再在甲里打字:开着的编辑器不能拿改名前的正文把旧链接写回去
      await win.locator('.amx-pane .ProseMirror p', { hasText: '普通的一行文字' }).first().click()
      await win.keyboard.press('End')
      await win.keyboard.type('加一句')
      await win.waitForTimeout(2500)
      const d2 = disk()
      check('D2 改名后在甲里打字落盘:盘上仍是 [[乙改了名]],旧名没被写回、也没有复活的乙笔记.md',
        d2.jia.includes('加一句') && d2.jia.includes('[[乙改了名]]') && !d2.jia.includes('[[乙笔记]]') && !d2.old, JSON.stringify({ ...d2, jia: d2.jia }))
      // 附件(没有改名流程)不给这一项:未建的 [[Forsion]] 也不给
      await link('Forsion').click({ button: 'right' })
      await win.waitForTimeout(400)
      const ghostItems = await win.evaluate(`[...document.querySelectorAll('.amx-link-menu button')].map((b) => b.dataset.act)`)
      await win.keyboard.press('Escape')
      check('D3 未建的链接右键:没有「重命名」(只有创建 / 编辑)', !ghostItems.includes('rename'), JSON.stringify(ghostItems))
      // 白板(插件复合后缀):主进程页表里没有它,改名不重写指向它的链接 → 双链菜单不给「重命名」(从这里改,这条链接当场断)
      await link('白板').click({ button: 'right' })
      await win.waitForTimeout(400)
      const boardItems = await win.evaluate(`[...document.querySelectorAll('.amx-link-menu button')].map((b) => b.dataset.act)`)
      await win.keyboard.press('Escape')
      check('D4 白板链接右键:是解析到的文件(有「在文件管理器中显示」),但没有「重命名」', boardItems.includes('reveal') && !boardItems.includes('rename'), JSON.stringify(boardItems))
      // 多维表 .db:走 renameDb,文件、内部 name、指向它的链接一起改
      await link('预算').click({ button: 'right' })
      await win.waitForSelector('.amx-link-menu [data-act="rename"]', { timeout: 5000 })
      await win.click('.amx-link-menu [data-act="rename"]')
      await win.waitForSelector('.dialog .dialog-input', { timeout: 5000 })
      const dbInitial = await win.inputValue('.dialog .dialog-input')
      await win.fill('.dialog .dialog-input', '预算改名')
      await win.press('.dialog .dialog-input', 'Enter')
      await win.waitForTimeout(2500)
      const jia5 = fs.readFileSync(path.join(vault, '甲笔记.md'), 'utf8')
      const db5 = { old: fs.existsSync(path.join(vault, '预算.db')), now: fs.existsSync(path.join(vault, '预算改名.db')) }
      const dbShown = await win.evaluate(`[...document.querySelectorAll('.amx-pane .wikilink[data-wiki]')].map((e) => e.textContent.trim()).filter((t) => t.includes('预算'))`)
      check('D5 .db 链接右键改名:初始是「预算」,文件换了名,甲里的链接(盘上和编辑器里)跟着变',
        dbInitial === '预算' && !db5.old && db5.now && jia5.includes('[[预算改名.db]]') && !jia5.includes('[[预算.db]]') && dbShown.some((t) => t.includes('预算改名')),
        JSON.stringify({ 初始: dbInitial, 盘: db5, 链接: jia5.split('\n').filter((l) => l.includes('预算')), 编辑器里的链接: dbShown }))
      await win.screenshot({ path: shot('rename') })
    }
    console.log(`\n截图:${shot('tree')} / ${shot('caret')} / ${shot('tabs')}`)
  } finally {
    await app.close().catch(() => {})
  }
  const ok = results.filter((r) => r.ok).length
  console.log(`\n${ok}/${results.length} 通过`)
  process.exit(ok === results.length ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
