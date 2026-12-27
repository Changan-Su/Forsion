/**
 * 真 Electron，每次独立启动、独立库。在普通笔记里打字，在白板或上下滚动的笔记本图片页画一笔，或改一格多维表，离开后读盘。
 * note 在主窗测退出和重载。主窗关闭会询问是否常驻，close 用独立窗测真正关窗。
 * 编辑后 exit 和 quit 都要求目标窗口一问一答。exit 用 app.exit 模拟托管引擎退出，跳过卸载事件。
 * quit 不启动内置引擎，要求目标窗口触发 beforeunload，应用触发 will-quit。
 * close 只关独立窗，reload 由主进程直接重载目标窗口。未编辑对照在 exit 后逐字节比对，笔记用初始夹具，其余用启动稳定后的文件。
 * 笔记退出时一起核对文件和问询记录，区分丢字和问询次数不符。
 * 干净的白板和表格问询 0 次。可写笔记和上下滚动的画布在打开时就登记，未编辑也要一问一答。
 * 不覆盖崩溃、强杀、远端并发写或真实引擎停机。
 *
 * 在已构建的 desktop 下排队运行,缺省 0ms、每种一次、并行 4 个。把 <root> 换成工作区根目录。
 * node <root>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="笔记、白板、笔记本和多维表退出保存" --eta=1.5 -- npm run check:unsaved-exit
 * 选子集可在命令后加 -- --kind=note --mode=exit,quit,close,reload --delay=0,300 --repeat=2 --jobs=4
 * --case=edit 或 --case=untouched 只测其中一类。未编辑对照只随 exit 跑,不按延时重复。
 * 白板和表格的 exit 和 quit 要测防抖期内的改动。若延时长到自动保存已结束，问询次数会不符合断言。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { parseArgs } = require('node:util')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const DESK = path.resolve(__dirname, '..')
const files = { board: 'B.excalidraw.md', db: 'T.db', strip: 'N.notebook.md', note: 'Work.md' }
const note = 'Draft'
const lastEdit = 'LASTEDIT'
const pageNames = ['first.excalidraw.md', 'second.excalidraw.md']
const notebook = [
  '---', 'forsion-notebook: 1', 'forsion-notebook-view: vertical', '---', '',
  ...pageNames.map(name => `![[${name}]]`), '',
].join('\n')
const board = (paper = false) => [
  '---', '', 'excalidraw-plugin: parsed', 'tags: [excalidraw]', ...(paper ? ['forsion-paper: A4'] : []), '', '---',
  '# Excalidraw Data', '', '## Text Elements', '%%', '## Drawing', '```json',
  JSON.stringify({ type: 'excalidraw', version: 2, source: 'test', elements: [], appState: {}, files: {} }),
  '```', '%%', '',
].join('\n')
const db = JSON.stringify({
  version: 1, name: 'T',
  columns: [{ id: 'name', name: 'Name', type: 'text' }, { id: 'memo', name: 'Memo', type: 'text' }],
  rows: [{ id: 'r1', cells: { name: 'One', memo: 'abc' } }, { id: 'r2', cells: { name: 'Two', memo: 'def' } }],
  views: [{ id: 'table', name: 'Table', type: 'table' }],
})

function plan() {
  const { values } = parseArgs({ options: {
    kind: { type: 'string', default: 'strip,board,db,note' },
    mode: { type: 'string', default: 'exit,quit,close,reload' },
    case: { type: 'string', default: 'edit,untouched' },
    delay: { type: 'string', default: '0' },
    repeat: { type: 'string', default: '1' },
    jobs: { type: 'string', default: '4' },
  } })
  const select = (key, options) => values[key].split(',').map(value => {
    if (!options.includes(value)) throw new Error(`--${key} 只接受 ${options.join(', ')}`)
    return value
  })
  const number = (s, min) => {
    if (!/^\d+$/.test(s) || +s < min || +s > 2147483647) throw new Error(`需要不小于 ${min} 的整数,收到 ${s}`)
    return Number(s)
  }
  const kinds = select('kind', Object.keys(files))
  const modes = select('mode', ['exit', 'quit', 'close', 'reload'])
  const cases = select('case', ['edit', 'untouched'])
  const delays = values.delay.split(',').map(s => number(s, 0))
  const repeat = number(values.repeat, 1)
  const trials = []
  for (let run = 1; run <= repeat; run++) {
    for (const kind of kinds) {
      if (cases.includes('edit')) {
        for (const mode of modes) for (const delay of delays) trials.push({ kind, mode, delay, run })
      }
      if (cases.includes('untouched') && modes.includes('exit')) {
        trials.push({ kind, mode: 'exit', untouched: true, delay: 0, run })
      }
    }
  }
  if (!trials.length) throw new Error('未编辑对照需要 --mode=exit')
  return { trials, jobs: number(values.jobs, 1) }
}

function fixture(temp, kind) {
  const userData = path.join(temp, 'userdata')
  const vault = path.join(temp, 'Vault')
  fs.mkdirSync(vault)
  for (const dir of [userData, `${userData}-dev`]) {
    fs.mkdirSync(dir)
    for (const name of ['amadeus-config.json', 'amadeus-config.dev.json']) {
      fs.writeFileSync(path.join(dir, name), JSON.stringify({ lastVault: vault, localVault: vault }))
    }
  }
  const file = path.join(vault, files[kind])
  const pages = []
  if (kind === 'strip') {
    const folder = file.replace(/\.md$/, '.fd')
    fs.mkdirSync(folder)
    for (const name of pageNames) {
      const page = path.join(folder, name)
      fs.writeFileSync(page, board(true))
      pages.push(page)
    }
    fs.writeFileSync(file, notebook)
  } else if (kind === 'note') {
    fs.writeFileSync(file, note)
  } else {
    fs.writeFileSync(file, kind === 'board' ? board() : db)
  }
  return { userData, file, pages }
}

async function openDetached(app, main, kind) {
  const view = {
    note: { type: 'amadeus-editor', params: { notePath: files.note } },
    board: { type: 'amadeus-drawing', params: { drawingPath: files.board } },
    db: { type: 'amadeus-db', params: { dbPath: files.db } },
    strip: { type: 'amadeus-notebook', params: { notebookPath: files.strip } },
  }[kind]
  const [win] = await Promise.all([
    app.waitForEvent('window', { timeout: 20000 }),
    main.evaluate(v => window.tangu.openDetached([v]), view),
  ])
  return win
}

// 进程退出后才能验盘。先把问询和回执记到临时文件,连同窗口和请求编号一起核对。
async function watchExit(app, log, mode) {
  await app.evaluate(({ app: a, BrowserWindow, ipcMain }, { file, mode }) => {
    const fs = process.getBuiltinModule('fs')
    const events = { asks: [], replies: [], beforeUnload: [], willQuit: false }
    const record = () => fs.writeFileSync(file, JSON.stringify(events))
    record()
    for (const win of BrowserWindow.getAllWindows()) {
      const wc = win.webContents
      if (mode === 'quit') {
        wc.on('console-message', ({ message }) => {
          if (message !== 'unsaved-exit:beforeunload') return
          events.beforeUnload.push(wc.id)
          record()
        })
      }
      const send = wc.send.bind(wc)
      wc.send = (channel, ...args) => {
        if (channel === 'wsfile:quit-save') {
          events.asks.push([wc.id, args[0]?.requestId])
          record()
        }
        return send(channel, ...args)
      }
    }
    ipcMain.on('wsfile:quit-saved', (event, requestId) => {
      events.replies.push([event.sender.id, requestId])
      record()
    })
    if (mode === 'quit') {
      a.once('will-quit', () => { events.willQuit = true; record() })
      return
    }
    // exit 模式在应用放行退出时跳过 beforeunload。
    a.on('before-quit', event => {
      if (event.defaultPrevented) return
      event.preventDefault()
      setTimeout(() => a.exit(0), 50)
    })
  }, { file: log, mode })
}

async function stroke(win, x, y, step, height) {
  await win.mouse.move(x, y)
  await win.mouse.down()
  for (let i = 1; i <= 10; i++) await win.mouse.move(x + i * step, y + (i % 2) * height)
  await win.mouse.up()
}

async function writeOnSecondPage(win, front, editor) {
  const view = await editor.boundingBox()
  const second = () => front.evaluate(page => {
    const face = page.querySelector('.amx-strip-face[data-strip-page="1"]:not([data-strip-current])')
    const r = face?.getBoundingClientRect()
    return r?.width ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
  })
  await win.mouse.move(view.x + view.width / 2, view.y + view.height / 2)
  for (let i = 0; i < 60; i++) {
    if ((await second())?.y < view.y + view.height * 0.7) break
    await win.mouse.wheel(0, 40)
    await sleep(30)
  }
  await sleep(700) // 停滚后画布才决定是否换页。
  await front.locator('.amx-strip-face[data-strip-page="1"] img').waitFor({ state: 'attached', timeout: 5000 })
  await editor.focus()
  await win.keyboard.press('p')
  await front.locator('.amx-strip-ink[data-on]').waitFor({ state: 'attached', timeout: 5000 })
  assert.equal(await front.getAttribute('data-page'), pageNames[0], '落笔前当前页应是第一页')
  const spot = await second()
  assert(spot, '第二页应是图片页')
  const x = spot.x + spot.width / 2
  const y = spot.y + 60
  assert(x >= view.x && x + 100 < Math.min(view.x + view.width, spot.x + spot.width) &&
    y >= view.y && y + 8 < Math.min(view.y + view.height, spot.y + spot.height), '第二页落笔区域未露出')
  await stroke(win, x, y, 10, 8)
}

// 引擎首次打开会补齐场景字段。最后一次写入后再等过 800ms 的防抖期,未改写的文件也留足启动时间。
async function settleDrawing(file, initial) {
  const start = Date.now()
  let last = initial
  let since = start
  while (Date.now() - start < 8000) {
    const text = fs.readFileSync(file, 'utf8')
    if (text !== last) {
      last = text
      since = Date.now()
    }
    if (Date.now() - since >= (last === initial ? 2500 : 1000)) return
    await sleep(100)
  }
  throw new Error(`${path.basename(file)} 首次保存未结束`)
}

async function prepare(win, kind, untouched, drawing) {
  if (kind === 'note') {
    const paragraph = win.locator('.unified-body .ProseMirror[contenteditable="true"] > p', { hasText: note }).first()
    await paragraph.waitFor({ timeout: 20000 })
    if (untouched) return
    await paragraph.click()
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
    await win.keyboard.type(lastEdit)
    return
  }
  if (kind === 'db') {
    const cell = win.locator('.amx-db-value-display', { hasText: /^abc$/ })
    await cell.waitFor({ timeout: 12000 })
    if (untouched) return
    await sleep(1000)
    await cell.click()
    await sleep(200)
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    await win.keyboard.type('LASTEDIT')
    await win.keyboard.press('Enter')
    return
  }
  const front = kind === 'strip' ? win.locator('.amx-book-page:not([data-under])') : win
  const editor = front.locator('.excalidraw').first()
  const canvas = editor.locator('canvas.interactive').first()
  await canvas.waitFor({ timeout: 20000 })
  if (kind === 'strip') {
    await front.locator('.amx-strip-face').first().waitFor({ state: 'attached', timeout: 10000 })
  }
  await settleDrawing(drawing, board(kind === 'strip'))
  if (untouched) return
  if (kind === 'strip') return writeOnSecondPage(win, front, editor)
  const box = await canvas.boundingBox()
  await editor.focus()
  await win.keyboard.press('p')
  await sleep(200)
  await stroke(win, box.x + box.width / 2 - 80, box.y + box.height / 2, 14, 12)
}

async function withTimeout(work, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}超时`)), ms) })
  try { return await Promise.race([work, timeout]) }
  finally { clearTimeout(timer) }
}

function liveElements(file) {
  const scene = /```json\r?\n([\s\S]*?)\r?\n```/.exec(fs.readFileSync(file, 'utf8'))
  assert(scene, `${path.basename(file)} 没有 Drawing 段`)
  return JSON.parse(scene[1]).elements.filter(e => !e.isDeleted)
}

function checkFiles(file, pages, kind, baseline) {
  if (baseline) {
    for (const [name, bytes] of baseline) {
      assert(fs.readFileSync(name).equals(bytes), `打开未编辑,退出后 ${path.basename(name)} 字节变了`)
    }
  } else if (kind === 'db') {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(data.rows.find(row => row.id === 'r1')?.cells.memo, 'LASTEDIT', '最后一次单元格编辑未保存')
  } else {
    if (kind === 'strip') assert.equal(liveElements(pages[0]).length, 0, '第一页应保持空白')
    const live = liveElements(kind === 'strip' ? pages[1] : file)
    assert.equal(live.length, 1, kind === 'strip' ? '第二页应有一笔' : '白板应有一笔')
    assert.equal(live[0].type, 'freedraw')
  }
}

async function trial({ kind, mode, delay, untouched }) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-exit-'))
  let app, child, exited
  try {
    const { file, pages, userData } = fixture(temp, kind)
    const log = path.join(temp, 'quit.json')
    app = await electron.launch({
      args: [`--user-data-dir=${userData}`, '--lang=zh-CN', DESK], cwd: DESK,
      env: {
        ...process.env, TANGU_HOME: path.join(temp, 'home'), FORSION_WORKSPACE_DIR: path.join(temp, 'workspace'),
        TANGU_BACKEND_URL: 'http://127.0.0.1:1', TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(temp, 'b.sock'),
      },
    })
    child = app.process()
    exited = new Promise(resolve => child.once('exit', (code, signal) => resolve(code ?? signal)))
    const main = await app.firstWindow({ timeout: 30000 })
    await main.waitForSelector('.dv-groupview', { timeout: 20000, state: 'attached' })
    assert(await skipOnboarding(main), '未离开首启引导')
    const win = kind === 'note' && mode !== 'close' ? main : await openDetached(app, main, kind)
    if (win === main) {
      await main.locator('.rb-space[aria-label="笔记"], .rb-space[aria-label="Notes"]').first().click()
      await main.locator('.t2s-srow-title', { hasText: /^Work$/ }).first().click()
    }
    const target = await (await app.browserWindow(win)).evaluate(w => ({ id: w.id, sender: w.webContents.id }))
    if (mode === 'exit' || mode === 'quit') await watchExit(app, log, mode)
    await prepare(win, kind, untouched, pages[0] ?? file)
    if (mode === 'quit') {
      await win.evaluate(() => {
        window.addEventListener('beforeunload', event => {
          if (event.isTrusted) console.info('unsaved-exit:beforeunload')
        }, { once: true })
      })
    }
    const baseline = untouched && kind !== 'note' ? new Map([file, ...pages].map(name => [name, fs.readFileSync(name)])) : null
    if (delay) await sleep(delay)
    if (mode === 'exit' || mode === 'quit') {
      await app.evaluate(({ app: a }) => { setTimeout(() => a.quit(), 0) })
      assert.equal(await withTimeout(exited, 20000, '退出'), 0, '进程异常退出')
    } else {
      await Promise.all([
        win.waitForEvent(mode === 'close' ? 'close' : 'domcontentloaded', { timeout: 20000 }),
        app.evaluate(({ BrowserWindow }, { id, mode }) => {
          const w = BrowserWindow.fromId(id)
          if (mode === 'reload') w.webContents.reload()
          else w.close()
        }, { id: target.id, mode }),
      ])
      await sleep(3500) // 主进程仍在运行,等它处理关窗时已经发出的写入。
    }
    const events = mode === 'exit' || mode === 'quit' ? JSON.parse(fs.readFileSync(log, 'utf8')) : null
    if (kind === 'note') {
      const expected = Buffer.from(untouched ? note : note + lastEdit + '\n')
      const actual = fs.readFileSync(file)
      const differences = []
      if (!actual.equals(expected)) differences.push('笔记字节不符')
      if (events && (events.asks.length !== 1 || events.replies.length !== 1)) differences.push('应有一次问询和一次回执')
      if (differences.length) {
        const detail = { expected: expected.toString(), actual: actual.toString(), asks: events?.asks, replies: events?.replies }
        assert.fail(`${differences.join('，')} ${JSON.stringify(detail)}`)
      }
    } else checkFiles(file, pages, kind, baseline)
    if (events) {
      const { asks, replies, beforeUnload, willQuit } = events
      const count = untouched && kind !== 'strip' && kind !== 'note' ? 0 : 1
      assert.equal(asks.length, count, `问询 ${asks.length} 次,回执 ${replies.length} 次`)
      assert.equal(replies.length, count, `问询 ${asks.length} 次,回执 ${replies.length} 次`)
      if (count) {
        assert.equal(asks[0][0], target.sender)
        assert.ok(asks[0][1], '问询缺少请求编号')
        assert.deepEqual(replies, asks, '回执的窗口或请求编号不符')
      }
      if (mode === 'quit') {
        assert.equal(willQuit, true, '原生退出应触发 will-quit')
        assert.ok(beforeUnload.includes(target.sender), '目标窗口未触发 beforeunload')
      }
    }
  } finally {
    try {
      if (child && child.exitCode === null && child.signalCode === null) {
        void app.close().catch(() => {})
        await withTimeout(exited, 5000, '清场').catch(async () => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
          await withTimeout(exited, 5000, '结束测试进程')
        })
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

async function main() {
  const { trials, jobs } = plan()
  const start = Date.now()
  const queue = trials.values()
  let failures = 0
  async function worker() {
    for (const item of queue) {
      const label = `${item.kind} ${item.mode} ${item.untouched ? 'untouched' : item.delay + 'ms'} #${item.run}`
      try {
        await trial(item)
        console.log('PASS', label)
      } catch (error) {
        failures++
        console.error('FAIL', label, error.message)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, trials.length) }, worker))
  console.log(`${trials.length - failures}/${trials.length} 通过,耗时 ${((Date.now() - start) / 1000).toFixed(1)}s`)
  if (failures) process.exitCode = 1
}

main().catch(error => { console.error(error); process.exitCode = 1 })
