/**
 * 笔记本 —— 真 Electron + 隔离库,盘上每一步都核对。
 *   E1 「新建笔记」右边的 ＋ 里选「新建白板笔记本」→「笔记本」:盘上有目录文件和同名 .fd 里的一页;视图打开,右栏停在「页面」
 *   E2 写一笔、加一页、再写一笔:两笔各在自己那页的文件里
 *   E3 笔记列表里是一行(名字 + 页数),点不开、也列不出里面的页
 *   E4 改名:目录和 .fd 一起改,视图跟过去;接着写进新位置,旧位置不会被写回来
 *   E5 重载窗口:回到上次那一页
 *   E6 双链指着其中一页:预览卡和打开后都是这本,停在那一页
 *   E7 删除:目录和页都不在了,没有留下空文件夹
 *   E8 纸张白板的「⋯」里「转成笔记本」:旁边多一本同名的(重名加数字),按页切开、转完打开,白板文件一个字节不变;无限画布没有这一行
 *      (桌面的这一行由 Xuan 画,0.2.6 还不认 menuRows:XUAN_TGZ=<npm pack 出来的包> 照自动更新的摆法装上它再跑。不给就用应用自带的,E8 在旧版上会红)
 *   E9 换成上下滚动:目录多一行;两页都在屏上时写在还是图的那一页,抬笔就点开别的笔记,那一笔在那一页的文件里(这个 Xuan 不会上下滚动就跳过)
 *   E10 普通画布上写完立刻退出,模拟托管引擎跳过卸载事件,进程结束后核对最后一笔
 * 截图落 OUT_DIR(缺省系统临时目录)。
 *
 * 跑(先 `npm run build`):node ../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="笔记本" --eta=3 -- npm run check:notebook-app
 */
const fs = require('fs'); const os = require('os'); const path = require('path')
const DESK = path.resolve(__dirname, '..')
const electron = require(path.join(DESK, 'scripts/lib/launch-electron.cjs'))
const { skipOnboarding } = require(path.join(DESK, 'scripts/lib/skip-onboarding.cjs'))
const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'notebook-shots-')); fs.mkdirSync(OUT, { recursive: true })
const results = []
const check = (name, ok, detail) => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`) }

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-notebook-verify-'))
  const userData = path.join(temp, 'userdata'), vault = path.join(temp, 'Vault')
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(vault, '欢迎.md'), '# 欢迎\n', 'utf8')
  for (const d of [userData, `${userData}-dev`]) {
    fs.mkdirSync(d, { recursive: true })
    for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(d, f), JSON.stringify({ lastVault: vault, localVault: vault }))
  }
  if (process.env.XUAN_TGZ) {
    const staged = path.join(temp, 'plugins', '.pending', 'xuan')
    fs.mkdirSync(staged, { recursive: true })
    require('child_process').execFileSync('tar', ['-xzf', path.resolve(process.env.XUAN_TGZ), '-C', staged, '--strip-components=1'])
  }
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', DESK], cwd: DESK,
    env: { ...process.env, TANGU_HOME: temp, TANGU_BACKEND_URL: 'http://127.0.0.1:1', TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(temp, 'bridge.sock') } })
  const child = app.process()
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)))
  const running = () => child.exitCode === null && child.signalCode === null
  const disk = (rel) => path.join(vault, rel)
  const read = (rel) => fs.readFileSync(disk(rel), 'utf8')
  const order = (name) => [...read(`${name}.notebook.md`).matchAll(/!\[\[([^\]]+)\]\]/g)].map((m) => m[1])
  const strokes = (name, file) => {
    const json = /```json\n([\s\S]*?)\n```/.exec(read(`${name}.notebook.fd/${file}`))
    return json ? JSON.parse(json[1]).elements.filter((e) => !e.isDeleted).length : -1
  }
  try {
    const win = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1512, 950) })
    const ready = async () => { await win.waitForSelector('.dv-groupview', { timeout: 30000, state: 'attached' }) }
    await ready()
    if (!await skipOnboarding(win)) throw new Error('onboarding not skipped')
    const notes = () => win.locator('.rb-space[aria-label="笔记"], .rb-space[aria-label="Note"]').first().click({ timeout: 15000 })
    await notes()
    const shot = async (name) => { await win.waitForTimeout(500); await win.screenshot({ path: path.join(OUT, `${name}.png`) }) }
    const row = (title) => win.locator('.t2s-srow', { has: win.locator('.t2s-srow-title', { hasText: new RegExp(`^${title}$`) }) }).first()
    const front = () => win.evaluate(() => document.querySelector('.amx-book-page:not([data-under])')?.dataset.page)
    const settled = () => win.waitForFunction(() => {
      const all = document.querySelectorAll('.amx-book-page')
      return all.length === 1 && !all[0].hasAttribute('data-hidden') && !!document.querySelector('.amx-pagepill')
    }, null, { timeout: 30000 }).then(() => win.waitForTimeout(400))
    const draw = async (y, settleAfter = true) => {
      const box = await win.locator('.amx-book-page:not([data-under]) .excalidraw canvas.interactive').first().boundingBox()
      await win.locator('.amx-book-page:not([data-under]) .excalidraw').first().focus()
      await win.keyboard.press('p')
      await win.waitForTimeout(150) // 按键和落笔之间没有间隔时,落笔那一下工具还没换过来
      const [x, top] = [box.x + box.width / 2 - 100, box.y + y]
      await win.mouse.move(x, top)
      await win.mouse.down()
      for (let i = 1; i <= 10; i++) await win.mouse.move(x + i * 16, top + (i % 2) * 14)
      await win.mouse.up()
      if (settleAfter) await win.waitForTimeout(150)
    }

    // ── E1 新建 ──
    await row('欢迎').waitFor({ timeout: 15000 })
    await win.locator('.t2o-plus').first().click()
    await win.locator('.ctx-menu button', { hasText: '新建白板笔记本' }).waitFor({ timeout: 10000 })
    await shot('0-menu')
    await win.locator('.ctx-menu button', { hasText: '新建白板笔记本' }).click()
    await win.locator('.amx-kindpick-one[data-kind="notebook"]').click()
    await win.locator('.amx-paperpick').waitFor({ timeout: 10000 })
    await win.locator('.dialog-input').fill('生物')
    await shot('1-dialog')
    await win.locator('.dialog-btn[data-primary]').click()
    await win.waitForSelector('.amx-pagepill', { timeout: 60000 })
    await settled()
    let pages = order('生物')
    check('E1 盘上有目录和第一页', pages.length === 1 && fs.existsSync(disk(`生物.notebook.fd/${pages[0]}`)), pages.join())
    check('E1 右栏停在「页面」', await win.locator('.amx-pages[data-layout="side"]').isVisible())
    await shot('2-new')

    // ── E2 写和加页 ──
    await draw(300)
    await win.locator('.amx-pagepill button').last().click()
    await win.waitForFunction((was) => document.querySelector('.amx-book-page:not([data-under])')?.dataset.page !== was, pages[0], { timeout: 15000 })
    await settled()
    await draw(360)
    await win.waitForTimeout(1600)
    pages = order('生物')
    check('E2 两笔各在自己那页', pages.length === 2 && strokes('生物', pages[0]) === 1 && strokes('生物', pages[1]) === 1, `${pages.length} 页,${pages.map((p) => strokes('生物', p)).join(' / ')} 笔`)
    await win.waitForTimeout(1800)
    await shot('3-two-pages')

    // ── E3 列表 ──
    const listed = await win.evaluate(() => [...document.querySelectorAll('.t2s-srow .t2s-srow-title')].map((e) => e.textContent.trim()))
    check('E3 列表里一行,页不列出来', listed.includes('生物') && !listed.some((t) => /excalidraw|notebook/.test(t)), listed.join(' | '))
    check('E3 写着页数', /2/.test(await row('生物').locator('.t2s-count').innerText().catch(() => '')))

    // ── E4 改名 ──
    await row('生物').click({ button: 'right' })
    await win.locator('.ctx-menu button', { hasText: '重命名' }).first().click()
    await win.locator('.t2s-rename').fill('植物')
    await win.keyboard.press('Enter')
    await win.waitForTimeout(1500)
    await settled()
    check('E4 目录和页文件夹一起改名', fs.existsSync(disk('植物.notebook.md')) && fs.existsSync(disk(`植物.notebook.fd/${pages[1]}`)) && !fs.existsSync(disk('生物.notebook.md')) && !fs.existsSync(disk('生物.notebook.fd')), fs.readdirSync(vault).join(' '))
    await draw(420)
    await win.waitForTimeout(1800)
    check('E4 接着写进新位置,旧位置没有回来', await front() === pages[1] && strokes('植物', pages[1]) === 2 && !fs.existsSync(disk('生物.notebook.fd')), `${strokes('植物', pages[1])} 笔`)

    // ── E5 重载 ──
    await win.reload({ waitUntil: 'domcontentloaded' })
    await ready()
    await notes() // 重开总是先到主页
    await win.waitForSelector('.amx-pagepill', { timeout: 60000 })
    await settled()
    check('E5 重载后回到上次那一页', await front() === pages[1], await front())

    // ── E6 双链 ──
    fs.writeFileSync(disk('索引.md'), `看 [[${pages[0].replace(/\.md$/, '')}]]\n`, 'utf8')
    await row('索引').waitFor({ timeout: 15000 })
    await row('索引').click()
    const link = win.locator('.wikilink', { hasText: pages[0].slice(0, 6) }).first()
    await link.click({ timeout: 15000 })
    const card = win.locator('.lcl-preview')
    await card.locator('.amx-pagepill').waitFor({ timeout: 30000 }).catch(() => {})
    await win.waitForTimeout(1200)
    const inCard = await card.locator('.amx-book-page:not([data-under])').getAttribute('data-page').catch(() => null)
    check('E6 预览卡里是这本笔记本,停在那一页', inCard === pages[0], String(inCard))
    await shot('4-card')
    await card.locator('.lcl-preview-foot button').first().click()
    await card.waitFor({ state: 'detached', timeout: 10000 })
    await win.waitForFunction((f) => document.querySelector('.amx-book-page:not([data-under])')?.dataset.page === f, pages[0], { timeout: 15000 }).catch(() => {})
    check('E6 在当前页打开:还是这一页', await front() === pages[0], String(await front()))
    await shot('4-linked')

    // 深色一张
    await win.evaluate(() => localStorage.setItem('forsion_theme_pref', 'dark'))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await ready()
    await notes()
    await win.waitForSelector('.amx-pagepill', { timeout: 60000 })
    await settled()
    await win.waitForTimeout(2000)
    await shot('5-dark')

    // ── E8 白板转笔记本 ──
    const ink = (id, y) => ({ id, type: 'freedraw', x: 120, y, width: 80, height: 10, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, points: [[0, 0], [40, 10], [80, 0]], pressures: [], simulatePressure: true })
    const boardFile = (paper) => `---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n${paper ? 'forsion-paper: A4\nforsion-grid-h: 32\nforsion-page-last: 1\n' : ''}\n---\n# Excalidraw Data\n\n## Text Elements\n%%\n## Drawing\n\`\`\`json\n${JSON.stringify({ type: 'excalidraw', version: 2, source: 'test', elements: [ink('a', 200), ink('b', 1500)], appState: {}, files: {} })}\n\`\`\`\n%%\n`
    fs.writeFileSync(disk('讲义.excalidraw.md'), boardFile(true), 'utf8')
    fs.writeFileSync(disk('草图.excalidraw.md'), boardFile(false), 'utf8')
    const openBoard = async (board) => {
      const name = `${board}\\.excalidraw`
      await row(name).waitFor({ timeout: 15000 })
      await win.locator('.t2s-srow-title', { hasText: new RegExp(`^${name}$`) }).last().click()
      await win.locator('.amx-drawhead [data-board-more]').waitFor({ timeout: 30000 })
      await win.waitForTimeout(1500)
      await win.locator('.amx-drawhead [data-board-more]').last().click()
      await win.locator('.dropdown-menu, .main-menu').first().waitFor({ timeout: 10000 })
    }
    const turn = win.locator('[data-host-row="to-notebook"]')
    await openBoard('草图')
    check('E8 无限画布没有「转成笔记本」', await turn.count() === 0)
    await win.keyboard.press('Escape')
    await openBoard('讲义')
    await win.waitForTimeout(1200) // 引擎第一次打开会补齐缺的字段,存一次
    const board = read('讲义.excalidraw.md')
    await shot('7-board-menu')
    fs.copyFileSync(disk('植物.notebook.md'), disk('讲义.notebook.md')) // 名字先占上
    await turn.dblclick({ timeout: 5000 })
    await win.waitForSelector('.amx-pagepill', { timeout: 30000 })
    await settled()
    const cut = order('讲义 2')
    check('E8 同名旁边一本,重名加数字,只出一本', cut.length === 2 && !fs.existsSync(disk('讲义 3.notebook.md')), fs.readdirSync(vault).join(' '))
    check('E8 按页切开,各一笔', cut.every((f) => strokes('讲义 2', f) === 1), cut.map((f) => strokes('讲义 2', f)).join(' / '))
    check('E8 转完直接打开', await front() === cut[0], String(await front()))
    await win.waitForTimeout(1500)
    check('E8 白板文件没动', read('讲义.excalidraw.md') === board)
    await shot('8-converted')

    // ── E7 删除 ──
    await row('植物').click({ button: 'right' })
    await win.locator('.ctx-menu button', { hasText: '删除' }).last().click()
    await win.waitForTimeout(2500)
    check('E7 目录和页都删掉了', !fs.existsSync(disk('植物.notebook.md')) && !fs.existsSync(disk('植物.notebook.fd')), fs.readdirSync(vault).join(' '))
    await shot('6-deleted')

    // ── E9 上下滚动,写完就走 ──
    await row('讲义 2').click()
    await win.waitForSelector('.amx-pagepill', { timeout: 30000 })
    await settled()
    await win.locator('[data-board-more]').last().click()
    await win.locator('.dropdown-menu, .main-menu').first().waitFor({ timeout: 10000 })
    const mode = win.locator('[data-host-row="notebook-scroll"]')
    if (!await mode.count()) console.log('SKIP E9  | 这个 Xuan 不支持上下滚动')
    else {
      await mode.click()
      await win.waitForSelector('.amx-strip-face', { timeout: 20000, state: 'attached' })
      await win.waitForTimeout(1200)
      check('E9 目录里记下了', /^forsion-notebook-view: vertical$/m.test(read('讲义 2.notebook.md')))
      const second = () => win.evaluate(() => { const r = document.querySelector('.amx-book-page:not([data-under]) .amx-strip-face[data-strip-page="1"]')?.getBoundingClientRect(); return r && r.width ? { x: r.x, y: r.y, width: r.width } : null })
      const view = await win.locator('.amx-book-page:not([data-under]) .excalidraw').first().boundingBox()
      await win.mouse.move(view.x + view.width / 2, view.y + view.height / 2)
      for (let i = 0; i < 60 && !((await second())?.y < view.y + view.height * 0.7); i++) { await win.mouse.wheel(0, 40); await win.waitForTimeout(30) }
      await win.waitForTimeout(700)
      await win.locator('.amx-book-page:not([data-under]) .excalidraw').first().focus()
      await win.keyboard.press('p')
      await win.waitForTimeout(200)
      await shot('9-two-pages')
      const [on, spot] = [await front(), await second()]
      await win.mouse.move(spot.x + spot.width / 2, spot.y + 60)
      await win.mouse.down()
      for (let i = 1; i <= 10; i++) await win.mouse.move(spot.x + spot.width / 2 + i * 10, spot.y + 60 + (i % 2) * 8)
      await win.mouse.up()
      await row('欢迎').click()
      await win.waitForTimeout(1500)
      check('E9 写在图片页上就点开别的笔记:那一笔在那一页的文件里', on === cut[0] && strokes('讲义 2', cut[0]) === 1 && strokes('讲义 2', cut[1]) === 2, `${on} ${cut.map((f) => strokes('讲义 2', f)).join(' / ')}`)
    }

    // ── E10 写完立刻退出 ──
    await win.evaluate(() => localStorage.setItem('amadeus.notebook.scroll', 'flip'))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await ready()
    await notes()
    await row('讲义 2').click()
    await win.waitForSelector('.amx-pagepill', { timeout: 60000 })
    await settled()
    await win.waitForTimeout(2000)
    const file = await front()
    if (!cut.includes(file) || await win.locator('.amx-strip-face').count()) throw new Error('E10 未打开普通画布')
    const before = strokes('讲义 2', file)
    if (before < 0) throw new Error('E10 无法读取画布')
    // 应用自己拦下退出时由它等保存完成。否则模拟托管引擎,不让 beforeunload 替握手保存。
    await app.evaluate(({ app: a }) => {
      a.on('before-quit', (event) => {
        if (event.defaultPrevented) return
        event.preventDefault()
        setTimeout(() => a.exit(0), 50)
      })
    })
    await draw(320, false)
    await app.evaluate(({ app: a }) => { setTimeout(() => a.quit(), 0) })
    const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve('timeout'), 30000).unref())])
    if (code === 'timeout') {
      if (running()) child.kill('SIGKILL')
      await exited
      throw new Error('E10 退出超时')
    }
    const after = strokes('讲义 2', file)
    check('E10 写完立刻退出,最后一笔在文件里', code === 0 && after === before + 1, `exit=${code} ${file} ${before} → ${after}`)
  } catch (error) {
    check('没跑完', false, String(error.message).split('\n')[0])
    if (running()) await app.windows()[0]?.screenshot({ path: path.join(OUT, 'stopped.png') }).catch(() => {})
  } finally {
    if (running()) await app.close().catch(() => {})
    fs.rmSync(temp, { recursive: true, force: true })
    fs.rmSync(`${temp}-workspace`, { recursive: true, force: true })
  }
  const bad = results.filter((r) => !r.ok)
  console.log(`\n${results.length - bad.length}/${results.length} 通过,截图在 ${OUT}`)
  process.exit(bad.length ? 1 : 0)
}
main()
