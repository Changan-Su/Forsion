/**
 * 界面锚点原型(frontend/src/amadeus/plugins/viewAnchors.ts)的真机台架:
 * 真 Electron × 真闪卡插件(复习台用 innerHTML 整块重画)× 隔离 TANGU_HOME / user-data-dir(不碰 ~/.forsion-dev 和安装版)。
 *
 * 模块没接进产品:台架用 esbuild 现打成 IIFE,evaluate 进复习台所在的页面,对闪卡视图根
 * `[data-plugin-view-host][data-guide-owner="flashcards"]` 建一份锚点宿主,替一个假想的「朗读」拓展挂三样:
 *   ① .fc-hdr 末尾一个按钮(insert,位置 end)
 *   ② .fc-rate 开头一个小标(insert,位置 start;评分区翻面后才出现)
 *   ③ 「显示答案」按钮的点击(on),回调里读卡片正面的字(text)
 * 然后真点翻面 / 评分若干张卡,量:
 *   - 每次重画后按钮恰好一个;宿主放回次数 = 重画次数(重画数在页面里给 .fc-root 的 innerHTML setter 打点,独立于模块)
 *   - 观察回调次数(没打转:约等于重画数,--nc=noignore 时翻倍)
 *   - 重画 → 放回的延迟;按 rAF 逐帧采样,按钮数 ≠ 1 的帧数(应为 0,即用户看不到闪)
 *   - 评分区挂件:翻面前「还没出现」、翻面后挂上;不翻面硬刷新若干次仍是「还没出现」
 *   - 撤销后文档里没有拓展节点;CDP 读视图根上的监听,与挂之前逐条相同;再重画计数不动
 *
 * 用法:npm run build && node scripts/view-anchors.electron.cjs [--cards 25] [--flips 20] [--refresh 12] [--nc=noremount|noignore] [--keep]
 *   负对照:--nc=noremount 必须在「恰好一个」上红;--nc=noignore 必须在「回调数 ≈ 重画数」上红。
 *   产物:<tmp>/forsion-view-anchors/<nc|main>/result.json 与截图。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const esbuild = require('esbuild')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.join(__dirname, '..')
const REPO = path.resolve(ROOT, '../..')
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt }
const NC = (process.argv.find((a) => a.startsWith('--nc=')) || '').slice(5) || null
const KEEP = process.argv.includes('--keep')
const CARDS = Number(arg('cards', 25))
const FLIPS = Number(arg('flips', 20))
const REFRESHES = Number(arg('refresh', 12))
const PLUGIN_SRC = process.env.FLASHCARDS_PLUGIN || [
  path.join(REPO, 'Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  path.join(REPO, '../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  path.join(REPO, '../../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
].find((p) => fs.existsSync(path.join(p, 'manifest.json')))
const OUT = path.join(os.tmpdir(), 'forsion-view-anchors', NC || 'main')
fs.mkdirSync(OUT, { recursive: true })

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail: detail == null ? undefined : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail != null ? '  | ' + String(detail).slice(0, 240) : ''}`)
}

function bundleModule() {
  const r = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'frontend/src/amadeus/plugins/viewAnchors.ts')],
    bundle: true, format: 'iife', globalName: '__viewAnchorsMod', write: false, target: 'chrome120', logLevel: 'silent',
  })
  // evaluate 把字符串当表达式在函数作用域里跑:包一层箭头函数,再显式挂到 window 上
  return `(() => {\n${r.outputFiles[0].text}\nwindow.__viewAnchorsMod = __viewAnchorsMod\n})()`
}

function writeFixture(home) {
  const pluginDir = path.join(home, 'plugins', 'flashcards')
  fs.mkdirSync(pluginDir, { recursive: true })
  for (const f of ['main.js', 'manifest.json', 'icon.png', 'README.md', 'CHANGELOG.md']) {
    const src = path.join(PLUGIN_SRC, f)
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(pluginDir, f))
  }
  for (const d of ['skills', 'spaces']) if (fs.existsSync(path.join(PLUGIN_SRC, d))) fs.cpSync(path.join(PLUGIN_SRC, d), path.join(pluginDir, d), { recursive: true })
  const vault = path.join(home, 'vault')
  const work = path.join(vault, 'Plugins', 'flashcards')
  fs.mkdirSync(work, { recursive: true })
  const deckRel = 'Plugins/flashcards/Anchor test.deck.md'
  const lines = ['---', 'deck: Anchor test', 'fsrs: {}', '---', '']
  for (let i = 1; i <= CARDS; i++) lines.push(`<!-- card:c${i} -->`, `Q: Question ${i}`, `A: Answer ${i}`, '')
  fs.writeFileSync(path.join(vault, deckRel), lines.join('\n'))
  fs.writeFileSync(path.join(work, '.deck-index.json'), JSON.stringify({ decks: [{ path: deckRel, name: 'Anchor test', cards: CARDS, due: 0, fresh: CARDS, nextDue: null, touched: Date.now() }] }, null, 2))
  const udDev = path.join(home, 'userdata-dev')
  fs.mkdirSync(udDev, { recursive: true })
  fs.writeFileSync(path.join(udDev, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  return { vault }
}

/** 命令面板跑「记忆闪卡:打开复习台」 */
async function openReview(win) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await win.keyboard.press('Meta+K')
    await win.waitForTimeout(500)
    await win.keyboard.type('打开复习台', { delay: 20 })
    await win.waitForTimeout(700)
    await win.keyboard.press('Enter')
    const ok = await win.waitForSelector('[data-plugin-view-host][data-guide-owner="flashcards"] .fc-root .fc-hdr', { timeout: 8000 }).then(() => true, () => false)
    if (ok) return true
    await win.keyboard.press('Escape').catch(() => {})
    await win.waitForTimeout(800)
  }
  return false
}

const pageState = (win) => win.evaluate(() => window.__va.snapshot())

async function hostListeners(cdp) {
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'document.querySelector(\'[data-plugin-view-host][data-guide-owner="flashcards"]\')' })
  if (!result.objectId) return null
  const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })
  await cdp.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => {})
  return listeners.map((l) => `${l.type}:${l.useCapture ? 'capture' : 'bubble'}:${l.scriptId}:${l.lineNumber}:${l.columnNumber}`).sort()
}

const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] }

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) { console.error('缺 out/main/main.js —— 先跑 npm run build'); process.exit(1) }
  if (!PLUGIN_SRC) { console.error('找不到闪卡插件源(Forsion-Instrumentality-Project/forsion-plugin-flashcards),或设 FLASHCARDS_PLUGIN'); process.exit(1) }
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_SRC, 'manifest.json'), 'utf8'))
  const code = bundleModule()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-anchors-'))
  writeFixture(home)
  const stub = await startStubEngine({ sessions: [], messages: [] })
  let app
  let win
  const report = { nc: NC, plugin: { id: manifest.id, version: manifest.version }, cards: CARDS, flips: FLIPS, home }
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT],
      cwd: ROOT,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
    })
    win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 40_000 })
    await skipOnboarding(win)
    await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
    await win.waitForTimeout(1500)

    const opened = await openReview(win)
    check('T0 命令面板打开闪卡复习台,视图根恰好一个', opened && (await win.locator('[data-plugin-view-host][data-guide-owner="flashcards"]').count()) === 1)
    if (!opened) { await win.screenshot({ path: path.join(OUT, 'no-review.png') }); throw new Error('复习台没打开') }
    const session = await win.waitForSelector('.fc-root .fc-flip .fc-btn', { timeout: 15000 }).then(() => true, () => false)
    check('T0b 卡组进了复习队列(看到「显示答案」)', session)
    if (!session) { await win.screenshot({ path: path.join(OUT, 'no-session.png') }); throw new Error('复习队列是空的') }

    const cdp = await win.context().newCDPSession(win)
    const listenersBefore = await hostListeners(cdp)

    await win.evaluate(code)
    await win.evaluate(({ nc, version }) => {
      const host = document.querySelector('[data-plugin-view-host][data-guide-owner="flashcards"]')
      const log = { sets: [], passes: [], frames: 0, badFrames: 0, badSamples: [], errors: [], clicks: [], nextFrame: 0, nextFrameBad: 0 }
      const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')
      Object.defineProperty(Element.prototype, 'innerHTML', {
        configurable: true,
        get() { return desc.get.call(this) },
        set(v) {
          if (this.classList && this.classList.contains('fc-root') && host.contains(this)) {
            log.sets.push(performance.now())
            // 这次重画之后的下一帧(rAF 在绘制之前跑):按钮必须恰好一个,否则用户会看到一闪
            requestAnimationFrame(() => { log.nextFrame++; if (host.querySelectorAll('[data-test-speak]').length !== 1) log.nextFrameBad++ })
          }
          desc.set.call(this, v)
        },
      })
      const faults = nc === 'noremount' ? { noRemount: true } : nc === 'noignore' ? { noIgnoreOwn: true } : undefined
      const va = window.__viewAnchorsMod.createViewAnchors(host, {
        version,
        faults,
        onError: (e) => log.errors.push({ owner: e.owner, id: e.id, kind: e.kind, msg: String((e.error && e.error.message) || e.error) }),
        onPass: (i) => log.passes.push(i),
      })
      const s = va.scope('speak-addon')
      const btn = document.createElement('button')
      btn.className = 'fc-btn ghost sm'
      btn.textContent = '朗读'
      btn.dataset.testSpeak = ''
      s.insert('.fc-hdr', btn, { id: 'speak', position: 'end' })
      const mark = document.createElement('span')
      mark.className = 'fc-muted'
      mark.textContent = '♪'
      mark.dataset.testRate = ''
      s.insert('.fc-rate', mark, { id: 'rate', position: 'start' })
      s.on('.fc-flip .fc-btn', 'click', () => { log.clicks.push(s.text('.fc-card .fc-face')) }, { id: 'flip' })
      let sampling = true
      const tick = () => {
        if (!sampling) return
        log.frames++
        const n = host.querySelectorAll('[data-test-speak]').length
        if (n !== 1) { log.badFrames++; if (log.badSamples.length < 10) log.badSamples.push({ at: performance.now(), n }) }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      window.__va = {
        va, s, log,
        stopSampling: () => { sampling = false },
        snapshot: () => ({
          stats: va.stats(),
          hooks: va.hooks(),
          speak: host.querySelectorAll('[data-test-speak]').length,
          speakInHdr: host.querySelectorAll('.fc-hdr > [data-forsion-addon] > [data-test-speak]').length,
          rateMarks: host.querySelectorAll('[data-test-rate]').length,
          rateFirst: !!host.querySelector('.fc-rate > [data-forsion-addon]:first-child > [data-test-rate]'),
          sets: log.sets.length,
          frames: log.frames,
          badFrames: log.badFrames,
          errors: log.errors.length,
          front: !!host.querySelector('.fc-flip .fc-btn'),
          back: !!host.querySelector('.fc-rate'),
          markers: document.querySelectorAll('[data-forsion-addon]').length,
        }),
      }
    }, { nc: NC, version: manifest.version })

    const listenersDuring = await hostListeners(cdp)
    let st = await pageState(win)
    check('T1 挂上:头部末尾恰好一个按钮', st.speak === 1 && st.speakInHdr === 1, JSON.stringify({ speak: st.speak, inHdr: st.speakInHdr }))
    const rateHook = () => st.hooks.find((h) => h.id === 'rate')
    check('T2a 评分区挂件翻面前「还没出现」', rateHook().state === 'pending' && st.rateMarks === 0, rateHook().state)

    // ── 翻 FLIPS 张卡:翻面 → 看评分区挂上 → 评分 → 等下一张
    const perFlip = []
    const fronts = []
    let flips = 0
    for (; flips < FLIPS; flips++) {
      const front = await win.waitForSelector('.fc-root .fc-flip .fc-btn', { timeout: 10000 }).then(() => true, () => false)
      if (!front) break
      st = await pageState(win)
      const beforeFlip = { speak: st.speak, inHdr: st.speakInHdr, rate: rateHook().state, rateMarks: st.rateMarks }
      fronts.push(await win.locator('.fc-root .fc-card .fc-face').first().textContent())
      await win.locator('.fc-root .fc-flip .fc-btn').first().click()
      await win.waitForSelector('.fc-root .fc-rate', { timeout: 5000 })
      st = await pageState(win)
      const afterFlip = { speak: st.speak, inHdr: st.speakInHdr, rate: rateHook().state, rateMarks: st.rateMarks, rateFirst: st.rateFirst }
      const setsBefore = st.sets
      // 评分用插件自己的键(1-4,键盘监听在 .fc-root 上);鼠标点评分键会被相邻按钮的间隔字挡住,Playwright 判不稳
      await win.locator('.fc-root').first().press('3')
      // 评分是异步落盘(rateBusy),等到 .fc-root 至少再重画一次、且评分区没了
      await win.waitForFunction((n) => window.__va.log.sets.length > n && !document.querySelector('[data-plugin-view-host][data-guide-owner="flashcards"] .fc-rate'), setsBefore, { timeout: 10000 })
      st = await pageState(win)
      perFlip.push({ beforeFlip, afterFlip, afterRate: { speak: st.speak, inHdr: st.speakInHdr, rate: rateHook().state, rateMarks: st.rateMarks } })
    }
    await win.waitForTimeout(300)
    st = await pageState(win)
    check(`T3 翻了 ${flips} 张卡`, flips === FLIPS, `${flips}/${FLIPS}`)
    const one = (x) => x.speak === 1 && x.inHdr === 1
    const allOne = perFlip.every((p) => one(p.beforeFlip) && one(p.afterFlip) && one(p.afterRate)) && st.speak === 1 && st.speakInHdr === 1
    check('T4 每一步之后头部按钮都恰好一个,且就在 .fc-hdr 里', allOne, JSON.stringify(perFlip.find((p) => !(one(p.beforeFlip) && one(p.afterFlip) && one(p.afterRate))) || { final: st.speak, inHdr: st.speakInHdr }))
    const speakHook = st.hooks.find((h) => h.id === 'speak')
    check('T5 宿主放回次数 = 重画次数 + 第一次挂上', speakHook.placements === st.sets + 1, `placements=${speakHook.placements} innerHTML 重画=${st.sets}`)
    const rateOk = perFlip.every((p) => p.beforeFlip.rate === 'pending' && p.beforeFlip.rateMarks === 0 && p.afterFlip.rate === 'attached' && p.afterFlip.rateMarks === 1 && p.afterFlip.rateFirst && p.afterRate.rate === 'pending' && p.afterRate.rateMarks === 0)
    check('T6 评分区挂件:翻面前「还没出现」→ 翻面后挂在开头 → 评分后又「还没出现」,每张都如此', rateOk, JSON.stringify(perFlip.find((p) => !(p.beforeFlip.rate === 'pending' && p.afterFlip.rate === 'attached')) || ''))
    const clicks = await win.evaluate(() => window.__va.log.clicks)
    check('T7 on():每次点「显示答案」都听到,回调里读到的正是那张卡的正面', clicks.length === flips && clicks.every((t, i) => (t || '').trim() === (fronts[i] || '').trim() && /^Question \d+$/.test((t || '').trim())) && new Set(fronts).size > 1,
      `${clicks.length} 次,例 ${JSON.stringify(clicks.slice(0, 3))} / DOM ${JSON.stringify(fronts.slice(0, 3))}`)

    // ── 不翻面,点「刷新」硬重画若干次:评分区挂件仍「还没出现」,不报错
    const setsBeforeRefresh = st.sets
    let refreshed = 0
    for (let i = 0; i < REFRESHES; i++) {
      const front = await win.waitForSelector('.fc-root [data-refresh]', { timeout: 5000 }).then(() => true, () => false)
      if (!front) break
      const n = (await pageState(win)).sets
      await win.locator('.fc-root [data-refresh]').first().click()
      const ok = await win.waitForFunction((k) => window.__va.log.sets.length >= k + 2 && !!document.querySelector('[data-plugin-view-host][data-guide-owner="flashcards"] .fc-flip .fc-btn, [data-plugin-view-host][data-guide-owner="flashcards"] .fc-empty'), n, { timeout: 10000 }).then(() => true, () => false)
      if (ok) refreshed++
    }
    st = await pageState(win)
    check(`T8 不翻面硬刷新 ${refreshed} 次(重画 ${st.sets - setsBeforeRefresh} 次):评分区仍「还没出现」、无错误`, refreshed === REFRESHES && rateHook().state === 'pending' && st.rateMarks === 0 && st.errors === 0 && st.speak === 1,
      `state=${rateHook().state} maxMissRun=${rateHook().maxMissRun} errors=${st.errors}`)

    // ── 没打转、延迟、闪烁
    await win.waitForTimeout(300)
    const log = await win.evaluate(() => { window.__va.stopSampling(); const l = window.__va.log; return { sets: l.sets, passes: l.passes, frames: l.frames, badFrames: l.badFrames, badSamples: l.badSamples, errors: l.errors, nextFrame: l.nextFrame, nextFrameBad: l.nextFrameBad } })
    st = await pageState(win)
    const lat = []
    for (const t of log.sets) {
      const p = log.passes.find((x) => x.at >= t && x.placed > 0)
      if (p) lat.push(p.at - t)
    }
    const s = st.stats
    report.counts = { innerHTMLRedraws: log.sets.length, ...s, speakPlacements: speakHook.placements, ratePlacements: st.hooks.find((h) => h.id === 'rate').placements, rateMaxMissRun: rateHook().maxMissRun }
    report.latencyMs = { n: lat.length, min: pct(lat, 0), p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: pct(lat, 1) }
    report.frames = { sampled: log.frames, withoutExactlyOneButton: log.badFrames, samples: log.badSamples, redrawNextFrames: log.nextFrame, redrawNextFramesBad: log.nextFrameBad }
    report.errors = log.errors
    const ratio = s.callbacks / Math.max(1, log.sets.length)
    check('T9 没打转:重画 ≥ 20 次时,观察回调次数 ≤ 重画次数 × 1.25 + 5(--nc=noignore 时翻倍,应红)', log.sets.length >= 20 && s.callbacks <= log.sets.length * 1.25 + 5, `回调=${s.callbacks} 处理=${s.passes} 忽略=${s.ignored} 重画=${log.sets.length} 比=${ratio.toFixed(2)}`)
    check('T10 逐帧采样:按钮数 ≠ 1 的帧 = 0;每次重画后的下一帧都恰好一个', log.badFrames === 0 && log.nextFrameBad === 0 && log.nextFrame === log.sets.length,
      `连续采样 ${log.frames} 帧坏 ${log.badFrames};重画后下一帧 ${log.nextFrame}/${log.sets.length} 次,坏 ${log.nextFrameBad}`)
    check('T11 没有报错', log.errors.length === 0, JSON.stringify(log.errors.slice(0, 3)))
    console.log(`      延迟(innerHTML 赋值 → 放回):n=${lat.length} min=${report.latencyMs.min?.toFixed(2)} p50=${report.latencyMs.p50?.toFixed(2)} p95=${report.latencyMs.p95?.toFixed(2)} max=${report.latencyMs.max?.toFixed(2)} ms`)
    await win.screenshot({ path: path.join(OUT, 'review-with-addon.png') }).catch(() => {})

    // ── 撤销:没有节点、监听与挂之前相同、再重画计数不动
    await win.evaluate(() => window.__va.va.close())
    const afterClose = await win.evaluate(() => ({ stats: window.__va.va.stats(), markers: document.querySelectorAll('[data-forsion-addon]').length, speak: document.querySelectorAll('[data-test-speak]').length }))
    const listenersAfter = await hostListeners(cdp)
    check('T12a 撤销后文档里没有拓展节点', afterClose.markers === 0 && afterClose.speak === 0, JSON.stringify({ markers: afterClose.markers, speak: afterClose.speak }))
    const added = (listenersDuring || []).filter((l) => !(listenersBefore || []).includes(l))
    check('T12b 挂着时视图根上多一条捕获阶段的 click 监听;撤销后与挂之前逐条相同',
      added.length === 1 && added[0].startsWith('click:capture') && JSON.stringify(listenersBefore) === JSON.stringify(listenersAfter),
      `前 ${listenersBefore?.length} 条 / 挂着 ${listenersDuring?.length} 条(多出 ${added.join(',')}) / 撤销后 ${listenersAfter?.length} 条`)
    const nBefore = (await win.evaluate(() => window.__va.log.sets.length))
    await win.locator('.fc-root [data-refresh]').first().click()
    await win.waitForFunction((k) => window.__va.log.sets.length >= k + 2, nBefore, { timeout: 10000 }).catch(() => {})
    const front = await win.locator('.fc-root .fc-flip .fc-btn').count()
    if (front) { await win.locator('.fc-root .fc-flip .fc-btn').first().click(); await win.waitForTimeout(400) }
    const later = await win.evaluate(() => ({ stats: window.__va.va.stats(), markers: document.querySelectorAll('[data-forsion-addon]').length, clicks: window.__va.log.clicks.length, sets: window.__va.log.sets.length }))
    check('T12c 撤销后再重画、再点「显示答案」:计数不动、没有节点、点击不再回调', front > 0 && JSON.stringify(later.stats) === JSON.stringify(afterClose.stats) && later.markers === 0 && later.clicks === clicks.length && later.sets > nBefore,
      `重画 +${later.sets - nBefore} 点了 ${front ? 1 : 0} 次 回调 ${afterClose.stats.callbacks}→${later.stats.callbacks}`)
    await win.screenshot({ path: path.join(OUT, 'review-after-close.png') }).catch(() => {})
  } catch (e) {
    console.error('\n跑挂了:', e && e.stack ? e.stack : e)
    check('台架跑完', false, e && e.message)
    if (win) await win.screenshot({ path: path.join(OUT, 'crash.png') }).catch(() => {})
  } finally {
    report.results = results
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(report, null, 2))
    if (app) await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    if (!KEEP) fs.rmSync(home, { recursive: true, force: true })
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} PASS${NC ? `  (负对照 --nc=${NC})` : ''}  → ${path.join(OUT, 'result.json')}`)
  process.exit(failed.length ? 1 : 0)
}

main()
