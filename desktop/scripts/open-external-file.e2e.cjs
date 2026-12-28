/**
 * 外部文件打开整链 e2e(真 Electron × 假引擎):Finder「打开方式」/ 拖到 Dock / 命令行参数送来的文件
 * → 主进程 deliverOpenFile → 渲染层 openFileInstall → 库外进 wsfile 临时标签页、库内走 Amadeus 原生视图。
 *
 *   O1 冷启动 argv 里的库外 .md(win/linux 首启那条)→ wsfile 标签页;argv 里的 app 根目录与开关不被当文件
 *   O2 库外 .md 就地编辑 → 写回原文件(「临时编辑」不导入笔记库:库目录里不多出文件)
 *   O3 mac 的 open-file 事件(Finder 双击 / 拖到 Dock)→ 库外 .pdf 进内置阅读器并渲染
 *   O4 已开着时二次启动带文件(win/linux 双击)→ 二号进程退出,文件落在一号实例里
 *   O5 本地库内的 .md → Amadeus 笔记视图,不进 wsfile(与已开着的库外文件同名,不许认成那一个)
 *   O6 同一路径再开一次 → 聚焦已有标签页,不重复开
 *   O7 渲染层重载(⌘R)之后再打开 → 照样落地(主进程不记「已就绪」,新页装载时自己来拉)
 *
 * 需先 npm run build。用法:npm run e2e:openfile
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('node:url')
const { spawn } = require('child_process')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

/** 最小可用的单页 PDF(带一行字;xref 偏移现算,pdf.js 不用走修复路径)。 */
function tinyPdf() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, // 4:内容流
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  const stream = 'BT /F1 18 Tf 40 100 Td (Outside PDF) Tj ET'
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let out = '%PDF-1.4\n'
  const offs = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

/** 当前激活的 wsfile 标签页显示的路径(没有 → null)。 */
const activeWsfile = (win) => win.evaluate(() => {
  const names = [...document.querySelectorAll('.wsfile-tab .wsfile-name')].filter((e) => e.offsetParent !== null)
  return names.length ? names[names.length - 1].textContent : null
}).catch(() => null)

async function waitFor(fn, ms = 15_000, step = 300) {
  const t0 = Date.now()
  let v
  while (Date.now() - t0 < ms) {
    v = await fn()
    if (v) return v
    await new Promise((r) => setTimeout(r, step))
  }
  return v
}

/** dockview 标签条上的标题(数重复开了几个用)。 */
const tabTitles = (win) => win.evaluate(() => [...document.querySelectorAll('.dv-tab')].map((t) => (t.textContent || '').trim())).catch(() => [])

// Real message rendering, clicks, IPC, stat and file preview. Exercise the real
// Explorer handoff on Windows CI without opening a window on a developer's machine.
async function chatPaths(outside) {
  const { launch, boot, shotDir } = require('./lib/uiux-electron.cjs')
  const folder = path.join(outside, '资料 归档.v1')
  const file = path.join(folder, '行程 计划.txt')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(file, 'Chat file preview 6371')
  const plain = process.platform === 'win32' ? file : 'D:\\项目 A\\行程.txt'
  const content = [
    '[行程计划](<' + file + '>)',
    '[文件链接](' + pathToFileURL(file).href + ')',
    '[打开归档](<' + folder + '>)',
    '[打开资料](' + pathToFileURL(outside).href + '/)',
    '文件路径　\x60' + plain + '\x60',
  ].join('\n\n')
  const messages = [
    { id: 'request', role: 'user', timestamp: Date.now() - 1000, content: '请查看 D:\\项目\\文稿.txt' },
    { id: 'reply', role: 'model', timestamp: Date.now(), content },
  ]
  const env = await launch({ tag: 'open-chat', overrideHome: true, messages, windowTimeoutMs: 40000 })
  const { app, win } = env
  const realShell = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true'
  const shot = name => win.screenshot({ path: path.join(shotDir('open-chat'), name + '.png'), timeout: 7000 })
  try {
    await boot(app, win, { space: 'tangu', width: 1280, height: 840 })
    const links = win.locator('.t2-content a[data-chat-file]')
    if (!await links.count()) await win.getByText('Probe session one', { exact: true }).first().click({ timeout: 8000 })
    await links.first().waitFor({ timeout: 15000 })
    const targets = await links.evaluateAll(els => els.map(a => a.getAttribute('data-chat-file')))
    const same = (a, b) => !!a && path.resolve(a) === path.resolve(b)
    check('Chat native path and file URL preserve Chinese names and spaces', same(targets[0], file) && same(targets[1], file))
    check('Chat recognizes Windows paths without tool results in both bubbles', same(targets[4], plain)
      && await win.locator('.t2-user a[data-chat-file]').first().getAttribute('data-chat-file', { timeout: 5000 }) === 'D:\\项目\\文稿.txt')
    await shot('chat-paths')
    await app.evaluate(({ shell }, real) => {
      const open = shell.openPath.bind(shell)
      globalThis.chatOpens = []
      shell.openPath = async p => {
        const error = real ? await open(p) : ''
        globalThis.chatOpens.push({ path: p, error })
        return error
      }
    }, realShell)
    const opened = () => app.evaluate(() => globalThis.chatOpens)
    for (const [i, target] of [folder, outside].entries()) {
      const link = links.nth(i + 2)
      if (i) await link.press('Enter', { timeout: 5000 })
      else await link.click({ timeout: 5000 })
      const call = await waitFor(async () => (await opened())[i], 8000)
      // Windows TEMP can contain an 8.3 alias. Compare the directory on disk,
      // since the shell can receive the long spelling from fs.promises.realpath.
      const action = i ? 'Enter' : 'click'
      const expected = fs.statSync(target, { bigint: true })
      const actual = call && fs.statSync(call.path, { bigint: true, throwIfNoEntry: false })
      const match = actual?.isDirectory() && actual.dev === expected.dev && actual.ino === expected.ino
      check('Chat sends the directory itself via ' + action, !!match, JSON.stringify({
        sameSpelling: same(call?.path, fs.realpathSync(target)),
        sameNativePath: same(call?.path, fs.realpathSync.native(target)),
        sameDirectory: !!match,
      }))
      check('Chat opens directory via ' + action + (realShell ? ' (Windows shell)' : ' (shell stub)'),
        call?.error === '', call ? JSON.stringify({ error: call.error }) : 'no shell call')
    }
    await links.first().click({ timeout: 5000 })
    const body = win.getByText('Chat file preview 6371', { exact: false }).first()
    await body.waitFor({ timeout: 15000 })
    check('Chat opens the file in app without launching the default program', (await opened()).length === 2)
    await shot('chat-preview')
  } catch (err) {
    await shot('chat-failed').catch(() => {})
    throw err
  } finally {
    await env.close()
  }
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) {
    console.error('缺 out/main/main.js —— 先跑 npm run build')
    process.exit(1)
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-openfile-'))
  const vaultDir = path.join(home, 'vault')
  fs.mkdirSync(vaultDir, { recursive: true })
  // 库内笔记与 O4 的库外文件同名:「已开着就聚焦」不许按文件名把它认成那个库外预览页
  fs.writeFileSync(path.join(vaultDir, '二次启动.md'), '# 二次启动\n\n这是库里的同名笔记。\n')
  fs.writeFileSync(path.join(vaultDir, 'MixedCase.md'), '# MixedCase\n\nWindows path identity fixture.\n')
  const outside = path.join(home, '桌面')
  fs.mkdirSync(outside, { recursive: true })
  const extMd = path.join(outside, '外部说明.md')
  fs.writeFileSync(extMd, '# 外部说明\n\n第一段。\n')
  const extPdf = path.join(outside, '外部文档.pdf')
  fs.writeFileSync(extPdf, tinyPdf(), 'latin1')
  const secondMd = path.join(outside, '二次启动.md')
  fs.writeFileSync(secondMd, '# 二次启动\n')
  const afterReload = path.join(outside, '重载后.md')
  fs.writeFileSync(afterReload, '# 重载后\n')
  const wideImage = path.join(outside, '宽图.svg')
  fs.writeFileSync(wideImage, '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="640"><rect width="2400" height="640" fill="gray"/></svg>')
  const wideTable = path.join(outside, '宽表.csv')
  const cells = Array.from({ length: 40 }, (_, i) => `Column_${i}_keep_reading`).join(',')
  fs.writeFileSync(wideTable, Array(80).fill(cells).join('\n'))
  const wideDiff = path.join(outside, '宽文本.diff')
  fs.writeFileSync(wideDiff, `diff --git a/example.txt b/example.txt\n--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-${'old '.repeat(400)}\n+${'new '.repeat(400)}\n`)
  /** 库里有没有出现外部文件的副本(应用自己会在库里建 Sessions/ 之类,不能比整份目录)。 */
  const copiedIntoVault = (dir = vaultDir) => fs.readdirSync(dir, { withFileTypes: true }).some((d) =>
    d.isDirectory() ? copiedIntoVault(path.join(dir, d.name)) : d.name.includes('外部'))

  const userData = path.join(home, 'userdata')
  const udDev = `${userData}-dev`
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vaultDir, localVault: vaultDir }))

  const stub = await startStubEngine({})
  const env = { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url }
  // O1:库外 .md 放在冷启动 argv 里(ROOT 是目录、--lang 是开关,都不该被当成要打开的文件)
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT, extMd],
    cwd: ROOT,
    env,
  })
  const shot = (name) => app.windows()[0]?.screenshot({ path: path.join(os.tmpdir(), `openfile-${name}.png`) }).catch(() => {})
  try {
    const win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 40_000 })
    await win.waitForTimeout(2500)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await win.waitForSelector('.dv-groupview', { timeout: 40_000 })

    const o1 = await waitFor(async () => (await activeWsfile(win)) === extMd, 20_000)
    const titles1 = await tabTitles(win)
    check('O1 冷启动 argv 里的库外 .md 开成 wsfile 标签页(且只开了这一个)', !!o1 && titles1.filter((t) => t.includes('外部说明')).length === 1,
      `active=${await activeWsfile(win)} tabs=${titles1.join('|')}`)
    if (!o1) await shot('o1')

    // O2:就地编辑写回原文件,库目录里不多出东西
    const editor = win.locator('.wsfile-tab .ProseMirror').first()
    let o2 = false
    if (await editor.count().catch(() => 0)) {
      await editor.click()
      await win.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End')
      await win.keyboard.type('临时编辑写回')
      o2 = await waitFor(() => fs.readFileSync(extMd, 'utf8').includes('临时编辑写回'), 8000)
    }
    check('O2 库外 .md 就地编辑 → 写回原文件,笔记库里没有它的副本', !!o2 && !copiedIntoVault(),
      `disk=${JSON.stringify(fs.readFileSync(extMd, 'utf8').slice(0, 60))} copied=${copiedIntoVault()}`)
    if (!o2) await shot('o2')

    // O3:mac 的 open-file(Finder 双击 / 打开方式 / 拖到 Dock)
    const outsidePdfShown = () => win.locator('.pdfa-container .textLayer:visible').filter({ hasText: 'Outside PDF' }).first().isVisible()
    await app.evaluate(({ app: a }, p) => { a.emit('open-file', { preventDefault() {} }, p) }, extPdf)
    const pdfOk = await waitFor(outsidePdfShown, 15_000)
    check('O3 open-file 事件把库外 .pdf 交给内置阅读器并渲染出页面', !!pdfOk)
    if (!pdfOk) await shot('o3')

    // O4:二次启动带文件 —— 二号进程拿不到单实例锁直接退出,文件经 second-instance 落到这里
    const electronBin = require('electron')
    const second = spawn(electronBin, [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT, secondMd, ...electron.MAC_FLAGS], {
      cwd: ROOT, env: electron.workspaceEnv(env), stdio: 'ignore',
    })
    const exitCode = await new Promise((r) => { const t = setTimeout(() => { second.kill(); r('timeout') }, 20_000); second.on('exit', (c) => { clearTimeout(t); r(c) }) })
    const o4 = await waitFor(async () => (await activeWsfile(win)) === secondMd, 15_000)
    check('O4 已开着时二次启动带文件 → 二号进程退出、文件落在一号实例的 wsfile', exitCode === 0 && !!o4, `exit=${exitCode} active=${await activeWsfile(win)}`)
    if (!o4) await shot('o4')

    // O5:本地库内的 .md → Amadeus 原生笔记视图
    const vaultNote = path.join(vaultDir, '二次启动.md')
    await app.evaluate(({ app: a }, p) => { a.emit('open-file', { preventDefault() {} }, p) }, vaultNote)
    const o5 = await waitFor(async () => {
      const titles = await tabTitles(win)
      // 笔记标签的标题不带 .md;库外那页(二次启动.md)不该是激活的
      return titles.includes('二次启动') && (await activeWsfile(win)) !== secondMd ? titles : null
    }, 15_000)
    const anyWsVault = await win.evaluate((p) => [...document.querySelectorAll('.wsfile-name')].some((e) => e.textContent === p), vaultNote).catch(() => true)
    const keptPrev = (await tabTitles(win)).includes('二次启动.md')
    check('O5 本地库内的 .md 走 Amadeus 笔记视图(新开标签,不顶掉当前那个),不进 wsfile', !!o5 && !anyWsVault && keptPrev,
      `tabs=${(await tabTitles(win)).join('|')}`)
    if (!o5) await shot('o5')

    // O6:同一路径再开 → 聚焦已有的,不重复开(先切走,确认是「聚焦回来」)
    await app.evaluate(({ app: a }, p) => { a.emit('open-file', { preventDefault() {} }, p) }, extPdf)
    const o6 = await waitFor(outsidePdfShown, 10_000)
    const pdfTabs = (await tabTitles(win)).filter((t) => t.includes('外部文档')).length
    await app.evaluate(({ app: a }, p) => { a.emit('open-file', { preventDefault() {} }, p) }, vaultNote)
    await win.waitForTimeout(1500)
    const noteTabs = (await tabTitles(win)).filter((t) => t === '二次启动').length
    check('O6 同一文件再开一次 → 聚焦已有标签页,不重复开(库外 PDF、库内笔记各一次)', !!o6 && pdfTabs === 1 && noteTabs === 1,
      `pdfTabs=${pdfTabs} noteTabs=${noteTabs}`)
    if (!o6 || pdfTabs !== 1 || noteTabs !== 1) await shot('o6')

    // O7:重载渲染层后再从系统打开
    await win.reload()
    await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
    await app.evaluate(({ app: a }, p) => { a.emit('open-file', { preventDefault() {} }, p) }, afterReload)
    const o7 = await waitFor(async () => (await activeWsfile(win)) === afterReload, 15_000)
    check('O7 渲染层重载之后再从系统打开 → 照样落地', !!o7, `active=${await activeWsfile(win)}`)
    if (!o7) await shot('o7')
    if (process.platform === 'win32') {
      // Both paths arrive from real second processes. A stale active-note check
      // cannot pass: switch to an external PDF between the two deliveries.
      const deliver = async (file) => {
        const child = spawn(electronBin, [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT, file], { cwd: ROOT, env: electron.workspaceEnv(env), windowsHide: true, stdio: 'ignore' })
        return new Promise((resolve) => { const t = setTimeout(() => { child.kill(); resolve('timeout') }, 20000); child.once('exit', (code) => { clearTimeout(t); resolve(code) }); child.once('error', () => { clearTimeout(t); resolve('error') }) })
      }
      const mixed = path.join(vaultDir, 'MixedCase.md')
      const first = await deliver(mixed)
      const firstShown = await waitFor(async () => (await tabTitles(win)).includes('MixedCase') && await activeWsfile(win) !== mixed, 15000)
      const away = await deliver(extPdf)
      const left = await waitFor(outsidePdfShown, 15000)
      const second = await deliver(mixed.toLowerCase())
      const returned = await waitFor(async () => !await outsidePdfShown(), 15000)
      const content = await win.locator('.ProseMirror:visible').filter({ hasText: 'Windows path identity fixture.' }).count()
      const count = (await tabTitles(win)).filter(title => title.toLowerCase() === 'mixedcase').length
      check('O8 Windows case-only second-instance path focuses the original native note without a duplicate', first === 0 && firstShown && away === 0 && left && second === 0 && returned && count === 1 && content === 1, `nativeTabs=${count} tabs=${(await tabTitles(win)).join('|')}`)
      if (count !== 1 || !returned) await shot('o8')
    }
    // The chooser supplies disk-backed File objects. No application path resolver is stubbed.
    const picked = path.join(outside, '外部文稿.md')
    const dropped = path.join(outside, '外部手记.md')
    fs.writeFileSync(picked, '# 海岸步道\n\n从灯塔走到旧码头，沿途记录入口和路标。\n')
    fs.writeFileSync(dropped, '# 路线手记\n')
    // After reload the splash may still cover the tab strip while its files are ready.
    await win.locator('#tangu-splash').first().waitFor({ state: 'hidden', timeout: 12000 })
    const [chooser] = await Promise.all([
      win.waitForEvent('filechooser', { timeout: 6000 }),
      win.waitForTimeout(500).then(() => win.keyboard.press(process.platform === 'darwin' ? 'Meta+o' : 'Control+o')),
    ])
    await chooser.setFiles(picked)
    const showing = file => waitFor(async () => (await activeWsfile(win)) === file, 6000)
    check('Open shortcut opens the selected original', !!await showing(picked))
    const client = await win.context().newCDPSession(win)
    async function dropAt(target, file, blank = false) {
      await win.waitForTimeout(500)
      const point = await target.evaluate((el, blank) => {
        const r = el.getBoundingClientRect()
        return { x: r.left + (blank ? 14 : r.width / 2), y: r.top + r.height / 2 }
      }, blank)
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await client.send('Input.dispatchDragEvent', {
          type, ...point, data: { items: [], files: [file], dragOperationsMask: 1 },
        })
      }
    }
    const plus = win.locator('.dv-new-tab:visible').first()
    await dropAt(plus, dropped)
    check('Main tab strip opens a file drop', !!await showing(dropped))
    await plus.evaluate(el => el.click())
    const launcher = win.locator('.newtab:visible').first()
    await launcher.waitFor({ timeout: 5000 })
    await dropAt(launcher, picked, true)
    const back = !!await showing(picked)
    check('Blank launcher drop reuses the original without importing', back && !copiedIntoVault()
      && (await tabTitles(win)).filter(t => t.includes('外部文稿')).length === 1)
    await client.detach()
    await win.waitForTimeout(500)
    await shot('local-open')

    const openPreview = async (file, selector) => {
      await app.evaluate(({ app: a }, p) => { a.emit('open-file', { preventDefault() {} }, p) }, file)
      const viewport = win.locator(`${selector}:visible`).first()
      await viewport.hover({ timeout: 15000 })
      return viewport
    }
    const shiftWheel = async () => {
      await win.keyboard.down('Shift')
      try { await win.mouse.wheel(0, 120) } finally { await win.keyboard.up('Shift') }
    }
    const image = await openPreview(wideImage, '.wsfile-imgwrap img')
    await image.evaluate(el => el.decode())
    for (let i = 0; i < 6; i++) await win.mouse.wheel(0, -120)
    const imageBefore = await image.boundingBox()
    await shiftWheel()
    const imageAfter = await image.boundingBox()
    check('文件图片预览 Shift+滚轮只横移，保持缩放', imageAfter.x < imageBefore.x - 10
      && Math.abs(imageAfter.y - imageBefore.y) < 1 && Math.abs(imageAfter.width - imageBefore.width) < 1,
    JSON.stringify({ imageBefore, imageAfter }))
    const stage = await win.locator('.wsfile-imgwrap:visible').boundingBox()
    const midY = stage.y + stage.height / 2
    await win.mouse.move(stage.x + stage.width * 0.9, midY)
    await win.mouse.down()
    await win.mouse.move(stage.x + stage.width * 0.1, midY, { steps: 8 })
    await win.mouse.up()
    const dragged = await image.boundingBox()
    await shiftWheel()
    const beyondEdge = await image.boundingBox()
    check('图片拖过边缘后继续横滚，图片保持当前位置',
      dragged.x < imageAfter.x - stage.width / 2 && Math.abs(beyondEdge.x - dragged.x) < 1,
      JSON.stringify({ dragged, beyondEdge }))
    const table = await openPreview(wideTable, '.wsfile-tab .wsfile-doc:has(.wsfile-table)')
    await table.evaluate(el => { el.scrollTop = 200 })
    const position = () => table.evaluate(el => ({ left: el.scrollLeft, top: el.scrollTop }))
    const tableBefore = await position()
    await shiftWheel()
    const tableAfter = await position()
    check('文件表格预览 Shift+滚轮只横移', tableAfter.left > tableBefore.left + 10 && tableAfter.top === tableBefore.top,
      JSON.stringify({ tableBefore, tableAfter }))
    const diff = await openPreview(wideDiff, '.wsfile-diff .d2h-file-side-diff')
    await shiftWheel()
    const diffLeft = await diff.evaluate(el => el.scrollLeft)
    check('并排差异预览 Shift+滚轮横移指针下的列', diffLeft > 10, `left=${diffLeft}`)
  } finally {
    await app.close().catch(() => {})
    try { await stub.close() } catch { /* ignore */ }
  }
  await chatPaths(outside)
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) console.log(`失败截图在 ${os.tmpdir()}/openfile-*.png`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
