#!/usr/bin/env node
/**
 * 收件箱「拓展提议」卡的真宿主检查(插件拓展第 3 期 C5,2026-12-11)。不进 check:addons,不改 market-addons.check.cjs。
 *
 * 链路全是真的:本机临时服务端(c4-bed,开关开着)× 本仓 tangu-agent 构建出来的 standalone 引擎(真 routes/inbox.ts 的 parseThread,
 * 不是 stub-engine)× 构建好的 desktop(外部模式连那个引擎;没有 Extend,收件箱走引擎那一份)。
 *   1. mori 给 demo-lin 的 Flashcards 提一个拓展(真 POST /market/proposals,带说明和自述的挂接)→ 服务端给 lin 发一封广播;
 *   2. lin 的引擎拉广播:GET /agent/inbox 里那封的 thread 是 addon-proposal(引擎核过、重建的那份);
 *   3. lin 的桌面(中文)在收件箱里点开 → 卡:未经平台审核、谁提的 / 给哪个插件 / 拓展名 / 挂在哪里 → 点「推荐」→ 服务端那条提议变成 recommended;
 *   4. kai 再提一个,lin 的桌面(英文)点开 →「婉拒」写一句话 → 服务端 declined、带那句话;
 *   5. mori 的引擎 + 桌面(中文):收到「推荐了」那封 → 只读的提议人卡,没有推荐 / 婉拒 / 屏蔽。
 * `--off`(先 `node flag.mjs off`):lin 的新桌面拉到同样的信,卡不挂、按钮一个没有,信照普通消息显示。
 *
 * 环境变量:ADDONS_SERVER=http://127.0.0.1:<C4_API_PORT>  ADDONS_FIXTURES=<C4_STATE>(tokens.json / ids.json)
 *          [ADDONS_ENGINE=<tangu-agent 检出>,缺省 ../../tangu-agent;要先 npm run build]
 * 参数:--out=<目录>(截图与 result.json)[--app=<desktop 目录>,缺省本目录,要先 npm run build] [--off] [--keep]
 * 真窗口要上锁:node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what=addon-proposals --eta=6 -- npm run check:addon-proposals -- --out=…
 * 指向 *.forsion.net 的请求一律取消并列出。台架账号、令牌都是 c4-bed 种出来的夹具。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const net = require('net')
const { spawn } = require('child_process')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const arg = (name) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null }
const OFF = process.argv.includes('--off')
const KEEP = process.argv.includes('--keep')
const OUT = path.resolve(arg('out') || path.join(os.tmpdir(), 'forsion-addon-proposals'))
const APP = path.resolve(arg('app') || path.join(__dirname, '..'))
const SERVER = (process.env.ADDONS_SERVER || '').replace(/\/+$/, '')
const FIXTURES = process.env.ADDONS_FIXTURES || ''
const ENGINE = path.resolve(process.env.ADDONS_ENGINE || path.join(__dirname, '..', '..', 'tangu-agent'))
const LOCAL_TOKEN = 'addon-proposals-local'
if (!SERVER || !FIXTURES) { console.error('要 ADDONS_SERVER 和 ADDONS_FIXTURES(c4-bed 的 C4_STATE)'); process.exit(2) }
if (/:3001\b/.test(SERVER)) { console.error('3001 是开发者自己的服务端,不用它'); process.exit(2) }
if (!fs.existsSync(path.join(APP, 'out/main/main.js'))) { console.error(`缺 ${APP}/out/main/main.js —— 先 npm run build`); process.exit(2) }
if (!fs.existsSync(path.join(ENGINE, 'dist/standalone/main.js'))) { console.error(`缺 ${ENGINE}/dist/standalone/main.js —— 先在 tangu-agent 里 npm run build`); process.exit(2) }
fs.mkdirSync(OUT, { recursive: true })
const T = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'tokens.json'), 'utf8'))
const IDS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'ids.json'), 'utf8'))
const JSZip = require('jszip')

const results = []
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail: ok ? undefined : detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${String(detail || '').slice(0, 1500)}`}`) }
const waitFor = async (fn, timeout = 10000, step = 200) => { const end = Date.now() + timeout; while (Date.now() < end) { try { if (await fn()) return true } catch { /* 再等 */ } await new Promise((r) => setTimeout(r, step)) } return false }
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

async function api(who, method, p, body) {
  const r = await fetch(`${SERVER}/api${p}`, { method, headers: { Authorization: `Bearer ${T[who].token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: await r.json().catch(() => null) }
}
/** 提一个拓展(真的 multipart);包名每次随机,重跑不撞「婉拒后 7 天才能再提」。 */
async function propose(who, name, message, hooks) {
  const id = `c5-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Math.random().toString(36).slice(2, 8)}`
  const z = new JSZip()
  z.file('manifest.json', JSON.stringify({ id, name, version: '0.1.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards' }, overlay: { commands: { [`${id}.open`]: { title: { zh: `打开${name}`, en: `Open ${name}` } } } } }, null, 2))
  z.file('main.js', `export default { /* ${id} */ }`)
  const fd = new FormData()
  for (const [k, v] of Object.entries({ publish: 'false', parents: JSON.stringify({ flashcards: IDS.flashcards }), message, hooks: JSON.stringify(hooks) })) fd.append(k, v)
  fd.append('zip', new Blob([await z.generateAsync({ type: 'nodebuffer' })], { type: 'application/zip' }), `${id}.zip`)
  const r = await fetch(`${SERVER}/api/market/proposals`, { method: 'POST', headers: { Authorization: `Bearer ${T[who].token}` }, body: fd })
  const j = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`POST /market/proposals → ${r.status} ${JSON.stringify(j)}`)
  return { id: j.proposals[0].id, name, packageId: id }
}

/** 本仓构建的 standalone 引擎,登录成某个夹具账号(拉它的广播)。 */
async function startEngine(who) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `forsion-proposals-engine-${who}-`))
  const port = await freePort()
  const log = fs.openSync(path.join(OUT, `engine-${who}${OFF ? '-off' : ''}.log`), 'w')
  const child = spawn(process.execPath, [path.join(ENGINE, 'dist/standalone/main.js')], {
    cwd: ENGINE, stdio: ['ignore', log, log],
    env: { ...process.env, TANGU_HOME: home, TANGU_DATA_DIR: path.join(home, 'data'), TANGU_PORT: String(port), TANGU_HOST: '127.0.0.1', TANGU_LOCAL_TOKEN: LOCAL_TOKEN, TANGU_CLOUD_URL: SERVER, TANGU_TOKEN: T[who].token, TANGU_SANDBOX: 'none' },
  })
  const url = `http://127.0.0.1:${port}`
  const call = async (method, p, body) => { const r = await fetch(url + p, { method, headers: { Authorization: `Bearer ${LOCAL_TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null) } }
  const up = await waitFor(async () => (await call('GET', '/agent/inbox/unread-count')).status === 200, 40000, 400)
  if (!up) throw new Error(`引擎没起来(${who}),看 ${OUT}/engine-${who}.log`)
  return { who, home, url, pid: child.pid, call, stop: () => new Promise((r) => { if (child.exitCode !== null) return r(); child.once('exit', () => r()); child.kill('SIGTERM'); setTimeout(() => { try { child.kill('SIGKILL') } catch { /* 已经停了 */ } r() }, 5000) }) }
}
/** 拉广播,直到引擎里有这条提议的那封(event 对得上)。回那封(引擎序列化后的原样)。 */
async function pulled(engine, proposalId, event) {
  let hit = null
  await waitFor(async () => {
    await engine.call('POST', '/agent/inbox/pull')
    const r = await engine.call('GET', '/agent/inbox?filter=all&limit=200')
    hit = (r.json?.messages || []).find((m) => m.thread && m.thread.kind === 'addon-proposal' && m.thread.proposalId === proposalId && m.thread.event === event)
    return !!hit
  }, 30000, 1000)
  return hit
}

/** 构建好的桌面,外部模式连 `engine`、账号登录成 `who`(cloudFetch 打台架)。 */
async function launchDesktop(engine, who, lang) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `forsion-proposals-desk-${who}-`))
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl: SERVER, token: T[who].token }))
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: engine.url, token: LOCAL_TOKEN, pluginAddonsEnabled: true }))
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, `--lang=${lang}`, '--use-mock-keychain', APP],
    cwd: APP,
    env: { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: SERVER, TANGU_BACKEND_URL: engine.url, TANGU_HARNESS_QUIET: '1' },
  })
  await app.evaluate(({ session }) => {
    globalThis.c5Blocked = []
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*.forsion.net/*', '*://forsion.net/*'] }, (d, cb) => { globalThis.c5Blocked.push(d.url); cb({ cancel: true }) })
  })
  const win = await app.firstWindow()
  const errors = []
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await win.waitForSelector('#root', { timeout: 40_000 })
  const onboarded = await skipOnboarding(win)
  await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
  await win.waitForTimeout(1500)
  return { app, win, home, errors, onboarded, close: async () => { const blocked = await app.evaluate(() => globalThis.c5Blocked).catch(() => []); await app.close().catch(() => {}); if (!KEEP) fs.rmSync(home, { recursive: true, force: true }); return blocked } }
}
async function openInbox(win) {
  await win.evaluate(() => { const b = [...document.querySelectorAll('button.rb-space')].find((x) => /收件箱|inbox/i.test(x.getAttribute('aria-label') || x.getAttribute('title') || x.textContent || '')); if (b) b.click() })
  await win.waitForTimeout(1200)
}
/** 收件箱里点开标题含 `text` 的那封(收着的组先摊开;没有就点「拉取新消息」)。 */
async function openLetter(win, text) {
  await openInbox(win)
  for (let i = 0; i < 8; i++) {
    for (let k = 0; k < 20; k++) {
      const shut = win.locator('.t2sw-plug-list .t2sw-plug-ghead[aria-expanded="false"], .t2sw-plug-list .t2s-viewmore').first()
      if (!(await shut.count())) break
      await shut.click().catch(() => {}); await win.waitForTimeout(80)
    }
    const row = win.locator('.t2sw-plug-list .t2s-srow', { hasText: text }).first()
    if (await row.count()) {
      await row.click().catch(() => {})
      if (await waitFor(async () => (await win.locator('.ibx-reader-title', { hasText: text }).count()) > 0, 3000, 150)) return true
    }
    const pull = win.locator('button', { hasText: /拉取新消息|Check for new/ }).first()
    if (await pull.count()) await pull.click().catch(() => {})
    await win.waitForTimeout(1200)
  }
  return false
}
const readCard = (win, id) => win.evaluate((id) => {
  const c = document.querySelector(`[data-addon-proposal="${id}"]`)
  if (!c) return null
  return {
    role: c.getAttribute('data-proposal-role'), status: c.getAttribute('data-proposal-status'),
    unreviewed: (c.querySelector('[data-proposal-unreviewed]')?.textContent || '').trim(),
    hooks: (c.querySelector('[data-proposal-hooks]')?.textContent || '').trim(),
    decision: (c.querySelector('[data-proposal-decision]')?.textContent || '').trim(),
    text: (c.textContent || '').replace(/\s+/g, ' ').trim(),
    actions: [...c.querySelectorAll('[data-proposal-action]')].map((b) => b.getAttribute('data-proposal-action')),
  }
}, id)
const shot = async (win, name) => {
  const el = win.locator('.ibx-reader-wrap').first()
  await (await el.count() ? el : win).screenshot({ path: path.join(OUT, `${name}.png`) }).catch(() => {})
}
const anyCard = (win) => win.evaluate(() => ({ cards: document.querySelectorAll('[data-addon-proposal]').length, actions: document.querySelectorAll('[data-proposal-action]').length }))
const pluginIds = (win) => win.evaluate(async () => (await window.amadeus.listPlugins()).map((p) => p.id)).catch(() => null)

async function main() {
  const report = { server: SERVER, app: APP, engine: ENGINE, off: OFF, steps: {} }
  const engines = []
  const feat = await fetch(`${SERVER}/api/features`).then((r) => r.json()).catch(() => ({}))
  try {
    if (OFF) {
      check('PO0 台架开关关着(/features 不报 market_addons)', feat.market_addons !== true, JSON.stringify(feat))
      const lin = await startEngine('lin'); engines.push(lin)
      const rows = await (async () => { await lin.call('POST', '/agent/inbox/pull'); return (await lin.call('GET', '/agent/inbox?filter=all&limit=200')).json?.messages || [] })()
      const letter = rows.find((m) => m.thread && m.thread.kind === 'addon-proposal')
      report.steps.off = { letters: rows.length, letter: letter && { title: letter.title, thread: letter.thread.kind } }
      check('PO1 引擎照样拉到提议信、thread 照样核出来(开关是桌面那头的事)', !!letter, JSON.stringify(report.steps.off))
      if (letter) {
        const d = await launchDesktop(lin, 'lin', 'zh-CN')
        try {
          const opened = await openLetter(d.win, letter.title.slice(0, 18))
          await d.win.waitForTimeout(2500)
          const c = await anyCard(d.win)
          const body = await d.win.evaluate(() => (document.querySelector('.ibx-reader-body')?.textContent || '').trim().slice(0, 200))
          report.steps.off.desktop = { opened, ...c, body, plugins: await pluginIds(d.win) }
          await shot(d.win, 'off-zh-letter')
          check('PO2 服务端开关关着:信照普通消息显示(标题、正文都在),不挂卡、一个按钮都没有', opened && c.cards === 0 && c.actions === 0 && body.length > 0, JSON.stringify(report.steps.off.desktop))
        } finally { report.steps.off.blocked = await d.close() }
      }
      return report
    }
    check('P0 台架开关开着', feat.market_addons === true, JSON.stringify(feat))
    // 1. mori 提一个(说明 + 自述的挂接)
    const p1 = await propose('mori', 'Anki 同步', '把复习结果同步到 Anki。\n只读复习记录，不改你的卡片。', [{ kind: 'command', id: 'flashcards-from-note', where: 'after' }, { text: 'Listens to the review-finished event' }])
    report.steps.p1 = p1
    const lin = await startEngine('lin'); engines.push(lin)
    const e1 = await pulled(lin, p1.id, 'created')
    report.steps.engine = e1 && { title: e1.title, sender_kind: e1.sender_kind, thread: e1.thread }
    check('P1 真引擎拉到广播:GET /agent/inbox 里那封的 thread 是 addon-proposal(引擎核过、按服务端形状重建;未审核、event created、提议人 mori)',
      !!e1 && e1.sender_kind === 'server' && e1.thread.reviewed === false && e1.thread.proposer.name && e1.thread.parent.id === IDS.flashcards && e1.thread.addon.name === p1.name
        && Array.isArray(e1.thread.hooks.reported?.items) && e1.thread.hooks.reported.items.length === 2, JSON.stringify(report.steps.engine))
    // 2. lin 的桌面(中文):点开 → 卡 → 推荐
    {
      const d = await launchDesktop(lin, 'lin', 'zh-CN')
      const s = report.steps.authorZh = {}
      try {
        s.plugins = await pluginIds(d.win)
        s.opened = e1 ? await openLetter(d.win, p1.name) : false
        await waitFor(async () => !!(await readCard(d.win, p1.id))?.status, 10000)
        await d.win.waitForTimeout(800)
        s.card = await readCard(d.win, p1.id)
        await shot(d.win, 'card-zh-author')
        check('P2 lin 的桌面(中文,没有 Extend,信从引擎来):卡挂上 —— 作者那一侧、醒目的「未经平台审核」、谁提的 / 给哪个插件 / 拓展名、挂在哪里、提议人的话;有推荐 / 做进下一版 / 婉拒 / 在商店里看 / 不再收此人的提议',
          !!s.card && s.card.role === 'author' && s.card.status === 'open' && s.card.unreviewed === '未经平台审核' && s.card.text.includes(p1.name) && s.card.text.includes('给「')
            && /叠在 flashcards 上/.test(s.card.hooks) && /改写命令/.test(s.card.hooks) && /提议人自述 2 处/.test(s.card.hooks) && s.card.text.includes('只读复习记录')
            && ['recommend', 'plan', 'decline', 'store', 'block'].every((a) => s.card.actions.includes(a)) && !(s.plugins || []).includes('forsion-extend'), JSON.stringify(s))
        await d.win.locator(`[data-addon-proposal="${p1.id}"] [data-proposal-action="recommend"]`).click()
        await waitFor(async () => (await readCard(d.win, p1.id))?.status === 'recommended', 10000)
        s.after = await readCard(d.win, p1.id)
        s.server = (await api('lin', 'GET', `/market/proposals/${p1.id}`)).json
        await shot(d.win, 'card-zh-author-recommended')
        check('P3 点「推荐」→ 卡上变「作者推荐」、推荐那颗按下了;服务端那条提议是 recommended', s.after?.status === 'recommended' && s.server?.status === 'recommended', JSON.stringify({ after: s.after, server: s.server && { status: s.server.status } }))
        check('P4 主窗没有页面错误', d.errors.length === 0, d.errors.join('\n'))
      } finally { s.blocked = await d.close() }
    }
    // 3. kai 再提一个,lin 的桌面(英文)婉拒
    const p2 = await propose('kai', 'Deck colors', 'Colour each deck differently.', [{ kind: 'view', id: 'deck-list' }])
    report.steps.p2 = p2
    const e2 = await pulled(lin, p2.id, 'created')
    {
      const d = await launchDesktop(lin, 'lin', 'en-US')
      const s = report.steps.authorEn = {}
      try {
        s.opened = e2 ? await openLetter(d.win, p2.name) : false
        await waitFor(async () => !!(await readCard(d.win, p2.id))?.status, 10000)
        await d.win.waitForTimeout(800)
        s.card = await readCard(d.win, p2.id)
        await shot(d.win, 'card-en-author')
        check('P5 英文界面:卡上的字都是英文(拓展名、提议人的话照原样)', !!s.card && s.card.unreviewed === 'Not reviewed by Forsion' && /proposed an add-on for/.test(s.card.text) && !/[一-鿿]/.test(s.card.text.replace(/Flashcards|闪卡/g, '')), JSON.stringify(s.card))
        await d.win.locator(`[data-addon-proposal="${p2.id}"] [data-proposal-action="decline"]`).click()
        await d.win.locator(`[data-addon-proposal="${p2.id}"] [data-proposal-note]`).fill('Colours are coming in the next theme update.')
        await shot(d.win, 'card-en-author-declining')
        await d.win.locator(`[data-addon-proposal="${p2.id}"] [data-proposal-action="decline-send"]`).click()
        await waitFor(async () => (await readCard(d.win, p2.id))?.status === 'declined', 10000)
        s.after = await readCard(d.win, p2.id)
        s.server = (await api('lin', 'GET', `/market/proposals/${p2.id}`)).json
        await shot(d.win, 'card-en-author-declined')
        check('P6 婉拒写一句话 → 服务端 declined、带那句话;卡上显示作者的话', s.after?.status === 'declined' && s.server?.status === 'declined' && s.server?.statusNote === 'Colours are coming in the next theme update.'
          && /Note from the author: Colours are coming/.test(s.after?.text || ''), JSON.stringify({ after: s.after, server: s.server && { status: s.server.status, note: s.server.statusNote } }))
      } finally { s.blocked = await d.close() }
    }
    // 4. mori(提议人)的桌面:收到「推荐了」那封 → 只读卡
    {
      const mori = await startEngine('mori'); engines.push(mori)
      const e3 = await pulled(mori, p1.id, 'recommended')
      const d = await launchDesktop(mori, 'mori', 'zh-CN')
      const s = report.steps.proposer = { engine: e3 && { title: e3.title, event: e3.thread.event, status: e3.thread.status } }
      try {
        s.opened = e3 ? await openLetter(d.win, e3.title.slice(0, 12)) : false
        await waitFor(async () => !!(await readCard(d.win, p1.id))?.status, 10000)
        await d.win.waitForTimeout(800)
        s.card = await readCard(d.win, p1.id)
        await shot(d.win, 'card-zh-proposer')
        check('P7 提议人那封(推荐了):只读卡 —— 说作者推荐了它、有「在商店里看」,没有推荐 / 做进下一版 / 婉拒 / 屏蔽',
          !!s.card && s.card.role === 'proposer' && s.card.status === 'recommended' && s.card.decision === '作者推荐了它。' && JSON.stringify(s.card.actions) === JSON.stringify(['store']), JSON.stringify(s))
      } finally { s.blocked = await d.close() }
    }
    // 指向 *.forsion.net 的请求都被取消了(只列出,不判)
    report.blocked = [report.steps.authorZh?.blocked, report.steps.authorEn?.blocked, report.steps.proposer?.blocked].flat().filter(Boolean)
  } catch (e) {
    console.error(e && e.stack || e)
    check('台架跑完', false, String(e && e.message || e))
  } finally {
    for (const e of engines) { await e.stop(); if (!KEEP) fs.rmSync(e.home, { recursive: true, force: true }) }
    report.results = results
    fs.writeFileSync(path.join(OUT, `result${OFF ? '-off' : ''}.json`), JSON.stringify(report, null, 2))
  }
  return report
}

main().then(() => {
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} PASS → ${path.join(OUT, `result${OFF ? '-off' : ''}.json`)}`)
  process.exit(failed.length ? 1 : 0)
})
