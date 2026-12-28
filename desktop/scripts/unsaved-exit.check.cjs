/**
 * 真 Electron，每例独立库。主窗编辑普通笔记，独立窗画白板、写笔记本图片页或改一格多维表。
 * 编辑后 exit 和 quit 都要求目标窗口一问一答。exit 用 app.exit 模拟托管引擎退出，跳过卸载事件。
 * quit 不启动内置引擎，要求目标窗口触发 beforeunload，应用触发 will-quit。
 * close 只关独立窗（笔记也在独立窗打开），reload 由主进程重载目标窗口。两者离开后读盘核对最后内容。
 * note 的 exit 和 0ms quit 等进程结束后先验文件，再用同一用户数据目录重开。0、300ms exit 要求文件不变，点恢复后正文与退出前一致。
 * 0ms quit 要求在回执前存好草稿，直到 beforeunload 入口文件仍未变。之后原有的异步落盘如果来得及完成，重开必须显示最新正文且不再提示。
 * 其余 quit 用例核对文件已保存。双窗用例在两个独立窗的相同标签号编辑同一篇笔记，核对各自的读写、回执和重开后两份草稿。
 * 未编辑对照要求文件字节不变，1500ms 要求文件已保存，两者重开都不提示。笔记和上下滚动的画布即使没改也会被问一次。
 * 干净的白板和表格问询 0 次，未编辑对照从启动稳定后取基线。
 * 不覆盖崩溃、强杀、远端并发写或真实引擎停机。
 *
 * 在已构建的 desktop 下排队运行，缺省测 strip、board、db，0ms、每种一次、并行 4 个。把 <root> 换成工作区根目录。
 * node <root>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="白板、笔记本和多维表退出保存" --eta=1.5 -- npm run check:unsaved-exit
 * 选子集可在命令后加 -- --kind=board,db,strip --mode=exit,close --delay=0,300 --repeat=2 --jobs=4
 * 只验笔记加 -- --kind=note。默认串行，避免其他窗口抢焦点触发失焦保存。笔记编辑后 exit 只接受 0、300、1500ms，默认全跑。其余模式默认跑 0ms。
 * --case=edit 或 --case=untouched 只测其中一类。--kind=note --case=race 测独立双窗，--case=mini 测复制的两扇卡片。未编辑和双窗只随 exit 跑，不按延时重复。
 * 白板、笔记本和多维表的 exit 和 quit 要在防抖期内测，自动保存后问询次数会变。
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
const noteText = 'Draft'
const noteInput = ' LASTEDIT'
const noteLatest = noteText + noteInput
const notePage = `[data-unified-path="${files.note}"]`
const noteBody = `${notePage} ~ .unified-body .ProseMirror[contenteditable="true"]:visible`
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
    kind: { type: 'string', default: 'strip,board,db' },
    mode: { type: 'string', default: 'exit,quit,close,reload' },
    case: { type: 'string', default: 'edit,untouched,race,mini' },
    delay: { type: 'string' },
    repeat: { type: 'string', default: '1' },
    jobs: { type: 'string' },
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
  const cases = select('case', ['edit', 'untouched', 'race', 'mini'])
  const delays = (values.delay ?? '0').split(',').map(s => number(s, 0))
  const repeat = number(values.repeat, 1)
  const trials = []
  for (let run = 1; run <= repeat; run++) {
    for (const kind of kinds) {
      if (cases.includes('edit')) {
        for (const mode of modes) {
          const noteExit = kind === 'note' && mode === 'exit'
          const allowed = [0, 300, 1500]
          if (noteExit && delays.some(delay => !allowed.includes(delay))) throw new Error('note exit 的 --delay 只接受 0、300、1500')
          const times = noteExit && values.delay == null ? allowed : delays
          for (const delay of times) trials.push({ kind, mode, delay, run })
        }
      }
      if (cases.includes('untouched') && modes.includes('exit')) {
        trials.push({ kind, mode: 'exit', untouched: true, delay: 0, run })
      }
      if (kind === 'note' && cases.includes('race') && modes.includes('exit')) {
        trials.push({ kind, mode: 'exit', race: true, delay: 0, run })
      }
      if (kind === 'note' && cases.includes('mini') && modes.includes('exit')) {
        trials.push({ kind, mode: 'exit', race: true, mini: true, delay: 0, run })
      }
    }
  }
  if (!trials.length) throw new Error('未编辑对照需要 --mode=exit，双窗需要 --kind=note --mode=exit')
  return { trials, jobs: number(values.jobs ?? (kinds.includes('note') ? '1' : '4'), 1) }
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
    fs.writeFileSync(file, noteText + '\n')
  } else {
    fs.writeFileSync(file, kind === 'board' ? board() : db)
  }
  return { userData, file, pages }
}

async function openNoteMini(app, main) {
  const [win] = await Promise.all([
    app.waitForEvent('window', { timeout: 20000 }),
    main.evaluate(notePath => window.tangu.openMini({ spaceId: 'amadeus', params: { notePath }, duplicate: true }), files.note),
  ])
  return win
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
async function watchExit(app, log, mode, note, probeFile) {
  await app.evaluate(({ app: a, BrowserWindow, ipcMain }, { file, mode, note, probeFile }) => {
    const fs = process.getBuiltinModule('fs')
    const events = { asks: [], replies: [], beforeUnload: [], willQuit: false, trace: [] }
    const record = () => fs.writeFileSync(file, JSON.stringify(events))
    record()
    for (const win of BrowserWindow.getAllWindows()) {
      const wc = win.webContents
      if (mode === 'quit' || note) {
        wc.on('console-message', ({ message }) => {
          const prefix = 'unsaved-exit:draft:'
          if (message.startsWith(prefix)) events.trace.push([wc.id, ...JSON.parse(message.slice(prefix.length))])
          if (message !== 'unsaved-exit:beforeunload') return
          if (probeFile) events.trace.push([wc.id, 'beforeunload', fs.readFileSync(probeFile, 'hex')])
          events.beforeUnload.push(wc.id)
          record()
        })
      }
      const send = wc.send.bind(wc)
      wc.send = (channel, ...args) => {
        if (channel === 'wsfile:quit-save') {
          events.trace.push([wc.id, 'ask'])
          events.asks.push([wc.id, args[0]?.requestId])
          record()
        }
        return send(channel, ...args)
      }
    }
    ipcMain.on('wsfile:quit-saved', (event, requestId) => {
      events.trace.push([event.sender.id, 'reply', probeFile ? fs.readFileSync(probeFile, 'hex') : null])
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
      // 笔记要验证回执后立即退出，不能额外留时间让 localStorage 落盘。
      if (note) queueMicrotask(() => a.exit(0))
      else setTimeout(() => a.exit(0), 50)
    })
  }, { file: log, mode, note, probeFile })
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
    const editor = win.locator(noteBody)
    await editor.waitFor({ timeout: 20000 })
    assert.equal(await editor.textContent(), noteText, '未打开夹具笔记')
    if (untouched) return
    await editor.locator('p').first().click()
    await win.keyboard.press('End')
    await win.keyboard.insertText(noteInput)
    assert.equal(await editor.textContent(), noteLatest, '最后一次输入未进入正文')
    return
  }
  if (kind === 'db') {
    const cell = win.locator('.amx-db-value-display', { hasText: /^abc$/ })
    await cell.waitFor({ timeout: 12000 })
    if (untouched) return
    await sleep(1000)
    await cell.dblclick()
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

async function checkReopenedNote(win, expected, recover) {
  const editor = win.locator(noteBody)
  await editor.waitFor({ timeout: 20000 })
  assert.equal(await editor.textContent(), expected, '重开后应先显示文件正文')
  const draft = win.locator(`${notePage} [data-save="draft"]`)
  assert.equal(await draft.count(), recover ? 1 : 0, recover ? '重开后没有恢复提示' : '重开后出现过时草稿')
  if (!recover) return
  await draft.locator('button.primary').click()
  await editor.filter({ hasText: noteLatest }).waitFor()
  assert.equal(await editor.textContent(), noteLatest, '恢复后的正文和退出前不同')
}

function watchNoteDraft(file) {
  for (const method of ['getItem', 'setItem', 'removeItem']) {
    const original = Storage.prototype[method]
    Storage.prototype[method] = function (key, ...args) {
      const result = original.call(this, key, ...args)
      if (this === localStorage && key.startsWith('amadeus.unsavedDraft:') && key.split('\0')[0].endsWith(':' + file)) {
        console.info('unsaved-exit:draft:' + JSON.stringify([method, key, method === 'getItem' ? result : args[0]]))
      }
      return result
    }
  }
}

async function prepareNoteRace(app, windows) {
  await Promise.all(windows.map(win => prepare(win, 'note', true)))
  return Promise.all(windows.map(async (win, i) => {
    const id = await (await app.browserWindow(win)).evaluate(w => w.webContents.id)
    const input = i ? ' SECOND' : ' FIRST'
    const editor = win.locator(noteBody)
    await win.evaluate(watchNoteDraft, files.note)
    await editor.evaluate((node, input) => {
      window.addEventListener('beforeunload', () => console.info('unsaved-exit:beforeunload'), { once: true })
      // 让两个编辑器各自接收正文变化。切换窗口焦点会提前触发失焦保存。
      const paragraph = node.querySelector('p')
      paragraph.firstChild.appendData(input)
      paragraph.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: input }))
    }, input)
    assert.equal(await editor.textContent(), noteText + input)
    const [owner, kind] = await win.evaluate(() => ['id', 'window'].map(key => new URLSearchParams(location.search).get(key)))
    return { id, owner, kind, text: noteText + input + '\n' }
  }))
}

function checkNoteRace({ asks, replies, trace, beforeUnload }, editors) {
  console.log('note exit', trace.map(([id, op, , raw]) => id + '/' + op + (op === 'getItem' ? raw == null ? '(空)' : '(占用)' : '')).join(' → '))
  const reads = trace.filter(([, op]) => op === 'getItem')
  const writes = trace.filter(([, op]) => op === 'setItem')
  assert.equal(asks.length, 2)
  assert.equal(replies.length, 2)
  assert.ok(asks[0][1] && asks[0][1] === asks[1][1])
  assert.equal(reads.length, 2, '两个窗口都应读取草稿')
  assert.equal(writes.length, 2, '两个窗口都应保存各自的草稿')
  assert.notEqual(writes[0][2], writes[1][2])
  const [file, , , leaf] = writes[0][2].split('\0')
  assert.ok(file)
  return editors.map(({ id, owner, kind, text }) => {
    assert.ok(!beforeUnload.includes(id))
    assert.ok(asks.some(([sender]) => sender === id))
    assert.ok(replies.some(([sender, request]) => sender === id && request === asks[0][1]))
    const ops = trace.filter(([sender]) => sender === id).map(([, op]) => op)
    assert.deepEqual(ops, ['ask', 'getItem', 'setItem', 'reply'])
    const [, , key, raw] = writes.find(([sender]) => sender === id)
    assert.ok(owner)
    assert.deepEqual(key.split('\0'), [file, kind, owner, leaf])
    assert.deepEqual(reads.find(([sender]) => sender === id).slice(2), [key, null])
    assert.equal(JSON.parse(raw).text, text)
    return { key, raw }
  })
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

async function trial({ kind, mode, delay, untouched, race, mini }) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-exit-'))
  let app, child, exited
  try {
    const { file, pages, userData } = fixture(temp, kind)
    const log = path.join(temp, 'quit.json')
    const mainNote = kind === 'note' && mode !== 'close' && !race
    const launch = async (reopen = false) => {
      app = await electron.launch({
        args: [`--user-data-dir=${userData}`, '--lang=zh-CN', DESK, ...(mainNote ? [file] : [])], cwd: DESK,
        env: {
          ...process.env, TANGU_HOME: path.join(temp, 'home'), FORSION_WORKSPACE_DIR: path.join(temp, 'workspace'),
          TANGU_BACKEND_URL: 'http://127.0.0.1:1', TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(temp, 'b.sock'),
        },
      })
      child = app.process()
      exited = new Promise(resolve => child.once('exit', (code, signal) => resolve(code ?? signal)))
      // A restored card can load before the main window.
      await app.firstWindow({ timeout: 30000 })
      let main
      for (let i = 0; i < 200 && !main; i++) {
        main = app.windows().find(w => !w.isClosed() && w.url().includes('index.html') && !w.url().includes('window='))
        if (!main) await sleep(50)
      }
      assert.ok(main, '未找到主窗口')
      await main.waitForSelector('.dv-groupview', { timeout: 20000, state: 'attached' })
      assert(await skipOnboarding(main, reopen ? 1000 : undefined), '未离开首启引导')
      return main
    }
    const main = await launch()
    const open = () => mini ? openNoteMini(app, main) : openDetached(app, main, kind)
    const win = mainNote ? main : await open()
    const peer = race && await open()
    const target = await (await app.browserWindow(win)).evaluate(w => ({ id: w.id, sender: w.webContents.id }))
    const nativeNote = mainNote && mode === 'quit' && delay === 0 && !untouched
    if (mode === 'exit' || mode === 'quit') await watchExit(app, log, mode, mainNote || race, nativeNote ? file : null)
    if (nativeNote) await win.evaluate(watchNoteDraft, files.note)
    const editors = race && await prepareNoteRace(app, [win, peer])
    if (!race) await prepare(win, kind, untouched, pages[0] ?? file)
    if (mode === 'quit' || (mainNote && mode === 'exit')) {
      await win.evaluate(() => {
        window.addEventListener('beforeunload', event => {
          if (event.isTrusted) console.info('unsaved-exit:beforeunload')
        }, { once: true, capture: true })
      })
    }
    const baseline = untouched && kind !== 'note' ? new Map([file, ...pages].map(name => [name, fs.readFileSync(name)])) : null
    if (delay) await sleep(delay)
    if (mainNote && mode === 'exit' && delay === 1500) {
      assert.equal(fs.readFileSync(file, 'utf8'), noteLatest + '\n', '退出前自动保存未完成')
    }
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
    if (race) {
      const records = checkNoteRace(JSON.parse(fs.readFileSync(log, 'utf8')), editors)
      assert.deepEqual(fs.readFileSync(file), Buffer.from(noteText + '\n'), '双窗退出时笔记文件变了')
      const reopened = await launch(true)
      for (const { key, raw } of records) {
        assert.equal(await reopened.evaluate(k => localStorage.getItem(k), key), raw, '重开后草稿与退出前不同')
      }
      if (mini) {
        for (const { owner } of editors) {
          let card
          for (let i = 0; i < 200 && !card; i++) {
            card = app.windows().find(w => !w.isClosed() && w.url().includes('window=mini') && new URL(w.url()).searchParams.get('id') === owner)
            if (!card) await sleep(50)
          }
          assert.ok(card, '重开的 Mini 没有沿用原草稿标识')
          await card.locator(`${notePage} [data-save="draft"] .primary`).waitFor({ timeout: 20000 })
          assert.equal(await card.locator(noteBody).textContent(), noteText, '未确认恢复前正文应当仍是盘上版本')
          if (process.env.OUT && owner === editors[0].owner) {
            fs.mkdirSync(process.env.OUT, { recursive: true })
            await card.screenshot({ path: path.join(process.env.OUT, 'note-mini-draft.png') })
          }
        }
      }
      return
    }
    if (kind === 'note') {
      const bytes = fs.readFileSync(file)
      let recover = !untouched && mode === 'exit' && (delay === 0 || delay === 300)
      if (nativeNote) {
        const { trace } = JSON.parse(fs.readFileSync(log, 'utf8'))
        const own = trace.filter(([sender]) => sender === target.sender)
        const at = own.findIndex(([, op]) => op === 'ask')
        console.log('quit', own.map(([, op]) => op).join(' → '))
        const handshake = [...own.slice(at, at + 4), ...own.slice(at + 4).filter(([, op]) => op === 'beforeunload')]
        assert.deepEqual(handshake.map(([, op]) => op), ['ask', 'getItem', 'setItem', 'reply', 'beforeunload'])
        assert.equal(JSON.parse(handshake[2][3]).text, noteLatest + '\n', '退出回执前草稿内容不符')
        for (const [, op, hex] of handshake.slice(3)) {
          assert.equal(hex, Buffer.from(noteText + '\n').toString('hex'), op + ' 时文件内容已变')
        }
        recover = bytes.equals(Buffer.from(noteText + '\n'))
        console.log(recover ? 'quit: 从草稿恢复' : 'quit: 核对卸载后的完整落盘')
      }
      const expected = untouched || recover ? noteText : noteLatest
      assert.deepEqual(bytes, Buffer.from(expected + '\n'), '离开后笔记文件内容不符')
      if (mode === 'exit' || nativeNote) await checkReopenedNote(await launch(true), expected, recover)
    }
    if (mode === 'exit' || mode === 'quit') {
      const { asks, replies, beforeUnload, willQuit } = JSON.parse(fs.readFileSync(log, 'utf8'))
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
      } else if (mainNote) {
        assert.ok(!beforeUnload.includes(target.sender), 'exit 不应触发 beforeunload')
      }
    }
    if (kind !== 'note') checkFiles(file, pages, kind, baseline)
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
      const label = `${item.kind} ${item.mode} ${item.mini ? 'mini' : item.race ? 'race' : item.untouched ? 'untouched' : item.delay + 'ms'} #${item.run}`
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
