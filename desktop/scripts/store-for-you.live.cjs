/** The store's "For you" group in the real window: compiled Electron -> real standalone engine -> the model the harness was given.
 * Run through live-harness --only storepicksui [--offer-catalog <items.json>] after building tangu-agent and desktop.
 * The shortlist is made by the engine from conversation titles seeded here. Shows the group, settings, "Not interested",
 * Undo, the switch, everyday words in the search box, and the plugin card Muse sends from the same list. Nothing is installed. */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const electron = require('./lib/launch-electron.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')
const ROOT = path.resolve(__dirname, '..')
const { TANGU_OFFER_OUT: OUT, TANGU_BACKEND_URL: base, TANGU_OFFER_TOKEN: token, TANGU_OFFER_MODEL: MODEL, TANGU_OFFER_WORKSPACE: workspace, TANGU_OFFER_CLOUD: cloudUrl } = process.env
const TITLES = ['周三组会记录整理', '客户电话会纪要', '周会录音整理', '考研英语第 12 组单词', '考研英语第 13 组单词', '专业课名词解释速记', '读三篇城市更新的论文', '论文第二章引用核对', '概率论公式推导', '答辩提纲梳理']
async function api(p, method = 'GET', body) {
  const r = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  assert.ok(r.ok, `${method} ${p}: ${r.status}`)
  return r.json()
}
async function until(run, ms, what) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) { const v = await run(); if (v) return v }
  throw new Error(`Timed out: ${what}`)
}
async function main() {
  assert.ok(OUT && base && token && MODEL && cloudUrl, 'Run through the live harness')
  const home = path.join(OUT, 'for-you-shell'), shots = path.join(OUT, 'for-you-shots'), checks = []
  let finished = false
  const check = (name, ok) => { checks.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`) }
  fs.mkdirSync(shots, { recursive: true })
  for (const dir of ['userdata', 'userdata-dev']) {
    fs.mkdirSync(path.join(home, dir), { recursive: true })
    fs.writeFileSync(path.join(home, dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: base, token, cloudUrl, defaultWorkspaceDir: workspace }))
  }
  for (const title of TITLES) { // only titles someone typed or the Historian wrote are sent
    const { session } = await api('/agent/sessions', 'POST', { title, model_id: MODEL })
    await api(`/agent/sessions/${session.id}`, 'PATCH', { title, title_source: 'user' })
  }
  const { outcome } = await api('/agent/store/picks/refresh', 'POST'), list = (await api('/agent/store/picks')).picks
  check('the engine made a list', outcome === 'made' && list.length >= 3)
  let app
  try {
    app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: path.join(home, 'shell') } })
    const win = await app.firstWindow(); win.setDefaultTimeout(30_000)
    let store
    const boot = async (theme) => {
      await win.evaluate((t) => { for (const [k, v] of Object.entries({ tangu_locale: 'zh', forsion_theme_pref: t, forsion_default_space: 'tangu', forsion_tangu_onboarding_done: '1' })) localStorage.setItem(k, v) }, theme)
      await win.reload(); await win.waitForTimeout(1500)
      const skip = win.getByText('跳过引导', { exact: true }); if (await skip.count()) await skip.first().click()
      await win.waitForSelector('.dv-groupview:visible'); await enterSpace(win, 'tangu')
    }
    const openStore = async () => {
      await win.getByRole('button', { name: '商店', exact: true }).first().click()
      store = await until(async () => { for (const w of app.windows()) if (!w.isClosed() && await w.locator('.mk-body:visible').count().catch(() => 0)) return w }, 30_000, 'the store')
      store.setDefaultTimeout(30_000); await store.locator('.mk-card-title:visible').first().waitFor()
      await store.evaluate(() => document.fonts.ready)
    }
    const shot = async (page, name) => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
    await win.waitForSelector('#root'); await boot('light'); await openStore()
    const group = store.locator('[data-for-you]'), cards = group.locator('.mk-card-title')
    await group.waitFor()
    const names = await cards.allTextContents()
    check('the group shows the list in its order, with reasons', names.length === Math.min(4, list.length) && await group.locator('[data-for-you-why]').first().textContent() === list[0].reason)
    await shot(store, '1-for-you')
    await group.locator('.mk-card').first().hover(); await shot(store, '1-for-you-hover')
    await group.locator('[data-for-you-dismiss]').first().click()
    await until(async () => !(await cards.allTextContents()).includes(names[0]), 10_000, 'the turned-down card leaves')
    check('Not interested is kept by the engine', (await api('/agent/store/picks')).dismissed.length === 1)
    await group.locator('[data-for-you-settings]').click()
    const dialog = store.locator('[data-for-you-dialog]'); await dialog.waitFor(); await shot(store, '2-settings')
    await dialog.locator('[data-for-you-restore]').click(); await dialog.locator('[data-for-you-restore]').waitFor({ state: 'detached' })
    check('Suggest again brings it back', (await cards.allTextContents())[0] === names[0])
    await dialog.locator('[data-for-you-switch]').click(); await group.waitFor({ state: 'detached' })
    check('switched off: no group, and the engine knows', (await api('/agent/store/picks')).on === false); await shot(store, '3-switched-off')
    await dialog.locator('[data-for-you-switch]').click(); await group.waitFor()
    await store.getByRole('button', { name: '完成', exact: true }).click()
    const search = store.locator('.mk-search input')
    await search.fill('背单词'); await store.waitForTimeout(600)
    check('everyday words find a plugin', (await store.locator('.mk-card-title:visible').allTextContents()).some((n) => /Flashcard/i.test(n))); await shot(store, '4-search')

    if (store !== win) await store.close()
    await boot('dark'); await openStore(); await store.locator('[data-for-you]').waitFor(); await shot(store, '5-for-you-dark')
    await store.locator('.mk-search input').fill('背单词'); await store.waitForTimeout(600); await shot(store, '6-search-dark')
    if (store !== win) await store.close()

    // Muse, from the same list
    await api('/agent/special/config', 'POST', { muse: { enabled: true, modelId: MODEL, mode: 'ask', heartbeatMinutes: 1, supervisorPollMinutes: 1, maxIterationsPerCycle: 12, maxRestartsPerWindow: 3 } })
    const sent = await until(async () => (await api('/agent/special/muse/cards?status=pending')).cards?.find((c) => c.kind === 'plugin'), 300_000, 'a card from Muse').catch(() => null)
    await api('/agent/special/config', 'POST', { muse: { enabled: false } })
    check('Muse sent the first plugin on the list', sent?.payload?.item?.id === list[0].id)
    for (const theme of sent ? ['dark', 'light'] : []) {
      await boot(theme)
      const muse = win.locator('.t2o-row', { has: win.locator('.t2o-name', { hasText: /^(Muse|卜算子)$/ }) }).first(), closed = win.locator('.dv-edge-left[aria-pressed="false"]:visible')
      await closed.or(muse).first().waitFor()
      if (!(await muse.isVisible())) await closed.click()
      await muse.click(); const card = win.locator('.mk-chat-card:visible').last(); await card.waitFor()
      await win.waitForTimeout(1500); await card.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' })); await shot(win, `7-muse-${theme}`)
    }
    finished = true
  } catch (e) {
    for (const [i, w] of (app?.windows() ?? []).entries()) await w.screenshot({ path: path.join(shots, `failed-${i}.png`) }).catch(() => {})
    throw e
  } finally {
    fs.writeFileSync(path.join(OUT, 'for-you-ui.json'), JSON.stringify({ finished, checks }, null, 2)); await app?.close()
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
