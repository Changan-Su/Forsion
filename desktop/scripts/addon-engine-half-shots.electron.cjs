/**
 * 拓展带自己的工具和技能第 4 步「看得见」的真窗口截图:设置 › 插件 › 原插件详情页「拓展」一节的 8 种情形 + 审批卡上的来路。
 * 先构建两边:`(cd ../tangu-agent && npm run build) && npm run build`。
 *
 *   node scripts/addon-engine-half-shots.electron.cjs --out=<目录> [--look=light|dark|teal] [--part=settings|approval|all]
 *
 * settings:真 Electron × 本机托管的真引擎 × 临时 TANGU_HOME / user-data-dir(--use-mock-keychain,不碰 ~/.forsion*)。
 *   共享 plugins/ 里放一个原插件(闪卡)、一个带工具的普通插件(卡片盒)和 8 个拓展,能真造出来的都真造:
 *     ① 都装上(三件工具 + 一个技能)② 工具很多(14 件)③ 一件和卡片盒撞名 ④ 技能装上、工具的入口一加载就抛错
 *     ⑤ 入口文件不存在(找不到它带的工具)⑦ 用户关着 ⑧ 不带工具和技能;
 *   造不出来的才往设置浮窗的记录里注入(主窗口点名循环发布的那一份,浮窗按 storage 事件读):⑥ 要重启、
 *   以及 ⑤ 的其余原因(引擎版本不够 / 这种运行方式不装 / 没连上 / 不在这台电脑上 / 开发副本 / 引擎没认 / 读不出来)。注入的在文件名里标 -injected。
 * approval:同一套插件 × 可编剧的假引擎(scripts/lib/stub-engine.cjs),发一张带 addon 的 approval_request(真引擎发不发这个字段由
 *   tangu-agent 的单测和真模型台架 addonapproval 证)。
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { skipDisableReason } = require('./lib/disable-reason.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')

const ROOT = path.resolve(__dirname, '..')
const ENGINE = path.resolve(ROOT, '../tangu-agent/dist/standalone/main.js')
const arg = (name, d = '') => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : d }
const OUT = path.resolve(arg('out', path.join(os.tmpdir(), 'addon-engine-half-shots')))
const LOOK = ['dark', 'teal'].includes(arg('look')) ? arg('look') : 'light'
const MODE = LOOK === 'dark' ? 'dark' : 'light'
const SKIN = LOOK === 'teal' ? 'teal' : ''
const PART = ['settings', 'approval'].includes(arg('part')) ? arg('part') : 'all'
const MIN = /ADDON_ENGINE_MIN_APP_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'shared/amadeus/ipc.ts'), 'utf8'))?.[1]
const RECORDS_KEY = 'forsion.pluginAddons.engine.v1'
const W = 960, H = 1180
const BASE = 'fx-flashcards'

const ANKI = ['anki_list_decks', 'anki_import_deck', 'anki_export_deck', 'anki_sync', 'anki_find_notes', 'anki_card_info', 'anki_add_note', 'anki_update_note', 'anki_delete_note', 'anki_tag_notes', 'anki_media_import', 'anki_stats', 'anki_due_forecast', 'anki_reset_progress']
// 8 个拓展(顺序 = 详情页里的顺序 = 方案图的 ①–⑧)
const ADDONS = [
  { id: 'fx-review', name: '每日复习提醒', nameEn: 'Daily review reminder', engine: { tools: ['review_due_cards', 'schedule_review', 'snooze_review'] }, skills: ['flashcard-coach'] },
  { id: 'fx-anki', name: 'Anki 导入', nameEn: 'Anki import', engine: { tools: ANKI } },
  { id: 'fx-search', name: '卡片搜索', nameEn: 'Card search', engine: { tools: ['search_cards', 'card_stats', 'open_card'] } },
  { id: 'fx-coach', name: '学习教练', nameEn: 'Study coach', engine: { tools: ['coach_plan'], throws: true }, skills: ['study-planner'] },
  { id: 'fx-dict', name: '词典释义', nameEn: 'Dictionary lookup', engine: { missingEntry: true } },
  { id: 'fx-speak', name: '语音朗读', nameEn: 'Read aloud', engine: { tools: ['speak_card', 'stop_speaking'] } },
  { id: 'fx-pomo', name: '番茄计时', nameEn: 'Pomodoro', engine: { tools: ['pomodoro_start'] }, off: true },
  { id: 'fx-colors', name: '卡片配色', nameEn: 'Card colors' },
]

function writePlugin(dir, manifest, { engine, skills } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  fs.writeFileSync(path.join(dir, 'main.js'), '// Screenshot fixture: the desktop half does nothing.\nreturn () => {}\n')
  if (engine) {
    const eid = engine.id || `${manifest.id}-tools`
    const ed = path.join(dir, 'tangu-plugins', eid)
    fs.mkdirSync(ed, { recursive: true })
    fs.writeFileSync(path.join(ed, 'tangu-plugin.json'), JSON.stringify({ id: eid, name: `${manifest.nameEn || manifest.name} tools`, version: '1.0.0', apiVersion: 1, entry: engine.missingEntry ? 'missing.js' : 'index.js' }))
    if (!engine.missingEntry) {
      const tools = (engine.tools || []).map((n) => `{ name: ${JSON.stringify(n)}, definition: { type: 'function', function: { name: ${JSON.stringify(n)}, description: 'Screenshot fixture tool.', parameters: { type: 'object', properties: {} } } }, execute: () => 'ok' }`)
      fs.writeFileSync(path.join(ed, 'index.js'), `export default {\n  activate(ctx) {\n${engine.throws ? "    throw new Error('fixture: this engine plugin fails to start')\n" : ''}    ctx.registerPlugin({ id: ${JSON.stringify(eid)}, name: 'Fixture tools', description: 'Screenshot fixture.', defaultEnabled: true,\n      toolProvider: { id: ${JSON.stringify(`plugin:${eid}`)}, tools: () => [${tools.join(', ')}] } })\n  },\n  deactivate() {},\n}\n`)
    }
  }
  for (const s of skills || []) {
    const sd = path.join(dir, 'skills', s)
    fs.mkdirSync(sd, { recursive: true })
    fs.writeFileSync(path.join(sd, 'SKILL.md'), `---\nname: ${s}\ndescription: Screenshot fixture skill.\n---\n\nFixture.\n`)
  }
}

function writeFixture(tmp, { engineConfig }) {
  const forsion = path.join(tmp, 'forsion')
  const home = path.join(forsion, 'tangu')
  const plugins = path.join(forsion, 'plugins')
  const ws = path.join(tmp, 'workspace')
  const vault = path.join(ws, 'vault')
  const userdata = path.join(tmp, 'userdata')
  for (const d of [home, plugins, vault, userdata, `${userdata}-dev`]) fs.mkdirSync(d, { recursive: true })
  writePlugin(path.join(plugins, BASE), { id: BASE, name: '闪卡', nameEn: 'Flashcards', version: '2.3.0', apiVersion: 1, main: 'main.js', description: '间隔重复的记忆卡片', descriptionEn: 'Spaced-repetition memory cards' })
  // 普通插件也带一件 open_card:③ 那个拓展的同名工具让给它
  // 引擎插件 id 和插件同名:撞名那句能换成「卡片盒」
  writePlugin(path.join(plugins, 'cardbox'), { id: 'cardbox', name: '卡片盒', nameEn: 'Card Box', version: '1.0.0', apiVersion: 1, main: 'main.js' }, { engine: { id: 'cardbox', tools: ['open_card'] } })
  for (const a of ADDONS) {
    writePlugin(path.join(plugins, a.id), {
      id: a.id, name: a.name, nameEn: a.nameEn, version: '1.0.0', apiVersion: 2, main: 'main.js', extends: { id: BASE },
      ...(a.engine || a.skills ? { minAppVersion: MIN } : {}),
    }, { engine: a.engine, skills: a.skills })
  }
  for (const d of [userdata, `${userdata}-dev`]) {
    fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({
      ...engineConfig, sandbox: 'none', browserEnabled: false, unitHostEnabled: false, defaultWorkspaceDir: ws, cloudUrl: 'http://127.0.0.1:9',
      pluginAddonsEnabled: true, pluginAddonEngineEnabled: true,
    }))
    fs.writeFileSync(path.join(d, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  return { home, plugins, ws, userdata }
}

const waitFor = async (fn, timeout = 15000, step = 300) => {
  const end = Date.now() + timeout
  for (;;) {
    try { if (await fn()) return true } catch { /* 再等 */ }
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, step))
  }
}

async function look(app, win) {
  await app.evaluate(({ nativeTheme }, m) => { nativeTheme.themeSource = m }, MODE)
  await win.evaluate(([m, skin]) => { localStorage.setItem('forsion_theme_pref', m); if (skin) localStorage.setItem('forsion_theme_skin', skin); else localStorage.removeItem('forsion_theme_skin') }, [MODE, SKIN])
}
async function lookPage(app, page) {
  await page.emulateMedia({ colorScheme: MODE })
  if (SKIN) await page.evaluate((s) => { document.documentElement.dataset.skin = s }, SKIN)
  await app.evaluate(({ BrowserWindow }, [url, w, h]) => { BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url)?.setContentSize(w, h) }, [page.url(), W, H])
  await page.setViewportSize({ width: W, height: H }).catch(() => {})
  await page.waitForTimeout(700)
}

async function shootSettings() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-engine-shots-'))
  const fx = writeFixture(tmp, { engineConfig: { mode: 'managed' } })
  const log = []
  let app
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${fx.userdata}`, '--lang=zh-CN', '--use-mock-keychain', ROOT],
      cwd: ROOT,
      env: { ...process.env, TANGU_HOME: fx.home, FORSION_WORKSPACE_DIR: fx.ws, TANGU_BROWSER_CDP: 'off', TANGU_HARNESS_QUIET: '1' },
    })
    const win = await app.firstWindow({ timeout: 60000 })
    await win.waitForSelector('#root', { timeout: 60000 })
    await app.evaluate(({ app }, v) => app.setVersion(v), MIN)
    await look(app, win)
    await win.reload()
    await win.waitForSelector('#root', { timeout: 60000 })
    await skipOnboarding(win)
    // 主窗口点完名、发布了记录(5 个带引擎那一半且在跑的拓展都有一条)
    const want = ['fx-review', 'fx-anki', 'fx-search', 'fx-coach', 'fx-dict', 'fx-speak', 'fx-pomo']
    // 主窗口的句柄可能被换掉(换皮肤时重建):每次现找
    const mainWin = () => app.windows().find((p) => !p.isClosed() && !p.url().includes('window=floating')) || win
    const published = await waitFor(async () => {
      const r = JSON.parse(await mainWin().evaluate((k) => localStorage.getItem(k) || '{}', RECORDS_KEY))
      return want.every((id) => r[id]) && r['fx-anki']?.outcome === 'installed' && r['fx-search']?.report?.skipped?.length
    }, 90000, 800)
    log.push(`records published: ${published}`)
    await mainWin().evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'amadeus-plugins', n: Date.now() } }))
    let fl
    await waitFor(async () => { fl = app.windows().find((p) => p.url().includes('window=floating')); return !!fl }, 10000)
    if (!fl) throw new Error('settings floating window missing')
    fl.on('dialog', (d) => { void d.accept() })
    await lookPage(app, fl)
    await fl.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
    await fl.waitForSelector(`[data-plugin-id="${BASE}"]`, { timeout: 30000 })
    // 卡片列表刚读完时还在排版动画里:点到详情页出来为止
    const opened = await waitFor(async () => {
      await fl.locator(`.plugin-card[data-plugin-id="${BASE}"] b`).first().click({ timeout: 3000 }).catch(() => {})
      return (await fl.locator(`[data-plugin-addons="${BASE}"]`).count()) > 0
    }, 30000, 1000)
    if (!opened) throw new Error('plugin detail did not open')
    // ⑦ 用户关掉番茄计时(真的拨开关:主窗口随即撤掉它的点名和记录)
    const pomoSwitch = fl.locator('[data-setting-anchor="plugin-addon:fx-pomo"] [role="switch"]').first()
    if ((await pomoSwitch.getAttribute('aria-checked')) === 'true') { await pomoSwitch.click(); await skipDisableReason(fl).catch(() => {}) }
    const pomoGone = await waitFor(async () => !JSON.parse(await fl.evaluate((k) => localStorage.getItem(k) || '{}', RECORDS_KEY))['fx-pomo'], 30000, 500)
    log.push(`pomodoro off → record gone: ${pomoGone}`)
    await fl.waitForTimeout(800)
    const card = fl.locator(`[data-plugin-addons="${BASE}"]`)
    const shot = async (name) => {
      await card.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
      await fl.waitForTimeout(500)
      const f = path.join(OUT, `${name}-${LOOK}.png`)
      await card.screenshot({ path: f })
      log.push(`shot ${f}`)
    }
    const records = async () => JSON.parse(await fl.evaluate((k) => localStorage.getItem(k) || '{}', RECORDS_KEY))
    const inject = async (map) => fl.evaluate(([k, v]) => { localStorage.setItem(k, JSON.stringify(v)); window.dispatchEvent(new StorageEvent('storage', { key: k })) }, [RECORDS_KEY, map])
    const real = await records()
    fs.writeFileSync(path.join(OUT, `records-real-${LOOK}.json`), JSON.stringify(real, null, 2))
    await shot('1-overview-real')
    // ⑥ 要重启:注入(本机造不出「引擎要重启」的引擎插件)
    const withRestart = { ...real, 'fx-speak': { ...real['fx-speak'], report: { ...real['fx-speak']?.report, needsRestart: true, enginePlugins: [{ id: 'fx-speak-tools', state: 'pending', needsRestart: true }] } } }
    await inject(withRestart)
    await fl.waitForTimeout(600)
    await shot('2-overview-restart-injected')
    // ② 展开「还有 N 个」
    const more = fl.locator('[data-setting-anchor="plugin-addon:fx-anki"] [data-addon-engine-more]').first()
    if (await more.count()) { await more.click(); await fl.waitForTimeout(300); await shot('3-many-expanded') }
    // ⑤ 整个没装上的各种原因(注入;找不到它带的工具那一种上面已是真的)
    const reasons = ['old-engine', 'unsupported', 'unreachable', 'not-local', 'dev-copy', 'engine-failed', 'not-found', 'unknown']
    const rows = ['fx-review', 'fx-anki', 'fx-search', 'fx-coach', 'fx-dict', 'fx-speak', 'fx-colors']
    const miss = (i) => Object.fromEntries(rows.map((id, j) => reasons[i + j] ? [id, { folder: id, outcome: 'missing', miss: reasons[i + j], ...(reasons[i + j] === 'unsupported' ? { detail: 'plugins-dir' } : {}) }] : null).filter(Boolean))
    await inject(miss(0))
    await fl.waitForTimeout(600)
    await shot('4-reasons-a-injected')
    await inject(miss(7))
    await fl.waitForTimeout(600)
    await shot('5-reasons-b-injected')
    await inject(real)
    fs.writeFileSync(path.join(OUT, `log-settings-${LOOK}.txt`), log.join('\n'))
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  console.log(log.join('\n'))
}

async function shootApproval() {
  const SESSION = { id: 's1', title: '复习', summary: '', model_id: 'm1', archived: false, emoji: null, agent_config: null, project_path: '/tmp/demo', project_name: 'demo', created_at: '2026-12-18 09:00:00', updated_at: '2026-12-18 09:00:00' }
  const stub = await startStubEngine({ sessions: [SESSION], messages: [], models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-engine-shots-ap-'))
  const fx = writeFixture(tmp, { engineConfig: { mode: 'external', backendUrl: stub.url, token: 'e2e' } })
  let app
  try {
    app = await electron.launch({
      args: [...electron.NESTED_SANDBOX_ARGS, `--user-data-dir=${fx.userdata}`, '--lang=zh-CN', '--use-mock-keychain', ROOT, '-ApplePersistenceIgnoreState', 'YES'],
      cwd: ROOT,
      env: { ...process.env, TANGU_HOME: fx.home, TANGU_BACKEND_URL: stub.url, FORSION_WORKSPACE_DIR: fx.ws, TANGU_HARNESS_QUIET: '1' },
    })
    const win = await app.firstWindow({ timeout: 60000 })
    await win.waitForSelector('#root', { timeout: 60000 })
    await look(app, win)
    await win.reload()
    await win.waitForSelector('#root', { timeout: 60000 })
    await skipOnboarding(win)
    // 主窗口不缩窄(窄了会话侧栏会收起);只换配色
    await win.emulateMedia({ colorScheme: MODE })
    if (SKIN) await win.evaluate((s) => { document.documentElement.dataset.skin = s }, SKIN)
    await win.waitForSelector('.dv-groupview', { timeout: 30000 })
    await enterSpace(win, 'tangu')
    await win.waitForTimeout(1200)
    if (!(await win.locator('.t2s-search input').first().count().catch(() => 0))) { await win.click('.dv-edge-left').catch(() => {}); await win.waitForTimeout(700) }
    // 会话行可能被收起的侧栏盖着(hidden):直接派发点击
    const row = win.locator(`.t2s-srow[data-sel-id="${SESSION.id}"]`).first()
    await row.waitFor({ state: 'attached', timeout: 15000 })
    await row.dispatchEvent('click')
    await win.waitForTimeout(1200)
    const names = await win.evaluate(async () => (await window.amadeus.listPlugins()).map((p) => p.id))
    if (!names.includes('fx-anki')) throw new Error(`fixture add-on not listed: ${names.join(',')}`)
    stub.script([
      { type: 'token', payload: { delta: '好的，我把「日语 N2」这副卡组推回 Anki。' } },
      { type: 'tool_call', payload: { id: 'c1', name: 'anki_sync', arguments: JSON.stringify({ deck: '日语 N2', direction: 'push' }) } },
      { type: 'approval_request', payload: {
        approvalId: 'ap1', name: 'anki_sync', arguments: JSON.stringify({ deck: '日语 N2', direction: 'push' }), toolCallId: 'c1',
        preview: 'anki_sync {"deck":"日语 N2","direction":"push"}', reason: { kind: 'mode', mode: 'auto-edit' },
        addon: { package: 'fx-anki', id: 'fx-anki', extends: [BASE] },
      } },
      { type: '__hold' },
    ])
    const ta = win.locator('.t2c-ta').first()
    await waitFor(() => ta.isEnabled(), 20000)
    await ta.click()
    await ta.fill('把日语 N2 推回 Anki')
    await win.keyboard.press('Enter')
    const card = win.locator('.approval-card', { has: win.locator('[data-approval-addon]') }).first()
    await card.waitFor({ timeout: 20000 })
    await win.waitForTimeout(800)
    await card.screenshot({ path: path.join(OUT, `6-approval-${LOOK}.png`) })
    await win.screenshot({ path: path.join(OUT, `6-approval-window-${LOOK}.png`) })
    console.log('approval line:', await win.locator('[data-approval-addon]').first().textContent())
  } finally {
    if (app) await app.close().catch(() => {})
    await stub.close?.()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

async function main() {
  if (!MIN) throw new Error('ADDON_ENGINE_MIN_APP_VERSION not found')
  for (const f of [ENGINE, path.join(ROOT, 'out', 'main')]) if (!fs.existsSync(f)) throw new Error(`missing ${f}: build tangu-agent and desktop first`)
  fs.mkdirSync(OUT, { recursive: true })
  if (PART !== 'approval') await shootSettings()
  if (PART !== 'settings') await shootApproval()
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
