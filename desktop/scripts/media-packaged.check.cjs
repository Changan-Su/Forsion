#!/usr/bin/env node
/**
 * macOS 打包验收。先取 GUI 测试锁，再从 desktop 运行
 *   node scripts/media-packaged.check.cjs --app <exe> [--old-app <2.15.18 exe>] [--old-media <0.3.0 dir>] [--case fresh|upgrade|existing|disabled|signedout]
 * 不指定场景时跑材料齐全的各项，缺材料的写入报告。--selftest 不启动 Electron。
 */
'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { parseArgs } = require('node:util')
const { setTimeout: sleep } = require('node:timers/promises')
const semver = require('semver')

const ID = 'forsion-media', MODE = `plugin:${ID}/media`
// 打包器用去掉 scope 的包名，安装后用 manifest id。
const bundledMedia = resources => path.join(resources, 'bundled-plugins', 'media')
const OLD = '0.3.0', PROVIDER = 'mediabench', CHAT = 'local-chat', IMAGE = 'local-image'
const FRAME = fs.readFileSync(path.join(__dirname, 'fixtures/video-card/frame.jpg'))
const CASES = ['fresh', 'upgrade', 'existing', 'disabled', 'signedout']
const NO_VIDEO = /(?:暂无|没有|无可用的?).{0,8}视频模型|no video models?/i
const ROOT = path.resolve(__dirname, '..')
const read = (dir, name) => fs.readFileSync(path.join(dir, name))
const manifest = (dir) => JSON.parse(read(dir, 'manifest.json'))
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const jsonFile = (file, body) => fs.writeFileSync(file, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 })
const mkdir = (dir) => fs.mkdirSync(dir, { recursive: true })
const inside = (parent, dir) => dir === parent || dir.startsWith(parent + path.sep)
const privatePaths = [...new Set([os.userInfo().homedir, os.homedir()].flatMap(home =>
  ['.forsion', '.forsion-dev', '.tangu', 'Forsion', 'Forsion-Dev', 'Library/Application Support/Forsion',
    'Library/Application Support/forsion-desktop', 'Library/Application Support/Tangu Agent 2.0'].map(p => path.join(home, p))))]

function plan(args) {
  const { values: o } = parseArgs({ args, options: {
    app: { type: 'string' }, 'old-app': { type: 'string' }, 'old-media': { type: 'string' }, case: { type: 'string' },
  } })
  assert(o.app, 'Pass --app <Forsion.app/Contents/MacOS/Forsion>')
  if (o.case !== undefined) assert(CASES.includes(o.case), `Unknown --case. Choose ${CASES.join(', ')}`)
  const cases = (o.case ? [o.case] : CASES).map(name => {
    const preinstall = name === 'existing' || name === 'disabled'
    const missing = []
    if ((preinstall || name === 'upgrade') && !o['old-app']) missing.push('--old-app')
    if (preinstall && !o['old-media']) missing.push('--old-media')
    if (o.case && missing.length) throw Error(`${name} requires ${missing.join(' and ')}`)
    return { name, missing, preinstall }
  })
  return { cases, app: o.app, oldApp: o['old-app'], oldMedia: o['old-media'] }
}

async function timed(promise, label, ms = 12_000) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`Timed out after ${ms} ms waiting for ${label}`)), ms)
    })])
  } finally { clearTimeout(timer) }
}

async function until(label, test, ms = 20_000) {
  const end = Date.now() + ms
  do {
    const result = await timed(test(), label, Math.min(12_000, Math.max(1, end - Date.now())))
    if (result) return result
    await sleep(180)
  } while (Date.now() < end)
  throw Error(`Timed out waiting for ${label}`)
}

function safeInput(input) {
  const check = p => assert(!privatePaths.some(root => inside(root.toLowerCase(), p.toLowerCase())),
    'Use an app or signed plugin outside the personal data directories')
  check(path.resolve(input))
  const real = fs.realpathSync(input)
  check(real)
  return real
}

function packaged(input, old) {
  const exe = safeInput(input)
  assert(exe.endsWith('.app/Contents/MacOS/Forsion'), 'Expected the executable inside a Forsion macOS application')
  fs.accessSync(exe, fs.constants.X_OK)
  const contents = path.resolve(exe, '../..'), resources = path.join(contents, 'Resources')
  const version = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(contents, 'Info.plist')],
    { encoding: 'utf8', timeout: 5000 }).trim()
  assert(semver.valid(version), 'Invalid application version')
  if (old) assert.equal(version, '2.15.18', 'Expected --old-app version 2.15.18')
  const bundle = bundledMedia(resources)
  if (old) assert(!fs.existsSync(bundle), 'The baseline app already bundles Media')
  return { exe, resources, version, bundle, old }
}

// 指纹包含目录、文件身份和内容，能识别整目录替换、局部写入和新增文件。读文件造成的 atime 变化不计。
function snapshot(root) {
  const hash = createHash('sha256')
  function walk(rel) {
    const p = path.join(root, rel), stat = fs.lstatSync(p, { bigint: true })
    assert(stat.isFile() || stat.isDirectory(), 'Plugin fixtures must contain only regular files and directories')
    hash.update(JSON.stringify([rel, String(stat.ino), String(stat.ctimeNs), String(stat.mtimeNs), String(stat.mode)]))
    if (stat.isFile()) hash.update(fs.readFileSync(p))
    else for (const name of fs.readdirSync(p).sort()) walk(path.join(rel, name))
  }
  walk('')
  return hash.digest('hex')
}

function mediaPackage(dir) {
  snapshot(dir)
  const { id, version } = manifest(dir)
  assert.equal(id, ID)
  assert(semver.valid(version), 'Invalid Media version')
  const signature = read(dir, 'SIGNATURE')
  assert(signature.length, 'Empty Media signature')
  return { dir, version, signature }
}

function checkInstalled(profile, expected) {
  const copies = []
  for (const entry of fs.readdirSync(profile.plugins, { withFileTypes: true })) {
    const dir = path.join(profile.plugins, entry.name)
    if (entry.isSymbolicLink()) throw Error('Unexpected link in the plugin directory')
    if (entry.isDirectory() && fs.existsSync(path.join(dir, 'manifest.json')) && manifest(dir).id === ID) copies.push(entry.name)
  }
  assert.deepEqual(copies, [ID], 'Expected exactly one installed Media package at plugins/forsion-media')
  const installed = mediaPackage(profile.media)
  assert.equal(installed.version, expected.version, 'Installed version differs from the source package')
  assert(installed.signature.equals(expected.signature), 'Installed SIGNATURE differs from the source package')
  return { version: installed.version, signatureSha256: digest(installed.signature), copies: copies.length }
}

// 打包版在 Playwright 能读回路径前就会尝试迁移旧资料。系统限制从 exec 起生效，也覆盖托管引擎和更新器。
function policy(exe) {
  const quote = p => { assert(!/[\x00-\x1f]/.test(p)); return JSON.stringify(p) }
  return [
    '(version 1)', '(allow default)',
    '(deny network-outbound (remote ip "*:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
    ...privatePaths.map(p => `(deny file-read* file-write* (subpath ${quote(p)}))`),
    `(deny file-write* (subpath ${quote(path.resolve(exe, '../../..'))}))`,
  ].join('\n')
}

function profileAt(base, url, signedIn) {
  const home = path.join(base, 'home'), data = path.join(home, '.forsion'), workspace = path.join(home, 'Forsion')
  const plugins = path.join(data, 'plugins'), media = path.join(plugins, ID), engine = path.join(data, 'tangu')
  const appData = path.join(home, 'Library/Application Support'), userData = path.join(appData, 'Forsion')
  const tmp = path.join(base, 'tmp'), vault = path.join(workspace, 'Amadeus')
  for (const dir of [engine, userData, tmp, vault]) mkdir(dir)
  jsonFile(path.join(data, 'config.json'), { cloud: { url, defaultModel: `${PROVIDER}/${CHAT}` }, workspace, sandbox: 'none' })
  if (signedIn) jsonFile(path.join(data, 'auth.json'), { cloudUrl: url, token: 'local-media-fixture' })
  jsonFile(path.join(userData, 'amadeus-config.json'), { lastVault: vault, localVault: vault })
  jsonFile(path.join(userData, 'tangu-desktop-config.json'), {
    mode: 'managed', browserEnabled: false, unitHostEnabled: false, computerHistoryEnabled: false,
    activeWindowEnabled: false, mcpEnabled: false, disabledBundles: ['tangu-computer-use'],
  })
  return { base, home, data, workspace, plugins, media, engine, appData, userData, tmp, url, signedIn }
}

function launchOptions(p, build) {
  // Playwright 在应用参数前插入调试端口。用 exec 原样传递参数，进程组仍由 Playwright 独占。
  const wrapper = path.join(p.base, 'launch')
  fs.writeFileSync(path.join(p.base, 'local.sb'), policy(build.exe))
  fs.writeFileSync(wrapper, '#!/bin/sh\nexec /usr/bin/sandbox-exec -f ./local.sb "$MEDIA_APP" "$@"\n', { mode: 0o700 })
  fs.writeFileSync(path.join(p.userData, 'core-prefetch-version'), build.version)
  return {
    executablePath: wrapper, cwd: p.base, timeout: 90_000,
    args: [`--user-data-dir=${p.userData}`, '--no-sandbox', // Chromium 的沙箱不能套在 sandbox-exec 里面
      '--use-mock-keychain', '--password-store=basic', '--lang=zh-CN', '--no-proxy-server',
      '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'zh_CN.UTF-8', MEDIA_APP: build.exe,
      TMPDIR: p.tmp, HOME: p.home, CFFIXED_USER_HOME: p.home, APPDATA: p.appData, USERPROFILE: p.home,
      TANGU_HOME: p.engine, FORSION_WORKSPACE_DIR: p.workspace, TANGU_DEFAULT_WORKSPACE: p.workspace,
      PI_CU_SOCKET_PATH: path.join(p.tmp, 'unused.sock'), FORSION_DEFAULT_CALENDAR: '', FORSION_TELEMETRY: 'off',
      TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1', TANGU_BACKEND_URL: '', TANGU_CLOUD_URL: p.url,
      TANGU_PROVIDER_ID: PROVIDER, TANGU_PROVIDER_BASE_URL: `${p.url}/v1`, TANGU_PROVIDER_API_KEY: 'model-fixture',
      TANGU_PROVIDER_MODELS: CHAT, TANGU_PROVIDER_IMAGE_MODELS: IMAGE,
    },
  }
}

function verifyRuntime(p, build, runtime) {
  assert(runtime.packaged && runtime.version === build.version, 'Unexpected application or version')
  assert.equal(fs.realpathSync(runtime.resources), build.resources, 'Unexpected application resources')
  for (const key of ['home', 'userData', 'appData', 'engine']) {
    const actual = runtime[key]
    assert(typeof actual === 'string' && fs.realpathSync(actual) === p[key],
      `Isolation failed for ${key} (${actual}, expected ${p[key]}). Stopping the packaged app`)
  }
}

// 同一轮可能有多条连续的 user 消息。只响应本轮的画图要求，工具回执和追问都不能触发第二张图。
const DRAW = '画一片黄昏的海', PLAIN = '记下今天的海风', NEXT = '接着说说海风'
function completion(body) {
  const messages = body.messages || [], last = messages.findLastIndex(m => m.role === 'user')
  let first = last
  while (first > 0 && messages[first - 1].role === 'user') first--
  const words = JSON.stringify(messages.slice(first, last + 1).map(m => m.content))
  const done = messages.slice(last + 1).some(m => m.role === 'tool')
  const draw = words.includes(DRAW) && !done && body.tools?.some(t => t.function?.name === 'generate_image')
  const call = { index: 0, id: `call_${randomUUID()}`, type: 'function', function: {
    name: 'generate_image', arguments: JSON.stringify({ prompt: 'A quiet sea at dusk' }),
  } }
  const text = words.includes(NEXT) ? '海风从远处吹来。' : words.includes(PLAIN) ? '记下了今天的海风。' : '海边的黄昏。'
  const message = { role: 'assistant', content: draw ? '' : text, ...(draw && { tool_calls: [call] }) }
  const finish_reason = draw ? 'tool_calls' : 'stop'
  const base = { id: 'chatcmpl_local', model: CHAT, created: 1 }
  const usage = { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 }
  if (!body.stream) return { ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage }
  const chunk = (delta, finish = null) => 'data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason: finish }], ...(finish && { usage }) }) + '\n\n'
  return chunk(message) + chunk({}, finish_reason) + 'data: [DONE]\n\n'
}

function mediaRoutes(cloud) {
  const seen = { catalogs: [], images: [], chats: 0, shoots: 0 }
  async function handle(req, res) {
    const send = (status, value) => {
      const stream = typeof value === 'string'
      res.writeHead(status, { 'Content-Type': stream ? 'text/event-stream' : 'application/json', 'Cache-Control': 'no-store' })
      res.end(stream ? value : JSON.stringify(value))
    }
    try {
      const u = new URL(req.url, 'http://127.0.0.1'), route = u.pathname
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const raw = Buffer.concat(chunks)
      if (route === '/v1/videos/models' && req.method === 'GET') {
        const signed = req.headers.authorization === 'Bearer local-media-fixture'
        seen.catalogs.push(signed ? 200 : 401)
        return signed ? send(200, { models: [], defaultModelId: null }) : send(401, { code: 'signed_out', detail: 'Sign in' })
      }
      if (route.startsWith('/v1/videos/')) { seen.shoots++; return send(403, { error: 'Unexpected video request' }) }
      if (route === '/v1/models') return send(200, { object: 'list', data: [{ id: CHAT, object: 'model' }] })
      if (route === '/v1/chat/completions' && req.method === 'POST') {
        const body = JSON.parse(raw)
        if (body.model !== CHAT) return send(400, { error: 'Unexpected chat model' })
        seen.chats++
        return send(200, completion(body))
      }
      if (route === '/v1/images/generations' && req.method === 'POST') {
        const { model, n = 1 } = JSON.parse(raw)
        if (model !== IMAGE || n !== 1) return send(400, { error: 'Expected one local image' })
        seen.images.push(model)
        return send(200, { created: 1, data: [{ b64_json: FRAME.toString('base64') }] })
      }
      if (route === '/api/brain/models') return send(200, [])
      if (route === '/api/auth/region') return send(200, { region: 'CN' })
      if (!route.startsWith('/api/')) return send(404, { error: 'Unknown fixture route' })
      const response = await fetch(cloud.url + route + u.search, {
        method: req.method, redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json', connection: 'close' },
        ...(raw.length && { body: raw }),
      })
      send(response.status, await response.json())
    } catch {
      if (!res.headersSent) send(502, { error: 'Local fixture request failed' })
      else res.destroy()
    }
  }
  return { handle, seen }
}

async function startServices() {
  const { startFakeForsionCloud } = require('./lib/fake-forsion-cloud.cjs')
  let cloud
  const server = http.createServer()
  server.requestTimeout = 10_000
  server.setTimeout(12_000, socket => socket.destroy())
  async function close() {
    try {
      if (server.listening) await timed(new Promise(resolve => { server.close(resolve); server.closeAllConnections() }), 'model shutdown')
    } finally { if (cloud) await timed(cloud.close(), 'cloud shutdown') }
  }
  try {
    await timed(new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve)), 'local model startup')
    cloud = await timed(startFakeForsionCloud({ scenario: 'none' }), 'local cloud startup')
    const { handle, seen } = mediaRoutes(cloud)
    server.on('request', handle)
    return { seen, url: `http://127.0.0.1:${server.address().port}`, close }
  } catch (error) { await close(); throw error }
}

const sessionPath = sid => `/agent/sessions/${encodeURIComponent(sid)}`
const evalPage = (page, fn, arg) => timed(page.evaluate(fn, arg), 'renderer IPC')
async function engine(ctx, route, binary = false) {
  const { base, token } = await evalPage(ctx.win, async () => {
    const c = await window.tangu.getConfig()
    if (c.mode !== 'managed' || c.backendState?.state !== 'ready' || c.backendState.url !== c.backendUrl) return {}
    return { base: c.backendUrl, token: c.token }
  })
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base) && token && route.startsWith('/agent/'), 'Expected the local managed engine')
  const r = await fetch(base + route, { redirect: 'error', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) })
  assert(r.ok, `Engine GET ${route} returned HTTP ${r.status}`)
  return binary ? Buffer.from(await r.arrayBuffer()) : r.json()
}

function modeOf(result) {
  assert(result.enabled === true && Array.isArray(result.modes), 'Plugin mode catalog unavailable')
  const modes = result.modes.filter(m => m.id === MODE)
  assert(modes.length <= 1, 'Duplicate Media modes')
  if (modes.length) {
    assert(modes[0].official === true && modes[0].fingerprint, 'Engine did not recognize official Media')
    return modes[0]
  }
  return null
}

async function mode(ctx, on) {
  return until(`Media mode ${on ? 'enabled' : 'absent'}`, async () => {
    const item = modeOf(await engine(ctx, '/agent/plugin-modes'))
    return on ? item : !item
  })
}

function checkLogs(lines) {
  assert(Array.isArray(lines) && lines.some(line => line.includes('[tangu] standalone')), 'Missing engine startup log')
  assert(!lines.some(line => /\[plugin-modes\]\s+forsion-media\b/i.test(line)), 'Engine rejected a Media mode declaration')
  return lines.length
}

const activeChat = win => win.locator('.t2-chat-view[data-chat-surface="chat"]:visible').last()
const chatById = (win, sid) => win.locator(`.t2-chat-view[data-session-id="${sid}"]:visible`).last()
const rowOf = win => activeChat(win).locator('[data-composer-make]:visible')
const pill = win => activeChat(win).locator('.mode-pill-btn:visible')
const videoSwitch = win => rowOf(win).getByRole('switch', { name: '描述照原文', exact: true })
const visible = (locator, timeout = 15_000) => locator.waitFor({ state: 'visible', timeout })

async function chatId(win) {
  const sid = await until('active conversation ID', () => activeChat(win).getAttribute('data-session-id'))
  assert(/^[\w.-]+$/.test(sid), 'Invalid conversation ID')
  return sid
}

async function settings(ctx, enabled, flip = false) {
  const { win, app, step, build } = ctx
  await evalPage(win, () => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings',
    params: { tab: 'amadeus-plugins/pl-forsion', n: Date.now() } }))
  const panel = await until('installed plugins panel', async () => {
    for (const page of app.windows()) {
      if (!page.isClosed() && page.url().includes('window=floating') &&
          await page.locator('[data-plugin-section="installed"]').isVisible().catch(() => false)) return page
    }
  })
  panel.setDefaultTimeout(12_000)
  ctx.page = panel
  // 用户自己装的在列表卡上直接开关；内置的进详情页，顺带核「内置」标记
  const card = panel.locator(`.plugin-card[data-plugin-id="${ID}"]`)
  const detail = build.old ? card : panel.locator(`[data-plugin-detail="${ID}"]`)
  const toggle = state => detail.locator(`[data-plugin-switch][aria-checked="${state}"]`)
  await step(enabled ? 'settings-on' : 'settings-off', async () => {
    await panel.locator('.plugin-management-toolbar input[type=search]').fill(ID)
    if (!build.old) await card.locator('.plugin-display-name').click()
    await visible(detail.getByText('创作', { exact: true }).first())
    await visible(detail.getByText('v' + (build.old ? OLD : ctx.bundle.version), { exact: true }).first())
    if (!build.old) await visible(detail.getByText('内置', { exact: true }).first())
    await visible(toggle(enabled))
    assert(await toggle(enabled).isEnabled(), 'Media switch is blocked')
    return { checked: await toggle(enabled).getAttribute('aria-checked') }
  })
  if (flip) await step(enabled ? 'turn-off' : 'turn-on', async () => {
    await toggle(enabled).click()
    await visible(toggle(!enabled))
    if (!build.old) await mode(ctx, !enabled) // 0.3.0 的引擎那半没登记自己，开关停不到它
    return { checked: await toggle(!enabled).getAttribute('aria-checked') }
  })
  await timed(panel.close(), 'closing Settings')
  ctx.page = win
}

async function newChat(ctx) {
  const { win } = ctx
  await ctx.step('new-chat', async () => {
    const button = win.locator('[data-act="new-chat"]:visible').first()
    await button.click()
    await visible(activeChat(win).locator('.t2c-ta'))
    await until('blank conversation', async () => !(await activeChat(win).getAttribute('data-session-id')))
    assert.equal(await rowOf(win).count(), 0, 'Media controls already present before selecting the mode')
  })
}

async function selectMedia(ctx, enabled = true) {
  const { win, step } = ctx
  const menu = win.locator('.composer-menu--mode:visible')
  const entry = menu.locator(`[data-menu-item="mode:${MODE}"]`)
  await step(enabled ? 'mode-menu' : 'mode-menu-disabled', async () => {
    await mode(ctx, enabled)
    await pill(win).click()
    await visible(menu.locator('[data-normal-work]'))
    if (enabled) {
      await visible(entry.getByText('创作', { exact: true }))
      assert(await entry.isEnabled(), 'Media menu item is disabled')
    } else {
      await sleep(600)
      await visible(menu.locator('[data-normal-work]'))
      assert.equal(await entry.count(), 0, 'Disabled Media is still listed')
      assert.equal(await menu.getByText('创作', { exact: true }).count(), 0, 'Media is still listed under another identity')
    }
  })
  if (!enabled) {
    await win.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    return
  }
  return step('select-media', async () => {
    ctx.videos.length = 0
    await entry.click()
    await visible(rowOf(win).locator('[data-make-kind="picture"][aria-selected="true"]'))
    for (const name of ['图片', '视频']) await visible(rowOf(win).getByRole('tab', { name, exact: true }))
    const above = await rowOf(win).evaluate(el => {
      const card = el.closest('.t2c-inner')?.querySelector('.t2c-card')
      return card && card.getBoundingClientRect().top >= el.getBoundingClientRect().bottom
    })
    assert(above, 'Picture and Video tabs are not above the input card')
    const sid = await chatId(win)
    const { agent_config: cfg } = await engine(ctx, sessionPath(sid) + '/config')
    assert.equal(cfg.mode, MODE)
    assert.equal(cfg.modeFingerprint, (await mode(ctx, true)).fingerprint)
    return { sid, fingerprint: cfg.modeFingerprint }
  })
}

async function testVideo(ctx) {
  const { win, profile, services } = ctx
  await ctx.step('video', async () => {
    await rowOf(win).getByRole('tab', { name: '视频', exact: true }).click()
    await visible(rowOf(win).locator('[data-make-kind="video"][aria-selected="true"]'))
    const toggle = videoSwitch(win)
    await visible(toggle)
    // 等界面发出的目录请求结束，防止加载中的空白被判成未登录时提示正确。
    const response = await until('video catalog response in the composer', async () => ctx.videos.at(-1))
    const body = await timed(response.json(), 'video catalog body')
    if (profile.signedIn) {
      assert.equal(response.status(), 200)
      assert.deepEqual(body.models, [])
      assert(services.seen.catalogs.includes(200), 'The engine did not request the authenticated cloud catalog')
      const note = rowOf(win).locator('[data-make-note]')
      await visible(note)
      assert.match(await note.innerText(), NO_VIDEO)
      assert(await toggle.isDisabled(), 'Use my words as is should be disabled')
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
    } else {
      assert.equal(response.status(), 409)
      assert.equal(body.code, 'signed_out')
      assert(services.seen.catalogs.includes(401) && !services.seen.catalogs.includes(200), 'Expected an unauthenticated cloud request')
      await sleep(500)
      await visible(toggle)
      assert.doesNotMatch(await win.locator('body').innerText(), NO_VIDEO)
      assert.doesNotMatch(await toggle.getAttribute('aria-description') || '', NO_VIDEO)
      assert.equal((await evalPage(win, () => window.tangu.authStatus())).loggedIn, false)
    }
    return { status: response.status(), code: body.code, models: body.models?.length, disabled: await toggle.isDisabled() }
  })
  await ctx.step('back-to-picture', async () => {
    await rowOf(win).getByRole('tab', { name: '图片', exact: true }).click()
    await visible(rowOf(win).locator('[data-make-kind="picture"][aria-selected="true"]'))
    await visible(rowOf(win).locator('[data-video-param="model"]'))
    assert.equal(await videoSwitch(win).count(), 0)
  })
}

const replyFor = prompt => prompt === NEXT ? '海风从远处吹来' : prompt === DRAW ? '海边的黄昏' : '记下了今天的海风'

async function history(ctx, sid, prompt) {
  return until('persisted conversation and assistant response', async () => {
    const { messages } = await engine(ctx, sessionPath(sid) + '/messages')
    const user = messages.find(m => m.role === 'user' && m.content === prompt)
    if (!user?.id) return
    const answer = messages.slice(messages.indexOf(user) + 1).find(m =>
      ['model', 'assistant'].includes(m.role) && !m.is_error && typeof m.content === 'string' && m.content.includes(replyFor(prompt)))
    if (answer?.id) return { user: user.id, answer: answer.id }
  })
}

async function send(ctx, prompt, expectedId) {
  const { win, services } = ctx
  const before = services.seen.chats
  await ctx.step('compose', async () => {
    const input = activeChat(win).locator('.t2c-ta')
    await input.fill(prompt)
    assert.equal(await input.inputValue(), prompt)
  })
  return ctx.step('send', async () => {
    await activeChat(win).locator('.t2c-ta').press('Enter')
    const sid = await chatId(win)
    if (expectedId) assert.equal(sid, expectedId, 'The message went to a different chat')
    const chat = chatById(win, sid)
    await visible(chat.locator('.t2-user').filter({ hasText: prompt }).last())
    await visible(chat.locator('.t2-asst').filter({ hasText: replyFor(prompt) }).last(), 45_000)
    await chat.locator('.t2c-stop').waitFor({ state: 'hidden' })
    assert(services.seen.chats > before, 'The local chat model did not receive a request')
    return { sid, ...await history(ctx, sid, prompt) }
  })
}

async function picture(ctx, sid, prior) {
  const base = sessionPath(sid) + '/pictures', query = '?plugins=' + ID
  const item = await until('one persisted picture', async () => {
    const { batches } = await engine(ctx, base + query)
    const all = batches.flatMap(b => b.pictures)
    assert(all.length <= 1, 'More than one picture in the chat')
    return all[0]
  })
  assert(item.id && item.name && /^[\w.-]+$/.test(item.name))
  const bytes = await engine(ctx, base + '/' + encodeURIComponent(item.id) + query, true)
  assert(bytes.equals(FRAME), 'The engine returned different image bytes')
  const proof = { id: item.id, name: item.name, sha256: digest(bytes) }
  if (prior) assert.deepEqual(proof, prior, 'The original picture was not retained')
  const chat = chatById(ctx.win, sid)
  const image = chat.locator(`img[alt="${item.name}"], button[title="${item.name}"] img`).filter({ visible: true }).first()
  await visible(image)
  await until('decoded image in the conversation', () => image.evaluate(el => el.complete && el.naturalWidth > 0))
  const raster = ctx.win.locator(`:is(.ims-works, .ims-works-card) svg.ims-raster[aria-label="${item.name}"]:visible`).first()
  // 重新打开的对话可能把作品折成卡片。点图走宿主自己的「作品」入口。
  if (!await visible(raster, 3000).then(() => true, () => false)) await image.click()
  await visible(raster.locator('image[href]'))
  await until('visible artwork in the canvas or card', () => raster.evaluate(async el => {
    const bounds = el.getBoundingClientRect()
    if (bounds.width < 8 || bounds.height < 8 || bounds.right < 1 || bounds.bottom < 1 ||
        bounds.top >= innerHeight || bounds.left >= innerWidth) return false
    const img = new Image()
    img.src = el.querySelector('image').getAttribute('href')
    await img.decode()
    return img.naturalWidth > 0
  }))
  return proof
}

async function draw(ctx, info) {
  const before = ctx.services.seen.images.length
  const saved = await send(ctx, DRAW, info.sid)
  const work = await ctx.step('artwork', async () => {
    assert.equal(ctx.services.seen.images.length - before, 1, 'Expected exactly one local image request')
    return picture(ctx, info.sid)
  })
  return { ...info, ...saved, work }
}

async function reopen(ctx, old) {
  const { win } = ctx
  await ctx.step('old-chat', async () => {
    const chat = chatById(win, old.sid)
    if (!await chat.isVisible()) await win.locator(`[data-sel-id="${old.sid}"]:visible`).first().click()
    const prompt = old.work ? DRAW : PLAIN
    await visible(chat.locator('.t2-user').filter({ hasText: prompt }).first())
    assert.equal(await chatId(win), old.sid)
    const saved = await history(ctx, old.sid, prompt)
    assert.deepEqual(saved, { user: old.user, answer: old.answer }, 'Conversation history changed')
    return { sid: old.sid, ...saved }
  })
}

async function resume(ctx, old) {
  const { win, step } = ctx
  const current = await mode(ctx, true)
  assert.notEqual(current.fingerprint, old.fingerprint, 'Media upgrade did not change the engine mode fingerprint')
  await reopen(ctx, old)
  await step('original-artwork', () => picture(ctx, old.sid, old.work))
  const outdated = pill(win).filter({ hasText: '用新版本继续' })
  await step('mode-updated', async () => {
    await visible(outdated)
    const { agent_config: cfg } = await engine(ctx, sessionPath(old.sid) + '/config')
    assert.equal(cfg.modeFingerprint, old.fingerprint)
  })
  await outdated.click()
  // 仅当增加权限或缺少旧授权清单时才有第二次确认。
  const confirm = win.getByRole('button', { name: '用新版本继续', exact: true }).filter({ visible: true }).last()
  const next = pill(win).filter({ hasText: '创作' })
  const action = await until('mode upgrade or confirmation', async () =>
    await win.locator('[data-mode-continue]').count() ? 'confirm' : await next.isVisible() && 'direct')
  if (action === 'confirm') {
    await step('confirm-mode', async () => { await visible(confirm) })
    await confirm.click()
  }
  await step('continued', async () => {
    await visible(next)
    assert.equal(await chatId(win), old.sid)
    const { agent_config: cfg } = await engine(ctx, sessionPath(old.sid) + '/config')
    assert.equal(cfg.mode, MODE)
    assert.equal(cfg.modeFingerprint, current.fingerprint)
    return { action, fingerprint: cfg.modeFingerprint }
  })
  const follow = await send(ctx, NEXT, old.sid)
  assert.notEqual(follow.answer, old.answer)
  assert.equal(ctx.services.seen.images.length, 1, 'The old picture was generated again')
}

async function scenario(ctx, name, old) {
  const { win, build, profile, step } = ctx
  if (name === 'higher') {
    return step('no-downgrade', async () => {
      assert.equal(snapshot(profile.media), ctx.before, 'Higher installed version was modified')
      return { directoryUnchanged: true }
    })
  }
  if (name === 'upgrade' && build.old) {
    await mode(ctx, false)
    await newChat(ctx)
    const saved = await send(ctx, PLAIN)
    const { agent_config: cfg } = await engine(ctx, sessionPath(saved.sid) + '/config')
    assert(!cfg.mode || cfg.mode === 'task', 'Expected an ordinary conversation')
    return saved
  }
  await step('installed', async () => checkInstalled(profile, build.old ? ctx.previous : ctx.bundle))
  if (name === 'disabled') {
    if (build.old) {
      await mode(ctx, true)
      await settings(ctx, true, true)
      return
    }
    await settings(ctx, false)
    await newChat(ctx)
    await selectMedia(ctx, false)
    await settings(ctx, false, true)
    await selectMedia(ctx)
    return
  }
  await step('official', async () => {
    const { id, official, fingerprint } = await mode(ctx, true)
    return { id, official, fingerprint }
  })
  if (name === 'existing' && !build.old) return resume(ctx, old)
  if (name === 'fresh') await settings(ctx, true)
  if (name === 'upgrade') await reopen(ctx, old)
  await newChat(ctx)
  const info = await selectMedia(ctx)
  if (name === 'fresh' || name === 'signedout') await testVideo(ctx)
  if (name === 'fresh' || name === 'existing') return draw(ctx, info)
}

const cleanError = e => String(e?.message || e).split('\n').slice(0, 6).join(' ')
  .replaceAll(os.homedir(), '~').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 600)

function killOwned(child) {
  // macOS 上 Playwright 启动的进程是独立进程组的组长。只在手里的子进程仍存活时清掉这组。
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  try { process.kill(-child.pid, 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') throw e }
}

async function stop(app, child, immediate) {
  const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() :
    new Promise(resolve => child.once('exit', resolve))
  try {
    if (immediate) killOwned(child)
    else await timed(app.close(), 'application shutdown', 15_000)
    await timed(exited, 'packaged process exit', 6000)
  } catch (error) {
    killOwned(child)
    await timed(exited, 'forced process exit', 5000)
    throw error
  }
}

async function runApp(run, build, old) {
  const { profile, result, save, output } = run
  const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
  const { enterSpace } = require('./lib/uiux-electron.cjs')
  const electron = require('./lib/launch-electron.cjs')
  const phase = build.old ? 'old' : 'new'
  const ctx = { ...run, build, videos: [], page: null }
  const errors = []
  let app, child, isolated = false
  const screenshot = async (label) => {
    const name = `${result.name}-${phase}-${String(result.steps.length).padStart(2, '0')}-${label}.png`
    await timed(ctx.page.screenshot({ path: path.join(output, name), timeout: 8000 }), 'screenshot', 10_000)
    return name
  }
  ctx.step = async (label, work) => {
    const row = { phase, label, ok: false }
    result.steps.push(row)
    try {
      const value = await timed(work(), label, 100_000)
      row.detail = value
      if (ctx.page) row.screenshot = await screenshot(label)
      assert(!errors.length, errors[0])
      if (ctx.page) assert(!await ctx.page.locator('[data-error-boundary] pre:visible').count(), 'Renderer error boundary')
      row.ok = true
      console.log(`PASS  ${result.name}/${phase}/${label}`)
      return value
    } catch (error) {
      row.error = cleanError(error)
      throw error
    } finally { save() }
  }
  try {
    await ctx.step('isolation', async () => {
      app = ctx.app = await electron.launch(launchOptions(profile, build))
      child = app.process()
      const log = fs.createWriteStream(path.join(output, `${result.name}-${phase}.log`), { flags: 'a' })
      for (const stream of [child.stdout, child.stderr]) stream?.on('data', d => log.write(d))
      child.once('exit', (code, signal) => log.write(`\n[exit ${code ?? signal}]\n`))
      const runtime = await timed(app.evaluate(({ app }) => ({
        packaged: app.isPackaged, version: app.getVersion(), resources: process.resourcesPath,
        home: app.getPath('home'), userData: app.getPath('userData'), appData: app.getPath('appData'), engine: process.env.TANGU_HOME,
      })), 'main process paths', 5000)
      verifyRuntime(profile, build, runtime)
      isolated = true
      return { version: runtime.version, packaged: runtime.packaged,
        paths: Object.fromEntries(['home', 'userData', 'appData', 'engine'].map(k => [k, path.relative(profile.base, runtime[k])])) }
    })
    const watch = page => {
      page.setDefaultTimeout(15_000)
      page.on('crash', () => errors.push('Renderer crashed'))
      page.on('pageerror', e => errors.push(cleanError(e)))
    }
    app.on('window', watch)
    for (const page of app.windows()) watch(page)
    const win = ctx.win = ctx.page = await app.firstWindow({ timeout: 60_000 })
    win.on('response', response => {
      if (response.request().method() === 'GET' && /^http:\/\/127\.0\.0\.1:\d+\/agent\/video-models$/.test(response.url())) ctx.videos.push(response)
    })
    await timed(app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900)), 'window size')
    await win.waitForSelector('#root', { timeout: 45_000 })
    await ctx.step('ready', async () => {
      if (!build.old && result.name !== 'fresh' && result.name !== 'signedout' && result.name !== 'higher') { // 升级后先看到这一版的更新内容
        const go = win.getByRole('button', { name: /^(继续使用|Continue)/ })
        await go.waitFor({ timeout: 20_000 })
        await go.click()
      }
      assert(await skipOnboarding(win, build.old || !profile.signedIn ? 15_000 : 4000), 'Could not leave onboarding')
      await visible(win.locator('.rb').first(), 35_000)
      await win.locator('#tangu-splash').waitFor({ state: 'hidden', timeout: 25_000 })
      await until('managed engine ready', async () => (await evalPage(win, () => window.tangu.backendStatus())).state === 'ready', 55_000)
      const cfg = await evalPage(win, async () => {
        const c = await window.tangu.getConfig()
        return { workspace: c.defaultWorkspaceDir, cloud: c.cloudUrl, mode: c.mode }
      })
      assert.equal(cfg.mode, 'managed')
      assert.equal(cfg.cloud, profile.url, 'Unexpected cloud origin')
      assert(typeof cfg.workspace === 'string' && inside(profile.base, path.resolve(cfg.workspace)) &&
        fs.realpathSync(cfg.workspace) === profile.workspace, 'Unexpected workspace')
      const auth = await evalPage(win, () => window.tangu.authStatus())
      assert.equal(auth.loggedIn, profile.signedIn, 'Unexpected login state')
      return { loggedIn: auth.loggedIn, engine: cfg.mode, workspace: path.relative(profile.base, cfg.workspace) }
    })
    if (result.name === 'fresh') checkLogs(await evalPage(win, () => window.tangu.backendLogs()))
    if (result.name !== 'higher') await ctx.step('tangu', async () => {
      // 登录后首次打开会问要不要同步，盖住侧栏
      const later = win.getByRole('button', { name: '稍后', exact: true })
      await later.waitFor({ timeout: profile.signedIn ? 8000 : 1500 }).then(() => later.click(), () => {})
      assert(await enterSpace(win, 'tangu', { real: true, timeout: 12_000 }), 'Could not enter Tangu')
      await visible(win.locator('[data-act="new-chat"]:visible').first())
    })
    const saved = await scenario(ctx, result.name, old)
    if (result.name !== 'higher') await ctx.step('engine', async () => {
      assert.equal(run.services.seen.shoots, 0, 'Unexpected video operation')
      const logs = await evalPage(win, () => window.tangu.backendLogs())
      return { lines: checkLogs(logs), ...run.services.seen, images: [...run.services.seen.images], catalogs: [...run.services.seen.catalogs] }
    })
    return saved
  } catch (error) {
    if (!isolated) run.abort = true
    if (isolated && ctx.page && !ctx.page.isClosed()) result.failureScreenshot = await screenshot('failure').catch(() => null)
    throw error
  } finally {
    if (app) {
      try { await stop(app, child, !isolated) } catch (e) { run.abort = true; throw e }
    }
  }
}

async function trial(run, spec, opt) {
  const { result } = run
  const base = fs.realpathSync(fs.mkdtempSync('/private/tmp/media-check-'))
  const cleanup = () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  process.once('exit', cleanup)
  try {
    const services = run.services = await startServices()
    const p = run.profile = profileAt(base, services.url, spec.name !== 'signedout')
    let saved
    if (spec.name === 'higher') {
      // 只改临时副本的清单。签名已失效，此场景不验证加载结果。
      fs.cpSync(run.bundle.dir, p.media, { recursive: true })
      const next = semver.inc(run.bundle.version, 'major')
      assert(next && semver.gt(next, run.bundle.version))
      jsonFile(path.join(p.media, 'manifest.json'), { ...manifest(p.media), version: next })
      run.before = snapshot(p.media)
    } else if (spec.name === 'upgrade' || spec.preinstall) {
      const baseline = packaged(opt.oldApp, true)
      assert.notEqual(baseline.exe, run.build.exe, 'Use distinct baseline and candidate applications')
      if (spec.preinstall) {
        run.previous = mediaPackage(safeInput(opt.oldMedia))
        assert.equal(run.previous.version, OLD)
        assert(semver.gt(run.bundle.version, OLD), 'The bundle must be newer than 0.3.0')
        fs.cpSync(run.previous.dir, p.media, { recursive: true })
      }
      saved = await runApp(run, baseline)
    }
    await runApp(run, run.build, saved)
    if (spec.name === 'higher') assert.equal(snapshot(p.media), run.before, 'App exit modified the higher version')
  } finally {
    try { await run.services?.close() }
    finally {
      cleanup()
      process.removeListener('exit', cleanup)
      result.cleaned = !fs.existsSync(base)
      assert(result.cleaned, 'Temporary profile was not removed')
    }
  }
}

async function main(opt) {
  assert.equal(process.platform, 'darwin', 'This check runs on macOS')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const output = path.join(ROOT, 'outputs/media-packaged', stamp)
  mkdir(output)
  const report = { started: new Date().toISOString(), ok: false, cases: [] }
  const save = () => jsonFile(path.join(output, 'report.json'), report)
  console.log(`Report: ${path.relative(ROOT, output)}/report.json`)
  try {
    fs.accessSync('/usr/bin/sandbox-exec', fs.constants.X_OK)
    const build = packaged(opt.app, false)
    const bundle = mediaPackage(build.bundle)
    report.version = build.version
    report.bundledMedia = bundle.version
    let abort = false
    const cases = opt.cases.flatMap(s => s.name === 'existing' && !s.missing.length ? [s, { name: 'higher', missing: [] }] : [s])
    for (const spec of cases) {
      const result = { name: spec.name, status: 'pending', steps: [] }
      report.cases.push(result)
      if (abort || spec.missing.length) {
        result.status = 'skipped'
        result.reason = abort ? 'Stopped after launch or isolation failure' : 'Missing ' + spec.missing.join(', ')
        console.log(`SKIP  ${spec.name}  ${result.reason}`)
        continue
      }
      const run = { result, build, bundle, output, save }
      try {
        await trial(run, spec, opt)
        result.status = 'passed'
      } catch (error) {
        result.status = 'failed'
        result.error = cleanError(error)
        console.error(`FAIL  ${spec.name}  ${result.error}`)
        abort = !!run.abort
      }
      save()
    }
    report.ok = !report.cases.some(c => c.status === 'failed')
    report.complete = !report.cases.some(c => c.status === 'skipped')
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    report.error = cleanError(error)
    throw error
  } finally {
    report.finished = new Date().toISOString()
    save()
  }
}

async function selftest() {
  const descriptor = require('../electron/builtinBundles.json').find(b => b.id === ID)
  assert.equal(bundledMedia('Resources'), path.join('Resources', 'bundled-plugins', descriptor.pkg.split('/').at(-1)))
  assert.deepEqual(plan(['--app', 'new']).cases.filter(c => !c.missing.length).map(c => c.name), ['fresh', 'signedout'])
  assert.throws(() => plan(['--app', 'new', '--case', 'disabled']), /--old-app/)
  assert.throws(() => plan(['--app', 'new', '--old-app', 'old', '--case', 'existing']), /--old-media/)
  assert.throws(() => plan(['--app', 'new', '--case', 'unknown']), /Unknown/)
  assert.throws(() => modeOf({ enabled: true, modes: [{ id: MODE, official: false }] }), /official/)
  assert.throws(() => modeOf({ enabled: true }), /catalog/)
  assert.throws(() => checkLogs([]), /startup/)
  assert.throws(() => checkLogs(['[tangu] standalone', '[plugin-modes] forsion-media: modes[0]: invalid']), /rejected/)
  assert(NO_VIDEO.test('暂无视频模型，图片照常能画。') && NO_VIDEO.test('没有视频模型'))
  await assert.rejects(timed(new Promise(() => {}), 'selftest', 10), /Timed out/)
  // 直接把请求送给台架路由，自检不占用端口，也不加载 Playwright。
  const { handle } = mediaRoutes()
  const request = async (url, { method = 'GET', headers = {}, body } = {}) => {
    const req = Object.assign(body ? [Buffer.from(body)] : [], { url, method, headers })
    let status, response
    await timed(handle(req, {
      writeHead(code) { status = code },
      end(data) { response = new Response(data, { status }) },
    }), 'fixture response')
    return response
  }
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'media-selftest-')))
  try {
    const p = profileAt(base, 'http://127.0.0.1:1', false)
    const build = { exe: path.join(base, 'Test.app/Contents/MacOS/Forsion'), resources: base, version: '1.0.0' }
    const options = launchOptions(p, build)
    assert.equal(options.env.TANGU_BACKEND_URL, '')
    assert(options.args.includes('--use-mock-keychain') && options.args.includes('--password-store=basic'))
    const runtime = { ...p, ...build, packaged: true }
    verifyRuntime(p, build, runtime)
    for (const key of ['home', 'userData', 'appData', 'engine']) {
      assert.throws(() => verifyRuntime(p, build, { ...runtime, [key]: base + '-outside' }), /Isolation/)
    }
    mkdir(p.media)
    jsonFile(path.join(p.media, 'manifest.json'), { id: ID, version: OLD })
    fs.writeFileSync(path.join(p.media, 'SIGNATURE'), 'test\n')
    const fixture = mediaPackage(p.media), before = snapshot(p.media)
    checkInstalled(p, fixture)
    fs.writeFileSync(path.join(p.media, 'SIGNATURE'), 'test')
    assert.notEqual(snapshot(p.media), before)
    assert.throws(() => checkInstalled(p, fixture), /SIGNATURE/)
    fs.cpSync(p.media, path.join(p.plugins, 'other'), { recursive: true })
    assert.throws(() => checkInstalled(p, fixture), /exactly one/)

    const headers = { authorization: 'Bearer local-media-fixture' }
    assert.equal((await request('/v1/videos/models')).status, 401)
    assert.deepEqual((await (await request('/v1/videos/models', { headers })).json()).models, [])
    const body = { model: CHAT, messages: [{ role: 'user', content: DRAW }], tools: [{ function: { name: 'generate_image' } }] }
    const chat = async () => request('/v1/chat/completions', { method: 'POST', body: JSON.stringify(body) })
    assert.equal((await (await chat()).json()).choices[0].message.tool_calls[0].function.name, 'generate_image')
    body.stream = true
    body.messages.push({ role: 'tool', content: 'done' })
    const stream = await (await chat()).text()
    assert(stream.includes('[DONE]') && !stream.includes('tool_calls'))
    const picture = await request('/v1/images/generations', { method: 'POST', body: JSON.stringify({ model: IMAGE }) })
    assert(Buffer.from((await picture.json()).data[0].b64_json, 'base64').equals(FRAME))
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
  console.log('PASS  selftest (no Electron launch)')
}

const args = process.argv.slice(2)
Promise.resolve().then(() => args.length === 1 && args[0] === '--selftest' ? selftest() : main(plan(args)))
  .catch(error => { console.error(cleanError(error)); process.exitCode = 1 })
