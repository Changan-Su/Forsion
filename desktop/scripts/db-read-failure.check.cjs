/**
 * 多维表读失败时的保存、恢复和退出。每例使用单独的 Electron 进程和临时库。
 * 在已构建的 desktop 下运行 npm run check:db-read-failure
 * 可选 -- --case=retry,quit,control --mode=exit,quit --jobs=4 --repeat=1
 * exit 模式由脚本在应用放行退出后调用 app.exit(0)，模拟跳过卸载事件的收尾。
 * quit 走原生退出。需要支持 chmod 的非 root 环境。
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
const name = 'T.db'
const db = {
  version: 1, name: 'T',
  columns: [{ id: 'name', name: 'Name', type: 'text' }, { id: 'memo', name: 'Memo', type: 'text' }],
  rows: [{ id: 'r1', cells: { name: 'One', memo: 'abc' } }, { id: 'r2', cells: { name: 'Two', memo: 'def' } }],
  views: [{ id: 'table', name: 'Table', type: 'table' }],
}
const external = JSON.stringify({ ...db, rows: [...db.rows, { id: 'external', cells: { name: 'Three', memo: 'extra' } }] })
const barSelector = '.db-savebar[data-save="failed"]'

function plan() {
  const { values } = parseArgs({ options: {
    case: { type: 'string', default: 'retry,quit,control' },
    mode: { type: 'string', default: 'exit,quit' },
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
  const cases = select('case', ['retry', 'quit', 'control'])
  const modes = select('mode', ['exit', 'quit'])
  const trials = []
  const repeat = number(values.repeat, 1)
  for (let run = 1; run <= repeat; run++) {
    for (const kind of cases) {
      for (const mode of kind === 'quit' ? modes : [null]) trials.push({ kind, mode, run })
    }
  }
  return { trials, jobs: number(values.jobs, 1) }
}

function fixture(temp) {
  const userData = path.join(temp, 'userdata')
  const vault = path.join(temp, 'Vault')
  fs.mkdirSync(vault)
  for (const dir of [userData, `${userData}-dev`]) {
    fs.mkdirSync(dir)
    for (const name of ['amadeus-config.json', 'amadeus-config.dev.json']) {
      fs.writeFileSync(path.join(dir, name), JSON.stringify({ lastVault: vault, localVault: vault }))
    }
  }
  const file = path.join(vault, name)
  fs.writeFileSync(file, JSON.stringify(db))
  return { userData, file }
}

async function openDetached(app) {
  const main = await app.firstWindow({ timeout: 30000 })
  await main.waitForSelector('.dv-groupview', { timeout: 20000, state: 'attached' })
  assert(await skipOnboarding(main), '未离开首启引导')
  const view = { type: 'amadeus-db', params: { dbPath: name } }
  const [win] = await Promise.all([
    app.waitForEvent('window', { timeout: 20000 }),
    main.evaluate(v => window.tangu.openDetached([v]), view),
  ])
  const target = await (await app.browserWindow(win)).evaluate(w => ({ id: w.id, sender: w.webContents.id }))
  return { win, target }
}

// 进程退出后才能验盘。把问询、回执和目标窗口的保存记录留在临时文件里。
async function watchSave(app, log, mode, target) {
  await app.evaluate(({ app: a, BrowserWindow, ipcMain }, { file, mode, sender, table }) => {
    const fs = process.getBuiltinModule('fs')
    const events = {
      asks: [], replies: [], beforeUnload: [], willQuit: false, editorCounts: [],
      writes: 0, writesAtAsk: null, writesAtReply: null, firstFailureAt: null,
    }
    const record = () => fs.writeFileSync(file, JSON.stringify(events))
    record()
    // Electron 的 invoke 不触发 ipcMain.on。依赖私有的处理函数表，只在本例的主进程里包装已注册的写口。
    const handlers = ipcMain._invokeHandlers
    const channel = 'db:write-cas'
    const invoke = handlers?.get?.(channel)
    if (typeof invoke !== 'function') throw new Error('无法从 ipcMain._invokeHandlers 观测 db:write-cas')
    handlers.set(channel, async (event, ...args) => {
      if (event.sender.id !== sender || args[0] !== table) return invoke(event, ...args)
      events.writes++
      if (mode) record()
      const result = await invoke(event, ...args)
      if (result?.ok === false && events.firstFailureAt === null) {
        events.firstFailureAt = Date.now()
        record()
      }
      return result
    })
    if (!mode) return
    ipcMain.on('wsfile:open-editors', (event, count) => {
      if (event.sender.id !== sender) return
      events.editorCounts.push(count)
      record()
    })
    for (const win of BrowserWindow.getAllWindows()) {
      const wc = win.webContents
      if (mode === 'quit') {
        wc.on('console-message', ({ message }) => {
          if (message !== 'db-read-failure:beforeunload') return
          events.beforeUnload.push(wc.id)
          record()
        })
      }
      const send = wc.send.bind(wc)
      wc.send = (channel, ...args) => {
        if (channel === 'wsfile:quit-save') {
          events.asks.push([wc.id, args[0]?.requestId])
          if (wc.id === sender) events.writesAtAsk = events.writes
          record()
        }
        return send(channel, ...args)
      }
    }
    ipcMain.on('wsfile:quit-saved', (event, requestId) => {
      events.replies.push([event.sender.id, requestId])
      if (event.sender.id === sender) events.writesAtReply = events.writes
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
  }, { file: log, mode, sender: target.sender, table: name })
}

async function withTimeout(work, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}超时`)), ms) })
  try { return await Promise.race([work, timeout]) }
  finally { clearTimeout(timer) }
}

function snapshot(file) {
  const rows = JSON.parse(fs.readFileSync(file, 'utf8')).rows
  return { ids: rows.map(r => r.id), memo: rows.find(r => r.id === 'r1')?.cells.memo }
}

function replaceFile(temp, file, block) {
  const next = path.join(temp, 'next.db')
  fs.writeFileSync(next, external)
  fs.renameSync(next, file)
  if (!block) return
  fs.chmodSync(file, 0)
  try { fs.readFileSync(file) } catch (error) {
    if (error.code === 'EACCES' || error.code === 'EPERM') return
    throw new Error(`chmod 000 后读取失败，预期 EACCES 或 EPERM，实际为 ${error.code ?? error.message}`)
  }
  throw new Error('此环境跑不了，chmod 000 后仍可读取文件')
}

async function edit(win, temp, file, kind) {
  const cell = win.locator('[data-row="r1"] [data-db-cell="memo"]')
  const display = cell.locator('.amx-db-value-display', { hasText: /^abc$/ })
  await display.waitFor({ timeout: 12000 })
  await sleep(1000)
  // 记录短暂出现又移除的提示，不能只在最后查看 DOM。
  await win.evaluate(selector => {
    window.dbSaveBarAt = document.querySelector(selector) ? Date.now() : null
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))) window.dbSaveBarAt ??= Date.now()
      }
    }).observe(document.body, { childList: true, subtree: true })
  }, barSelector)
  await display.dblclick({ timeout: 5000 })
  const input = cell.locator('.amx-db-input')
  await input.waitFor({ timeout: 5000 })
  replaceFile(temp, file, kind !== 'control')
  await input.fill('LASTEDIT')
  await input.press('Enter')
}

async function checkQuit(app, exited, log, target, mode, file) {
  const start = Date.now()
  await app.evaluate(({ app: a }) => { setTimeout(() => a.quit(), 0) })
  assert.equal(await withTimeout(exited, 5000, '退出'), 0, '进程异常退出')
  assert.ok(Date.now() - start < 5000, '退出达到 5 秒上限')
  const { asks, replies, beforeUnload, willQuit, writesAtAsk, writesAtReply, editorCounts } = JSON.parse(fs.readFileSync(log, 'utf8'))
  assert.equal(asks.length, 1, '退出应问询一次')
  assert.equal(asks[0][0], target.sender)
  assert.ok(asks[0][1], '问询缺少请求编号')
  assert.deepEqual(replies, asks, '回执的窗口或请求编号不符')
  assert.ok(writesAtAsk !== null && writesAtReply > writesAtAsk,
    `目标窗口从问询到回执之间未尝试保存，写入次数 ${writesAtAsk} → ${writesAtReply}`)
  assert.ok(editorCounts.length && editorCounts.every(n => Number.isInteger(n) && n > 0),
    `目标窗口从编辑到退出应始终报告有未保存内容，实际计数 ${JSON.stringify(editorCounts)}`)
  if (mode === 'quit') {
    assert.equal(willQuit, true, '原生退出应触发 will-quit')
    assert.ok(beforeUnload.includes(target.sender), '目标窗口未触发 beforeunload')
  }
  fs.chmodSync(file, 0o644)
  assert.equal(fs.readFileSync(file, 'utf8'), external, '退出覆盖了外部版本')
}

async function checkSave(win, file, kind, log) {
  const bar = win.locator(barSelector)
  if (kind === 'retry') {
    await bar.waitFor({ state: 'visible', timeout: 10000 })
    // 独立窗没有 NotificationHost，保存提示条由表格本身渲染。
    assert.equal(await bar.count(), 1, '保存失败提示条应只有一条')
    const { firstFailureAt } = JSON.parse(fs.readFileSync(log, 'utf8'))
    const appearedAt = await win.evaluate(() => window.dbSaveBarAt)
    assert.ok(firstFailureAt && appearedAt, '缺少首次保存失败或提示条首次出现的时间')
    assert.ok(appearedAt - firstFailureAt >= 2750, `保存提示过早，首次失败后 ${appearedAt - firstFailureAt}ms 就出现了`)
    assert.equal(fs.statSync(file).mode & 0o777, 0, '读不到时文件已被替换')
    fs.chmodSync(file, 0o644)
    assert.ok(snapshot(file).ids.includes('external'), '外部行已被覆盖')
    await bar.waitFor({ state: 'detached', timeout: 12000 })
    await win.locator('[data-row="external"] [data-db-cell="name"] .amx-db-value-display', { hasText: /^Three$/ }).waitFor({ state: 'visible' })
    await win.locator('[data-row="r1"] [data-db-cell="memo"] .amx-db-value-display', { hasText: /^LASTEDIT$/ }).waitFor({ state: 'visible' })
    assert.equal(await bar.count(), 0, '保存恢复后提示条仍在')
  } else {
    await sleep(4000) // 覆盖 500ms 防抖和三秒提示窗口。
    assert.equal(await win.evaluate(() => window.dbSaveBarAt), null, '正常保存期间出现了失败提示')
  }
  assert.deepEqual(snapshot(file), { ids: ['r1', 'r2', 'external'], memo: 'LASTEDIT' })
}

async function trial({ kind, mode }) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'db-read-failure-'))
  let app, child, exited, file
  try {
    const setup = fixture(temp)
    file = setup.file
    const userData = setup.userData
    const log = path.join(temp, 'save.json')
    app = await electron.launch({
      args: [`--user-data-dir=${userData}`, '--lang=zh-CN', DESK], cwd: DESK,
      env: {
        ...process.env, TANGU_HOME: path.join(temp, 'home'), FORSION_WORKSPACE_DIR: path.join(temp, 'workspace'),
        TANGU_BACKEND_URL: 'http://127.0.0.1:1', TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(temp, 'b.sock'),
      },
    })
    child = app.process()
    exited = new Promise(resolve => child.once('exit', (code, signal) => resolve(code ?? signal)))
    const { win, target } = await openDetached(app)
    win.setDefaultTimeout(5000)
    if (kind !== 'control') await watchSave(app, log, mode, target)
    if (mode === 'quit') {
      await win.evaluate(() => {
        window.addEventListener('beforeunload', event => {
          if (event.isTrusted) console.info('db-read-failure:beforeunload')
        }, { once: true })
      })
    }
    await edit(win, temp, file, kind)
    if (mode) await checkQuit(app, exited, log, target, mode, file)
    else await checkSave(win, file, kind, log)
  } catch (error) {
    if (file && fs.existsSync(file)) {
      try {
        fs.chmodSync(file, 0o644)
        const { ids, memo } = snapshot(file)
        error.message += `，盘上行 id=${JSON.stringify(ids)}，r1.memo=${JSON.stringify(memo)}`
      } catch (e) { error.message += `，无法读取盘上内容 ${e.message}` }
    }
    throw error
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
      if (file && fs.existsSync(file)) fs.chmodSync(file, 0o644)
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

async function main() {
  if (process.platform === 'win32' || process.getuid?.() === 0) {
    throw new Error('此环境跑不了，需要支持 chmod 000 的非 root 环境')
  }
  const { trials, jobs } = plan()
  const start = Date.now()
  const queue = trials.values()
  let failures = 0
  async function worker() {
    for (const item of queue) {
      const label = [item.kind, item.mode, `#${item.run}`].filter(Boolean).join(' ')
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
