// 块转页面 × 真 Electron(真主进程 / 真 IPC / 真磁盘 / 真回收站 / 真反链索引)。web 台架 check:turnpage 管行为矩阵,
// 这里只走一遍 harness 打桩的那半:.fd 里新建子页面、父页落盘成 [[页名]]、别处 [[父页#标题]] 改指子页面、
// ⌘Z 子页面进回收站 + 链接改回、⌘⇧Z 建回来、⌘⇧U 回父页、左栏「新建子笔记」父页末尾加一行(开着 / 没开)、
// 真菜单(顶上有「问 Tangu」)里搜索格的位置。先 npm run build。
// 用法:node .claude/hooks/devlock.cjs run --vehicle=e2e --what=… -- node scripts/turnpage.electron.cjs
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.join(ROOT, 'out/turnpage-electron')
const PM = '.unified-body .ProseMirror'

const results = []
const check = (name, ok, info) => {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info === undefined ? '' : `  | ${typeof info === 'string' ? info : JSON.stringify(info)}`}`)
}
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms
  for (;;) {
    let v
    try { v = await fn() } catch { v = false }
    if (v) return v
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 150))
  }
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) throw new Error('先跑 npm run build')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'turnpage-electron-'))
  const vault = path.join(home, 'Vault'), userdata = path.join(home, 'userdata')
  fs.mkdirSync(vault); fs.mkdirSync(SHOTS, { recursive: true })
  const weekly = path.join(vault, 'Weekly.md'), other = path.join(vault, 'Other.md')
  const child = path.join(vault, 'Weekly.fd', 'Research.md')
  fs.writeFileSync(weekly, '# Weekly\n\nIntro line.\n\n## Research\n\nResearch body.\n\n## Plan\n\nPlan body.\n')
  fs.writeFileSync(other, 'See [[Weekly#Research]] and [[Weekly#Plan]].\n')
  fs.writeFileSync(path.join(vault, 'Links.md'), 'Index\n\n[[Weekly]]\n\n[[Atlas]]\n\n[[Release v2.10.x]]\n\n[[List.txt]]\n\n[[Missing]]\n')
  fs.writeFileSync(path.join(vault, 'Atlas.md'), '---\nicon: 🌍\n---\nMap\n')
  fs.writeFileSync(path.join(vault, 'Release v2.10.x.md'), 'Release notes\n')
  fs.writeFileSync(path.join(vault, 'List.txt'), 'List\n')
  const read = (f) => { try { return fs.readFileSync(f, 'utf8') } catch { return null } }
  const stub = await startStubEngine({ sessions: [], messages: [], agents: [], engines: [] })
  for (const dir of [userdata, `${userdata}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
    for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(dir, f), JSON.stringify({ lastVault: vault, localVault: vault }))
  }
  let app, p
  try {
    app = await electron.launch({ args: [`--user-data-dir=${userdata}`, '--lang=zh-CN', ROOT], cwd: ROOT,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    p = await app.firstWindow()
    p.on('pageerror', (e) => console.log('PAGEERROR', e.message))
    // 写盘冲突 / 让位之类的告警跟着打出来
    p.on('console', (m) => { if (/CAS|冲突|conflict|让位/i.test(m.text())) console.log(`CONSOLE[${m.type()}]`, m.text().slice(0, 300)) })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 900))
    check('跳过引导', await skipOnboarding(p))
    await p.locator('.rb-space[aria-label="笔记"], .rb-space[aria-label="Notes"]').first().click()
    const row = (name) => p.locator('.t2s-srow').filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) }).first()
    await row('Weekly').click()
    await p.waitForSelector(`${PM} h2`, { timeout: 15000 })
    await p.waitForTimeout(800)

    // ① 转一节:光标进「Research」标题,⌘⌥9
    await p.locator(`${PM} h2`, { hasText: 'Research' }).click()
    await p.keyboard.press('Meta+Alt+Digit9')
    check('子页面落在 Weekly.fd/Research.md,正文带过去', await until(() => (read(child) ?? '').includes('Research body.')), read(child))
    check('父页落盘:原处只剩 [[Research]]', await until(() => { const s = read(weekly) ?? ''; return s.includes('[[Research]]') && !s.includes('Research body.') }), read(weekly))
    check('别处 [[Weekly#Research]] 改成 [[Research]],[[Weekly#Plan]] 不动', await until(() => read(other) === 'See [[Research]] and [[Weekly#Plan]].\n'), read(other))
    check('原处画成页面行', await until(() => p.locator(`${PM} p.amx-pagerow`).count().then((n) => n === 1)))
    check('提示带「打开」', await until(() => p.locator('text=已转成页面').first().isVisible()))
    await p.waitForTimeout(400)
    await p.screenshot({ path: path.join(SHOTS, 'converted.png') })

    // ② 真块菜单(顶上有「问 Tangu」)的搜索格:键盘打开 → 焦点在格里
    await p.locator(`${PM} p`, { hasText: 'Plan body.' }).click()
    await p.keyboard.press('Meta+Alt+Slash')
    const menuOk = await until(() => p.evaluate(() => {
      const inp = document.querySelector('.unified-block-menu .ubm-search input')
      return !!inp && document.activeElement === inp
    }), 3000)
    check('真菜单:⌘⌥/ 打开后焦点在搜索格', menuOk)
    await p.waitForTimeout(250)
    await p.screenshot({ path: path.join(SHOTS, 'menu-real.png') })
    await p.keyboard.type('页面')
    await p.waitForTimeout(250)
    await p.screenshot({ path: path.join(SHOTS, 'menu-real-search.png') })
    await p.keyboard.press('Escape'); await p.keyboard.press('Escape')
    await p.waitForTimeout(200)

    // ③ ⌘Z:块与链接回来,子页面进回收站
    await p.locator(`${PM} p`, { hasText: 'Plan body.' }).click()
    await p.keyboard.press('Meta+z')
    check('⌘Z:父页落盘回到原文', await until(() => (read(weekly) ?? '').includes('Research body.') && !(read(weekly) ?? '').includes('[[Research]]'), 10000), read(weekly))
    check('⌘Z:别处链接改回 [[Weekly#Research]]', await until(() => read(other) === 'See [[Weekly#Research]] and [[Weekly#Plan]].\n'), read(other))
    check('⌘Z:子页面离开原处(进回收站)', await until(() => !fs.existsSync(child)))
    // 库里的回收站:.trash 下扁平存放、UUID 文件名 + .meta.json 记原路径(vaultManager.ts)
    const trashed = await until(() => {
      const dir = path.join(vault, '.trash')
      if (!fs.existsSync(dir)) return false
      const hits = fs.readdirSync(dir).filter((n) => !n.startsWith('.') && (read(path.join(dir, n)) ?? '').includes('Research body.'))
      return hits.length ? hits : false
    }, 3000)
    check('⌘Z:子页面进了库里的回收站(.trash)', trashed, trashed || fs.readdirSync(vault))

    // ④ ⌘⇧Z:子页面建回来,链接再改过去。紧跟着撤销按(上面几条一般 200ms 内就绿):落在 Milkdown 监听器 200ms 的防抖窗里,
    //    监听器看「之后 → 之前 → 之后」没变化不报 —— 父页正文要靠认出重做时主动交给保存链(12-05 实测:不交就 30 秒都不落盘)。
    await p.keyboard.press('Meta+Shift+z')
    const redoAt = Date.now()
    check('⌘⇧Z:子页面建回来', await until(() => (read(child) ?? '').includes('Research body.'), 10000), read(child))
    const parentRedone = await until(() => (read(weekly) ?? '').includes('[[Research]]') && !(read(weekly) ?? '').includes('Research body.'), 30000)
    check('⌘⇧Z:父页再落盘成 [[Research]](不离开页面,8 秒内)', parentRedone && Date.now() - redoAt < 8000, { ms: Date.now() - redoAt, disk: read(weekly) })
    check('⌘⇧Z:别处链接再改指子页面', await until(() => read(other) === 'See [[Research]] and [[Weekly#Plan]].\n'), read(other))

    // ⑤ 点页面行进子页面,⌘⇧U 回父页
    await p.locator(`${PM} p.amx-pagerow .wikilink`).first().click()
    // 默认先打开链接预览。转到当前页后才能验证返回父页的快捷键。
    await p.locator('.lcl-preview [data-mode=current]').click({ timeout: 8000 })
    const inChild = await until(() => p.locator(PM).first().innerText().then((t) => t.includes('Research body.') && !t.includes('Plan body.')), 5000)
    check('点页面行打开子页面', inChild)
    if (inChild) {
      await p.locator(`${PM} p`, { hasText: 'Research body.' }).click()
      await p.keyboard.press('Meta+Shift+KeyU')
      check('⌘⇧U 回到父页', await until(() => p.locator(PM).first().innerText().then((t) => t.includes('Plan body.')), 5000))
    } else check('⌘⇧U 回到父页(未验:没进到子页面)', false)

    // ⑥ 左栏「新建子笔记」:父页没开(Other)→ 带基线写盘
    await row('Other').hover()
    await row('Other').locator('.t2s-srow-menu[title="新建子笔记"]').click({ force: true })
    check('左栏新建子笔记(父页没开):Other.md 末尾加一行页面行',
      // 应用会在父页 frontmatter 记 children(子笔记排序),正文原样、末尾多一行
      await until(() => { const t = read(other) ?? ''; return t.includes('See [[Research]] and [[Weekly#Plan]].\n\n[[') && /\n\n\[\[[^\]\n]+\]\]\n?$/.test(t) }, 8000), read(other))
    const otherKids = fs.existsSync(path.join(vault, 'Other.fd')) ? fs.readdirSync(path.join(vault, 'Other.fd')) : []
    check('Other.fd 里建了子笔记', otherKids.length === 1, otherKids)

    // ⑦ 父页开着(Weekly)→ 走它的编辑器插进去,随它自己存
    await row('Weekly').click()
    await p.waitForSelector(`${PM} h2`, { timeout: 10000 })
    await p.waitForTimeout(500)
    const before = read(weekly)
    await row('Weekly').hover()
    await row('Weekly').locator('.t2s-srow-menu[title="新建子笔记"]').click({ force: true })
    check('左栏新建子笔记(父页开着):Weekly.md 末尾加一行页面行',
      await until(() => { const s = read(weekly) ?? ''; return s !== before && /\[\[[^\]\n]+\]\]\n?$/.test(s) && s.includes('[[Research]]') && s.includes('Plan body.') }, 10000), read(weekly))
    const weeklyKids = fs.readdirSync(path.join(vault, 'Weekly.fd'))
    check('Weekly.fd 里多了一篇', weeklyKids.length === 2, weeklyKids)
    await row('Weekly').click()
    await p.waitForTimeout(800)
    await p.screenshot({ path: path.join(SHOTS, 'sidebar-children.png') })

    // 页面行和带后缀的笔记都沿用附件的强调色与悬停样式，保留各自的图标。
    const editor = p.locator(`${PM}:visible`).filter({ has: p.locator('[data-wiki="Atlas"]') })
    const links = editor.locator('.wikilink[data-wiki]')
    for (const [mode, signal, expected] of [['dark', 'blue', 'rgb(143, 180, 227)'], ['light', 'lavender', 'rgb(97, 88, 137)']]) {
      await p.evaluate(({ mode, signal }) => {
        localStorage.setItem('forsion_theme_pref', mode)
        localStorage.setItem('forsion_theme_signal', signal)
        localStorage.setItem('forsion_default_space', 'amadeus')
        localStorage.setItem('forsion_ui_zoom', '1.1')
      }, { mode, signal })
      await p.reload({ waitUntil: 'domcontentloaded' })
      // 重载可能先恢复 Links，再异步填充附件和图标索引。等树就绪后从别页进入。
      await row('Weekly').click()
      await p.locator(`${PM} h2`, { hasText: 'Plan' }).waitFor()
      await row('List.txt').waitFor()
      await p.locator('.t2s-srow', { hasText: '🌍' }).waitFor()
      await row('Links').click()
      await p.locator(`.amx-editor[data-mode="${mode}"] [data-wiki="Atlas"]`).waitFor({ timeout: 8000 })
      await editor.locator('[data-wiki="List.txt"]:not(.wikilink-unresolved)').waitFor({ timeout: 8000 })
      await editor.locator('.wikilink-page .wikilink-emoji').waitFor({ timeout: 8000 })
      await p.mouse.move(1, 1)
      const styles = await links.evaluateAll((els) => els.map((el) => {
        const s = getComputedStyle(el), icon = el.querySelector('svg.wikilink-ic')
        return { color: s.color, line: s.textDecorationLine, weight: s.fontWeight,
          page: el.classList.contains('wikilink-page'), unresolved: el.classList.contains('wikilink-unresolved'),
          icon: icon && getComputedStyle(icon).color, emoji: el.querySelector('.wikilink-emoji')?.textContent }
      }))
      const [note, atlas, version, file, missing] = styles
      check(`${mode} 页面行、版本号笔记和附件同色同字重，默认无下划线`, styles.length === 5 &&
        [note, atlas, version, file].every((s) => !s.unresolved && s.color === file.color && s.weight === file.weight && s.line === 'none') &&
        missing.unresolved && missing.color !== file.color && file.color === expected, styles)
      check(`${mode} 页面图标跟随链接色，自定义 emoji 保留`, note?.page && note.icon === note.color && atlas?.emoji === '🌍')
      await p.screenshot({ path: path.join(SHOTS, `links-${mode}.png`) })
      await links.first().hover()
      check(`${mode} 页面行悬停才显示下划线`, await links.first().evaluate((el) => getComputedStyle(el).textDecorationLine === 'underline'))
    }
  } catch (e) {
    console.log('ERROR', e && e.message)
    check('脚本跑完', false)
    if (p) await p.screenshot({ path: path.join(SHOTS, 'failure.png') }).catch(() => {})
  } finally {
    if (app) await app.close().catch(() => {})
    try { await stub.close() } catch { /* 收尾 */ }
    fs.rmSync(home, { recursive: true, force: true })
  }
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed}/${results.length} 通过;截图在 ${path.relative(process.cwd(), SHOTS)}/`)
  process.exitCode = failed ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
