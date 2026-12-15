/**
 * check:iui-plan — the learning-plan through-line of #1097 (IUI-10, design C) in real isolated Electron.
 *
 * Generate → tick two items → type a follow-up → the answer streams in → reopen. Stub engine, replaying two real GPT-6 Luna
 * documents (fixtures/iui-plan.json, from the intelligentusers live run). Checks:
 *  - step 1: a card of ≥3 one-sentence lists is a plan (one plan row, the first unfinished list open, one row per other
 *    list, opens in place, 44px rows on touch); a card that becomes a plan while it streams keeps the ticked checkbox
 *    node and its focus (#1090 07a);
 *  - step 2: the receipt under the user's message, the carried card's status (re-planning → continued below), the
 *    answer card's "continues" + done-items line; after a reopen the same from the messages endpoint; an engine without
 *    receipts shows nothing (absent ≠ unconfirmed); which lists are open never goes to the model; a failed follow-up
 *    offers 重试, which carries the ticks again.
 *  - step 3: old version folded, read-only when opened, live changes flash once, both links land and stay.
 * Shots go to outputs/iui-plan/ (including C-4-versions and C-4n for the two versions together).
 * Run after `npm run build`, under the dev lock:
 *   node ../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="IUI-10 plan check" --eta=5 -- node scripts/iui-plan.check.cjs
 */
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const ROOT = path.resolve(__dirname, '..'), OUT = path.join(ROOT, 'outputs/iui-plan')
fs.mkdirSync(OUT, { recursive: true })
const [T0, T1] = require('./fixtures/iui-plan.json').turns
const D0 = T0.doc, D1 = T1.doc
const OLD = `[data-document-id="${D0.id}"]`, NEW = `[data-document-id="${D1.id}"]`
const W = 1512, H = 950
const SESSION = { id: 's1', title: '线性代数复习计划', summary: '', model_id: 'm1', archived: false, agent_config: null, project_path: '/tmp/iui-plan', project_name: 'Tangu', created_at: '2026-12-11 09:00:00', updated_at: '2026-12-11 09:00:00' }
const argsOf = doc => JSON.stringify({ document: JSON.stringify(doc) })
const t0 = Date.parse('2026-12-11T09:00:00Z')
const user = (id, content, t) => ({ id, role: 'user', content, timestamp: t })
const model = (id, callId, content, doc, t) => ({ id, role: 'model', content, timestamp: t, tool_calls: [{ id: callId, type: 'function', function: { name: 'intelligent_ui', arguments: argsOf(doc) }, ui_content_offset: content.length }], tool_results: [{ tool_call_id: callId, name: 'intelligent_ui', content: `Intelligent UI rendered: ${doc.title}.`, isError: false }] })
const BASE = [user('u1', T0.prompt, t0), model('m1', 'call1', T0.content, D0, t0 + 28000)]
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`) }

async function main() {
  const stub = await startStubEngine({ sessions: [SESSION], messages: BASE, models: [{ id: 'm1', name: 'gpt-6-luna', provider: 'stub', contextWindow: 128000 }] })
  stub.state.uiStateReceipts = true
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-iui-plan-'))
  for (const dir of [path.join(home, 'userdata'), path.join(home, 'userdata-dev')]) {
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'test' }))
  }
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, TANGU_HARNESS_QUIET: '1' } })
  let narrow = false
  try {
    const win = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }, s) => { BrowserWindow.getAllWindows()[0].setContentSize(s.W, s.H) }, { W, H })
    await win.waitForSelector('#root')
    await win.evaluate(version => { localStorage.setItem('forsion_tangu_onboarding_version', version); localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_tangu_onboarding_done', '1') }, require(path.join(ROOT, 'package.json')).version)
    const open = async () => {
      await win.reload()
      for (const label of ['跳过引导', 'Skip']) { const b = win.getByText(label, { exact: true }); if (await b.count()) await b.first().click().catch(() => {}) }
      await win.waitForSelector('.dv-groupview:visible', { timeout: 30000 })
      await enterSpace(win, 'tangu')
      const row = win.locator('.t2s-srow[data-sel-id="s1"]:visible').first()
      const closed = win.locator('.dv-edge-left[aria-pressed="false"]:visible')
      await closed.or(row).first().waitFor({ timeout: 15000 })
      if (await closed.isVisible() && !(await row.isVisible())) await closed.click()
      await row.waitFor({ state: 'visible', timeout: 15000 })
      await row.click({ timeout: 15000 })
      await win.locator(OLD).first().waitFor({ timeout: 20000 })
      await win.waitForTimeout(800)
    }
    await open()
    const shot = async (name, wait = 450) => {
      await win.mouse.move(narrow ? 370 : 1170, narrow ? 300 : 600).catch(() => {})
      await win.waitForTimeout(wait)
      await win.screenshot({ path: path.join(OUT, `${name}.png`), ...(narrow ? { clip: { x: 0, y: 0, width: 375, height: 812 } } : {}) })
      console.log('shot', name)
    }
    // Scroll the chat so `sel`'s top sits `offset` below the scroller's top (one real wheel first releases following).
    const scrollTo = async (sel, offset = 64, last = false) => {
      await win.mouse.move(narrow ? 360 : 1170, narrow ? 300 : 400).catch(() => {}); await win.mouse.wheel(0, -300).catch(() => {}); await win.waitForTimeout(300)
      for (let i = 0; i < 2; i++) {
        await win.evaluate(({ sel, offset, last }) => {
          const all = [...document.querySelectorAll(sel)], el = last ? all.at(-1) : all[0]
          let sc = el?.parentElement
          while (sc && !(sc.scrollHeight > sc.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement
          if (sc) sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - offset
        }, { sel, offset, last })
        await win.waitForTimeout(350)
      }
    }
    const text = sel => win.locator(sel).first().textContent().catch(() => '')

    // —— Step 1: the generated plan ——
    await scrollTo(`${OLD} .iui-title`)
    check('one plan row with the overall count', (await win.locator(`${OLD} .iui-plan-row`).count()) === 1 && (await text(`${OLD} .iui-plan-text`)).includes('已完成 0/27 · 7 天'), await text(`${OLD} .iui-plan-text`))
    check('the first list is open, the six others are one row each', (await win.locator(`${OLD} [data-plan="focus"]`).count()) === 1 && (await win.locator(`${OLD} [data-plan="focus"]`).getAttribute('data-block-id')) === 'day1' && (await win.locator(`${OLD} .iui-list-row[aria-expanded="false"]`).count()) === 6)
    check('one progress bar and one copy / clear pair for the whole plan', (await win.locator(`${OLD} progress`).count()) === 1 && (await win.locator(`${OLD} button[aria-label="复制清单"]`).count()) === 0 && (await win.locator(`${OLD} .iui-plan-tools button`).count()) === 2)
    check('the main action is on the first screen', await win.locator(`${OLD} .t2-suggest-chip`).first().evaluate(el => el.getBoundingClientRect().bottom < innerHeight))
    await shot('C-1')
    const boxes = win.locator(`${OLD} [data-block-id="day1"] input[type=checkbox]`)
    await boxes.nth(0).click(); await win.waitForTimeout(250); await boxes.nth(1).click(); await win.waitForTimeout(300)
    check('ticks move the plan row', (await text(`${OLD} .iui-plan-text`)).includes('已完成 2/27'), await text(`${OLD} .iui-plan-text`))
    await shot('C-2', 700)
    const row = win.locator(`${OLD} [data-block-id="day3"] .iui-list-row`)
    await row.click(); await win.waitForTimeout(450)
    const openH = await win.locator(`${OLD} [data-block-id="day3"] .iui-list-body`).evaluate(el => el.getBoundingClientRect().height)
    check('a row opens in place', (await row.getAttribute('aria-expanded')) === 'true' && openH > 60, `height ${Math.round(openH)}`)
    await row.click(); await win.waitForTimeout(450)
    check('and closes again', (await row.getAttribute('aria-expanded')) === 'false' && (await win.locator(`${OLD} [data-block-id="day3"] .iui-list-body`).evaluate(el => el.getBoundingClientRect().height)) < 2)

    // —— Step 2: the follow-up ——
    stub.state.messages = [...BASE, user('u-r1', T1.prompt, t0 + 120000), model('a-r1', 'call2', T1.content, D1, t0 + 149000)]
    stub.script([{ type: '__hold' }])
    const ta = win.locator('.t2c-ta').first()
    await ta.fill(T1.prompt); await ta.press('Enter')
    await win.waitForTimeout(1500)
    const sent = stub.seen.runs.at(-1)
    const carried = sent?.uiState?.[0]
    check('the follow-up carries the plan\'s ticks', !!carried && carried.documentId === D0.id && carried.checklists.flatMap(c => c.items).filter(i => i.done).length === 2)
    check('which lists are open stays out of what the model gets', !!carried && !JSON.stringify(sent.uiState).includes('"list"') && !JSON.stringify(sent.uiState).includes('expanded'))
    check('receipt under the message', (await text('.t2-iui-carry-line')).includes(`带上了「${D0.title}」的勾选 · 2 项已完成`), await text('.t2-iui-carry-line'))
    check('the carried card says it is being re-planned', (await text(`${OLD} .iui-carry-status`)).includes('正在按勾选进度续排'), await text(`${OLD} .iui-carry-status`))
    const runId = sent?.runId || 'r1'
    // Streams in block by block: one list (flat), then three (a plan). A box ticked and focused before the switch survives it.
    const full = argsOf(D1), at = id => full.indexOf(`{\\"id\\":\\"${id}\\"`)
    stub.emit(runId, [{ type: 'token', payload: { delta: T1.content } }, { type: 'tool_stream', payload: { id: 'call2', name: 'intelligent_ui', delta: full.slice(0, at('day2')) } }])
    await win.locator(`${NEW} [data-block-id="tomorrow"] input[type=checkbox]`).first().waitFor({ timeout: 15000 })
    check('one list arriving is drawn flat', (await win.locator(`${NEW} .iui-plan-row`).count()) === 0)
    const first = win.locator(`${NEW} [data-block-id="tomorrow"] input[type=checkbox]`).first()
    await first.evaluate(el => { el.__iuiMark = 1 })
    await first.click(); await win.waitForTimeout(200)
    stub.emit(runId, [{ type: 'tool_stream', payload: { id: 'call2', name: 'intelligent_ui', delta: full.slice(at('day2'), at('day4')) } }])
    await win.locator(`${NEW} .iui-plan-row`).waitFor({ timeout: 10000 })
    check('three lists make it a plan, still arriving', (await text(`${NEW} .iui-plan-text`)).includes('正在排 · 已到 3 天'), await text(`${NEW} .iui-plan-text`))
    const kept = () => win.locator(`${NEW} [data-block-id="tomorrow"] input[type=checkbox]`).first().evaluate(el => ({ same: el.__iuiMark === 1, checked: el.checked, focused: document.activeElement === el }))
    const k1 = await kept()
    check('the ticked box keeps its node, tick and focus through the switch', k1.same && k1.checked && k1.focused, JSON.stringify(k1))
    check('the first version stays editable while the next one is arriving', await win.locator(`${OLD} input[type=checkbox]`).first().isEnabled())
    // Keep the changed first list in view when the answer completes. Record the real animation,
    // including a replay on reload if there is one, without replacing Element.animate.
    await first.scrollIntoViewIfNeeded()
    const observeFlashes = () => {
      window.__planFlashes = []
      const seen = new WeakSet()
      const sample = () => {
        for (const a of document.getAnimations()) {
          if (a.id !== 'iui10-flash' || seen.has(a)) continue
          seen.add(a)
          window.__planFlashes.push(a.effect.target.dataset.blockId)
        }
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }
    await win.addInitScript(observeFlashes)
    await win.evaluate(observeFlashes)
    stub.finish(runId, [
      { type: 'tool_stream', payload: { id: 'call2', name: 'intelligent_ui', delta: full.slice(at('day4')) } },
      { type: 'tool_call', payload: { id: 'call2', name: 'intelligent_ui', arguments: full } },
      { type: 'tool_result', payload: { id: 'call2', result: `Intelligent UI rendered: ${D1.title}.` } },
      { type: 'done', payload: {} },
    ])
    await win.locator(`${NEW}[data-complete="true"]`).waitFor({ timeout: 15000 })
    await win.waitForTimeout(800)
    const k2 = await kept()
    check('and through completion', k2.same && k2.checked, JSON.stringify(k2))
    const flashes = await win.evaluate(() => window.__planFlashes)
    check('the visible new list flashes once', flashes.filter(id => id === 'tomorrow').length === 1, JSON.stringify(flashes))
    const stubRow = `${OLD} .iui10-stubwrap`
    const toggle = win.locator(`${OLD} .iui10-stub`)
    const latest = win.locator(`${OLD} .iui10-link`)
    const verify = async (tag) => {
      check(`${tag}: receipt under the message`, (await text('.t2-iui-carry-line')).includes(`带上了「${D0.title}」的勾选 · 2 项已完成`), await text('.t2-iui-carry-line'))
      const summary = await text(stubRow)
      check(`${tag}: version 1 folds to one row and links to version 2`, summary.includes(D0.title) && /第 1 版 ·\s*已有第 2 版/.test(summary)
        && await toggle.getAttribute('aria-expanded') === 'false' && await latest.getAttribute('aria-label') === '跳到最新版（第 2 版）'
        && await win.locator(stubRow).evaluate(el => el.getBoundingClientRect().height < 52)
        && await win.locator(`${OLD} .iui10-body`).evaluate(el => el.inert && el.getBoundingClientRect().height < 2), summary)
      check(`${tag}: the answer title shows version 2 and the carried count`, (await text(`${NEW} .iui10-meta`)).includes('第 2 版 · 接续上一版，带入已完成 2 项'), await text(`${NEW} .iui10-meta`))
      check(`${tag}: and what was done there`, (await text(`${NEW} .iui-carry-history`)).includes('上一版已完成 2 项，不再列出'), await text(`${NEW} .iui-carry-history`))
    }
    await verify('live')
    await scrollTo(stubRow, 80)
    await shot('C-4-versions')
    check('the screenshot shows the old summary and the new version together', await win.locator(`${stubRow}, ${NEW} .iui10-meta`).evaluateAll(els =>
      els.length === 2 && els.every(el => {
        const r = el.getBoundingClientRect(), sc = el.closest('.t2-stream').getBoundingClientRect()
        return r.height > 0 && r.top >= sc.top && r.bottom <= sc.bottom
      })))
    check('the flash leaves no persistent animation', await win.evaluate(() => !document.getAnimations().some(a => a.id === 'iui10-flash')))
    // The lower half of the mockup's C-4: the receipt under the message and the answer card's "continues" lines.
    await scrollTo('.t2-iui-carry', 330, true)
    await shot('C-4b')
    // The two jump links, clicked in the real app: the target message lands in view, and following the bottom must not
    // pull it back down a second later.
    const targetTop = sel => win.locator(sel).first().evaluate(el => {
      const target = el.matches('.iui10-stubwrap') ? el.closest('[id^="tocmsg-"]') : el
      const sc = el.closest('.t2-stream')
      return { top: Math.round(target.getBoundingClientRect().top - sc.getBoundingClientRect().top), scroll: sc.scrollTop, height: sc.clientHeight }
    })
    const landed = async (sel, before) => {
      await win.waitForTimeout(1500); const a = await targetTop(sel); await win.waitForTimeout(1000); const b = await targetTop(sel)
      const inView = p => p.top >= -1 && p.top < p.height * 0.6
      return { ok: Math.abs(before.scroll - a.scroll) > 4 && inView(a) && inView(b) && Math.abs(b.top - a.top) < 4, detail: JSON.stringify({ before, a, b }) }
    }
    await scrollTo(`${NEW} .iui10-meta`, 80)
    const backFrom = await targetTop(stubRow)
    await win.locator(`${NEW} .iui-carry-meta .iui-carry-link`).first().click()
    const back = await landed(stubRow, backFrom)
    check('"back to the original plan" scrolls up to the old plan and stays there', back.ok, back.detail)
    await toggle.click()
    await win.waitForTimeout(450)
    check('the expanded original keeps its ticks, cannot tick or clear, and can still be copied', await win.locator(OLD).evaluate(el =>
      el.querySelectorAll('input[type=checkbox]:checked').length === 2 && !el.querySelector('input[type=checkbox]:enabled')
      && el.querySelector('.iui-plan-tools button:last-child').disabled && !el.querySelector('.iui-plan-tools button:first-child').disabled))
    check('the original receipt is still available when expanded', (await text(`${OLD} .iui-carry-status`)).includes('已带上勾选进度（2 项已完成）') && (await text(`${OLD} .iui-carry-status`)).includes('续排在下方'))
    await shot('C-4')
    await toggle.click()
    await win.waitForTimeout(450)
    const belowFrom = await targetTop(NEW)
    await latest.click()
    const below = await landed(NEW, belowFrom)
    check('the latest link scrolls to version 2 and stays there', below.ok, below.detail)

    // —— Reopen: the same from the messages endpoint; an engine without receipts says nothing ——
    stub.state.uiStateSeen = [{ user_message_id: 'u-r1', cards: [{ callId: 'call1', documentId: D0.id, title: D0.title, lists: 7, done: 2, total: 27, doneLabels: carried ? carried.checklists.flatMap(c => c.items).filter(i => i.done).map(i => i.label) : [] }] }]
    await open()
    await win.locator(`${NEW}[data-complete="true"]`).waitFor({ timeout: 15000 })
    await verify('reopened')
    const replayed = await win.evaluate(() => window.__planFlashes)
    check('reopening history does not flash', replayed.length === 0, JSON.stringify(replayed))
    stub.state.uiStateSeen = undefined
    await open()
    await win.locator(`${NEW}[data-complete="true"]`).waitFor({ timeout: 15000 })
    check('older engine: no receipt and no "not confirmed" after a reopen', (await win.locator('.t2-iui-carry-line').count()) === 0 && (await win.locator('.iui-carry-status').count()) === 0)
    check('no receipt: both cards stay open and editable', !(await toggle.count()) && !(await win.locator('.iui10-meta').count())
      && await win.locator(`${OLD} input[type=checkbox]`).first().isEnabled() && await win.locator(`${NEW} input[type=checkbox]`).first().isEnabled())
    stub.state.uiStateSeen = [{ user_message_id: 'u-r1', cards: [{ callId: 'call1', documentId: D0.id, title: D0.title, lists: 7, done: 2, total: 27, doneLabels: [] }] }]
    await open()
    await win.locator(`${NEW}[data-complete="true"]`).waitFor({ timeout: 15000 })

    // —— 375 wide, touch ——
    const cdp = await win.context().newCDPSession(win)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true })
    try { await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }) } catch { /* not every build */ }
    narrow = true
    await win.evaluate(() => { const s = document.querySelector('.rb-strip'); if (!s) return; let el = s; while (el.parentElement && el.parentElement.getBoundingClientRect().width < 90) el = el.parentElement; el.style.display = 'none' })
    await win.waitForTimeout(1200)
    await win.evaluate(() => { const b = [...document.querySelectorAll('button[aria-label], button[title]')].find(x => /左侧栏/.test(x.getAttribute('aria-label') || x.title || '')); if (b && b.getBoundingClientRect().width) b.click() })
    await win.waitForTimeout(800)
    const coarse = await win.evaluate(() => matchMedia('(pointer: coarse)').matches)
    await scrollTo(stubRow, 56)
    const sizes = await win.locator(stubRow).evaluate(el => {
      const a = el.querySelector('.iui10-stub').getBoundingClientRect(), b = el.querySelector('.iui10-link').getBoundingClientRect()
      return { toggle: a.height, link: b.height, split: b.top >= a.bottom - 1, fits: el.scrollWidth <= el.clientWidth + 1 }
    })
    check('touch: the old row wraps once and both targets are at least 44px', sizes.split && sizes.fits && (!coarse || Math.min(sizes.toggle, sizes.link) >= 43.5), JSON.stringify(sizes))
    await shot('C-4n')
    await toggle.click()
    await win.waitForTimeout(450)
    const rowH = await win.locator(`${OLD} .iui-list-row`).first().evaluate(el => el.getBoundingClientRect().height)
    check('touch: list rows are at least 44px', !coarse || rowH >= 43.5, `coarse=${coarse} height=${rowH}`)
    await scrollTo(`${OLD} .iui-title`, 56)
    await shot('C-2n')
    await toggle.click()
    await scrollTo('.t2-iui-carry', 260, true)
    await shot('C-4bn')

    // —— Retry, clicked in the real app: a follow-up that fails offers 重试 on the plan it carried, and the retry carries
    // that plan's ticks again (they were marked sent with the failed run) ——
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); narrow = false
    await win.waitForTimeout(800)
    const runsBefore = stub.seen.runs.length
    stub.script([{ type: 'error', delay: 200, payload: { error: 'upstream 400: bad request', aborted: false, content: '' } }])
    await ta.fill('再细一点'); await ta.press('Enter')
    const carriesNew = run => !!run?.uiState?.some(c => c.documentId === D1.id)
    const failedRun = await (async () => { for (let i = 0; i < 20 && stub.seen.runs.length === runsBefore; i++) await win.waitForTimeout(250); return stub.seen.runs.at(-1) })()
    check('a follow-up carries the answer plan\'s tick', carriesNew(failedRun) && stub.seen.runs.length === runsBefore + 1)
    const retry = win.locator(`${NEW} .iui-carry-status .iui-carry-mini`)
    await retry.first().waitFor({ timeout: 10000 }).catch(() => {})
    check('the failed follow-up offers 重试 on that plan', (await retry.count()) === 1 && (await text(`${NEW} .iui-carry-status`)).includes('重试'), await text(`${NEW} .iui-carry-status`))
    stub.script([{ type: '__hold' }])
    if (await retry.count()) await retry.first().click()
    for (let i = 0; i < 20 && stub.seen.runs.length === runsBefore + 1; i++) await win.waitForTimeout(250)
    const retried = stub.seen.runs.at(-1)
    check('重试 starts one new run that carries the ticks again', stub.seen.runs.length === runsBefore + 2 && carriesNew(retried), JSON.stringify({ runs: stub.seen.runs.length - runsBefore, message: retried?.message?.slice(0, 20), cards: retried?.uiState?.map(c => c.documentId) }))
  } finally {
    await app.close().catch(() => {}); await stub.close(); fs.rmSync(home, { recursive: true, force: true })
  }
  const failed = results.filter(r => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? ` — failed: ${failed.map(f => f.name).join('; ')}` : ''}`)
  process.exit(failed.length ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
