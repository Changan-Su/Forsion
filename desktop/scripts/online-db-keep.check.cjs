/** 在已构建的 desktop 下运行 npm run check:online-db-keep，可加 -- --case=expired,unauthorized,other-account,control。
 * 每例重启一次，两个进程只通过同一用户目录和假云端文件交接。 */
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { parseArgs } = require('node:util')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const DESK = path.resolve(__dirname, '..')
const cases = ['expired', 'unauthorized', 'other-account', 'control']
const origin = 'http://127.0.0.1:1'
const table = {
  version: 1, name: 'T', tableId: 'table-1',
  columns: [{ id: 'name', name: 'Name', type: 'text' }, { id: 'memo', name: 'Memo', type: 'text' }],
  rows: [{ id: 'r1', cells: { name: 'One', memo: 'abc' } }],
  views: [{ id: 'table', name: 'Table', type: 'table' }],
}
const message = /还没存到在线库|留在这台设备|还没存上|先别关 Forsion|另一个账号还有多维表/
const memo = '[data-row="r1"] [data-db-cell="memo"]'
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const put = (file, data) => fs.writeFileSync(file, JSON.stringify(data))

async function withTimeout(work, ms, label) {
  let timer
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + '超时')), ms)
    })])
  } finally { clearTimeout(timer) }
}

function fixture(temp) {
  const userData = path.join(temp, 'userdata')
  const vault = path.join(temp, 'local')
  const home = path.join(temp, 'home')
  for (const dir of [home, vault, userData, userData + '-dev']) fs.mkdirSync(dir)
  for (const dir of [userData, userData + '-dev']) {
    for (const file of ['amadeus-config.json', 'amadeus-config.dev.json']) {
      put(path.join(dir, file), { lastVault: vault, localVault: vault })
    }
  }
  const files = { a: path.join(temp, 'a.db'), b: path.join(temp, 'b.db') }
  put(files.a, table)
  put(files.b, { ...table, rows: [{ id: 'r1', cells: { name: 'One', memo: 'untouched' } }] })
  return { temp, home, userData, files, log: path.join(temp, 'replies.json') }
}

function account(f, id) {
  const userId = 'db-fixture-' + id
  const token = 'header.' + Buffer.from(JSON.stringify({ userId })).toString('base64url') + '.signature'
  put(path.join(f.home, 'auth.json'), { token, cloudUrl: origin })
  const accountId = origin + '::' + userId
  return { id, accountId, namespace: createHash('sha256').update(accountId).digest('hex'), file: f.files[id] }
}

// 保留真实的在线库挂载、写入和退出流程。只替换云端答复，版本号随每次成功写入递增。
async function installCloud(app, f, identity) {
  await app.evaluate(({ ipcMain, BrowserWindow }, { identity, log }) => {
    const fs = process.getBuiltinModule('fs')
    const library = { id: 'cloud-test', vaultId: 'cloud-test', kind: 'own', prefix: 'Amadeus/', name: 'Test', files: 1, bytes: 500, devices: [] }
    const state = globalThis.__dbCloud = { identity, capable: false, fault: '', seq: 1, puts: 0, failures: 0 }
    const opens = new Map()
    const setChannel = 'amadeus:active-vault:set'
    const setActive = ipcMain._invokeHandlers.get(setChannel)
    ipcMain._invokeHandlers.set(setChannel, async (event, ref, id) => {
      try {
        const result = await setActive(event, ref, id)
        opens.get(id)?.({ ok: true })
        return result
      } catch (err) {
        opens.get(id)?.({ ok: false, error: 'switch_failed' })
        throw err
      }
    })
    ipcMain.on('amadeus:online-capable', () => { state.capable = true })
    const generation = () => 'fixture.' + state.identity.id
    const handlers = {
      'auth:status': () => ({ loggedIn: true, accountId: state.identity.id, cloudUrl: 'http://127.0.0.1:1', username: 'fixture' }),
      'vaultsync:get': () => ({ ok: true, value: {
        version: 2, mode: 'full', onlineCapable: state.capable, bindings: [], localVaults: [], cloudVaults: null,
        device: { id: 'test', name: 'Test' }, cadence: { kind: 'manual' }, serverCaps: { vaults: true }, takeover: [], recoveryCount: 0,
      } }),
      'vaultsync:status': () => ({ ok: true, value: { mode: 'full', bindings: [] } }),
      'vaultsync:libraries': () => ({ ok: true, value: { list: { libraries: [library] }, fetchedAt: Date.now(), stale: false } }),
      'vaultsync:openOnline': (event, { libraryId }) => {
        const target = BrowserWindow.fromWebContents(event.sender)
        if (!target || !state.capable || libraryId !== library.id) return { ok: false, error: 'renderer_unsupported' }
        const requestId = 'fixture-open-' + Math.random()
        return new Promise(resolve => {
          const timeout = setTimeout(() => { opens.delete(requestId); resolve({ ok: false, error: 'switch_timeout' }) }, 8000)
          opens.set(requestId, value => { clearTimeout(timeout); opens.delete(requestId); resolve(value) })
          target.webContents.send('amadeus:open-online', { requestId, ref: {
            kind: 'online', account: state.identity.namespace, vaultId: library.vaultId, libraryId, prefix: library.prefix, name: library.name,
          } })
        })
      },
      'cloudvault:fetch': (_event, method, url, init) => {
        const reply = (status, json, error) => ({ status, json, error, headers: {}, accountGeneration: generation() })
        if (init.accountGeneration && init.accountGeneration !== generation()) return reply(409, null, 'account_changed')
        if (url === '/amadeus/libraries') return reply(200, { libraries: [library] })
        const content = fs.readFileSync(state.identity.file, 'utf8')
        const file = { id: 'file-1', kind: 'db', path: 'T.db', seq: state.seq, size: Buffer.byteLength(content), hash: 'v' + state.seq }
        if (url.endsWith('/tree')) return reply(200, { pages: [], files: [file], entries: [file], folders: [], seq: state.seq })
        if (!url.endsWith('/file')) return reply(404, null)
        if (method === 'GET' && init.query?.path === file.path) return reply(200, { ...file, content })
        if (method !== 'PUT' || init.json?.path !== file.path) return reply(404, null)
        state.puts++
        if (state.fault) {
          state.failures++
          return state.fault === 'unauthorized' ? reply(401, { code: 'UNAUTHORIZED' }) : reply(409, null, 'account_changed')
        }
        if (init.json.baseSeq !== state.seq) return reply(409, { code: 'CONFLICT', seq: state.seq })
        fs.writeFileSync(state.identity.file, init.json.content)
        state.seq++
        return reply(200, { seq: state.seq, hash: 'v' + state.seq })
      },
      // 预加载脚本要五个代发通道都在，才认为这台设备能在线开库。
      'cloudvault:upload': () => ({ status: 404, json: null, headers: {}, accountGeneration: generation() }),
      'cloudvault:asset-url': () => ({ ok: false, error: 'not_found', accountGeneration: generation() }),
      'cloudvault:events:open': () => ({ ok: true, subscriptionId: 'fixture-sub', state: 'open', accountGeneration: generation() }),
      'cloudvault:events:close': () => ({ ok: true }),
    }
    ipcMain.removeAllListeners('cloud:present')
    ipcMain.on('cloud:present', event => { event.returnValue = Object.keys(handlers) })
    for (const [channel, handler] of Object.entries(handlers)) {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, handler)
    }
    // 只记主窗回执，防止退出超时被当成保存成功。
    ipcMain.on('wsfile:quit-saved', event => {
      if (!new URL(event.sender.getURL()).searchParams.has('window')) fs.writeFileSync(log, 'true')
    })
  }, { identity, log: f.log })
}

async function openOnline(win, restored = false) {
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('.amx-tree .t2s-scroll', { timeout: 30000 })
  // waitForFunction 不等异步判断，自己轮询。
  for (let n = 0; ; n++) {
    if (await win.evaluate(async () => (await window.tangu.cloudInvoke('vaultsync:get'))?.value?.onlineCapable)) break
    assert(n < 100, '主窗没有报告支持在线库')
    await sleep(100)
  }
  // 重新启动时宿主会按上次的选择自己挂在线库。先等它挂好，再开一次会撞上它。
  const mounted = await win.locator('[data-online-vault-notice]').first()
    .waitFor({ state: 'attached', timeout: restored ? 8000 : 500 }).then(() => true, () => false)
  if (!mounted) {
    const reply = await win.evaluate(() => window.tangu.cloudInvoke('vaultsync:openOnline', { libraryId: 'cloud-test' }))
    assert.equal(reply?.ok, true, '在线库未打开 ' + JSON.stringify(reply))
  }
  await win.locator('.amx-tree [data-sel-id="T.db"]').first().click({ timeout: 12000 })
  await win.locator(memo + ' .amx-db-value-display').first().waitFor({ timeout: 12000 })
}

async function runApp(f, id, test, { expectReply = false, restored = false } = {}) {
  const identity = account(f, id)
  const app = await electron.launch({
    args: [`--user-data-dir=${f.userData}`, '--lang=zh-CN', DESK], cwd: DESK, timeout: 30000,
    env: {
      ...process.env, TANGU_HOME: f.home, FORSION_WORKSPACE_DIR: path.join(f.temp, 'workspace'),
      TANGU_BACKEND_URL: origin, TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(f.temp, 'b.sock'),
    },
  })
  const child = app.process()
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve(code ?? signal)))
  try {
    const win = await app.firstWindow({ timeout: 30000 })
    win.setDefaultTimeout(8000)
    await win.waitForSelector('.dv-groupview', { state: 'attached', timeout: 30000 })
    assert(await skipOnboarding(win, 3000), '未离开首启引导')
    await win.evaluate(() => {
      localStorage.setItem('forsion_default_space', 'amadeus')
      for (const id of ['a', 'b']) localStorage.setItem('forsion.sync.decided.' + id, '1')
    })
    await installCloud(app, f, identity)
    await openOnline(win, restored)
    await test(app, win)
    await app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) })
    assert.equal(await withTimeout(exited, 5000, '退出'), 0)
    if (expectReply) assert(fs.existsSync(f.log), '主窗未回应退出保存')
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      void app.close().catch(() => {})
      await withTimeout(exited, 5000, '清场').catch(async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await withTimeout(exited, 5000, '结束测试进程')
      })
    }
  }
}

const drafts = win => win.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('amadeus.dbDraft:account:')))
const notices = win => win.locator('.ntf-text, .ntf-banner-text').filter({ hasText: message })
async function waitForSave(file) {
  for (let n = 0; n < 100; n++) {
    if (read(file).rows.find(r => r.id === 'r1')?.cells.memo === 'LASTEDIT') return
    await sleep(100)
  }
  throw new Error('云端没有收到最后一次编辑')
}

async function trial(kind) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'online-db-keep-'))
  const f = fixture(temp)
  const control = kind === 'control'
  try {
    const other = fs.readFileSync(f.files.b)
    await runApp(f, 'a', async (app, win) => {
      const cell = win.locator(memo).first()
      await cell.locator('.amx-db-value-display', { hasText: /^abc$/ }).waitFor()
      await app.evaluate((_electron, fault) => { globalThis.__dbCloud.fault = fault }, control ? '' : kind)
      await win.evaluate(source => {
        const pattern = new RegExp(source)
        window.sawDbWarning = false
        new MutationObserver(() => {
          if (pattern.test(document.body.innerText)) window.sawDbWarning = true
        }).observe(document.body, { childList: true, subtree: true, characterData: true })
      }, message.source)
      await cell.locator('.amx-db-value-display').dblclick()
      const input = cell.locator('.amx-db-input')
      await input.fill('LASTEDIT')
      await input.press('Enter')
      if (control) {
        await waitForSave(f.files.a)
        await sleep(600)
        assert.equal(await win.evaluate(() => window.sawDbWarning), false, '正常保存时出现提示')
        assert.deepEqual(await drafts(win), [])
      } else {
        if (kind === 'unauthorized') {
          await win.locator('.db-savebar[data-save="failed"]').first().waitFor()
          await notices(win).filter({ hasText: '正在重试' }).first().waitFor()
          assert(await cell.isVisible(), '普通 401 时表应仍然挂着')
        } else {
          await notices(win).filter({ hasText: '留在这台设备' }).first().waitFor()
          await win.locator('.amx-tree [data-sel-id="T.db"]').first().waitFor({ state: 'hidden' })
        }
        assert(await app.evaluate(() => globalThis.__dbCloud.failures > 0))
        assert.equal(read(f.files.a).rows[0].cells.memo, 'abc')
        assert.equal((await drafts(win)).length, 1)
      }
    }, { expectReply: kind === 'unauthorized' })
    const data = read(f.files.a)
    data.rows.push({ id: 'external', cells: { name: '别处的', memo: 'extra' } })
    put(f.files.a, data)
    await runApp(f, kind === 'other-account' ? 'b' : 'a', async (app, win) => {
      if (kind === 'other-account') {
        await win.locator(memo + ' .amx-db-value-display', { hasText: 'untouched' }).first().waitFor()
        await notices(win).filter({ hasText: '另一个账号' }).first().waitFor()
        await sleep(1000)
        assert.equal(await app.evaluate(() => globalThis.__dbCloud.puts), 0)
        assert.deepEqual(fs.readFileSync(f.files.b), other)
        assert.equal((await drafts(win)).length, 1)
        await app.evaluate((_electron, identity) => { globalThis.__dbCloud.identity = identity }, account(f, 'a'))
        await openOnline(win)
      }
      await waitForSave(f.files.a)
      await win.locator(memo + ' .amx-db-value-display', { hasText: /^LASTEDIT$/ }).first().waitFor()
      await notices(win).first().waitFor({ state: 'hidden' })
      assert.deepEqual(await drafts(win), [])
      assert.deepEqual(read(f.files.a).rows, [{ id: 'r1', cells: { name: 'One', memo: 'LASTEDIT' } }, data.rows[1]])
    }, { restored: kind !== 'other-account' })
    assert.deepEqual(fs.readFileSync(f.files.b), other)
  } catch (error) {
    for (const [id, file] of Object.entries(f.files)) {
      try {
        const { rows } = read(file)
        error.message += ` ${id} 行编号=${JSON.stringify(rows.map(r => r.id))} r1.memo=${JSON.stringify(rows.find(r => r.id === 'r1')?.cells.memo)}`
      } catch { error.message += ' 无法读取云端文件 ' + id }
    }
    throw error
  } finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }) }
}

async function main() {
  const { values } = parseArgs({ options: { case: { type: 'string', default: cases.join(',') } } })
  for (const kind of values.case.split(',')) {
    assert(cases.includes(kind), '未知用例 ' + kind)
    try { await trial(kind); console.log('PASS', kind) }
    catch (error) { console.error('FAIL', kind, error.message); process.exitCode = 1 }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
