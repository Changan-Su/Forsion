/** #1090 07a: a streaming Intelligent UI card keeps what the user is doing — values, focus, selection, reading position —
 * through token-sized deltas, completion, saving as a widget, cancel and reload. Real isolated Electron + stub engine;
 * never touches installed app data. Usage: npm run build && npm run check:iui-stream
 * Negative control: the same script against a build without the 07a changes goes red on the widget and drift checks. */
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const ROOT = path.resolve(__dirname, '..'), OUT = path.join(ROOT, 'outputs/intelligent-ui-stream')
const dinner = require('./fixtures/intelligent-ui.json').dinner
const SESSION = { id: 's1', title: 'Forsion Intelligent UI', summary: '', model_id: 'm1', archived: false, agent_config: null, project_path: '/tmp/intelligent-ui-demo', project_name: 'Intelligent UI', created_at: '2026-10-09 09:00:00', updated_at: '2026-10-09 09:00:00' }
const answer = i => [`## 第 ${i} 段`, '正文足够长,让聊天列折成好几行,整段对话能往上滚。'.repeat(4), '- 一\n- 二\n- 三', '最后一句。'].join('\n\n')
const HISTORY = Array.from({ length: 12 }, (_, i) => ({ id: `h${i}`, role: i % 2 ? 'model' : 'user', content: i % 2 ? answer(i) : `问题 ${i}`, timestamp: i + 1 }))
// The dinner card with reading matter around its controls: math and code to select, and a long tail that keeps streaming.
const docOf = id => ({ ...dinner, id, blocks: [
  dinner.blocks[0],
  { id: 'read', kind: 'text', markdown: 'Energy is $E=mc^2$ here.\n\n```js\nconst portions = people * 150\n```' },
  ...dinner.blocks.slice(1),
  ...Array.from({ length: 10 }, (_, i) => ({ id: `tail${i}`, kind: 'text', markdown: `尾段 ${i}:${'这一段只是让流多走几秒,真实回答里常见的长说明。'.repeat(5)}` })),
] })
const argsOf = doc => JSON.stringify({ document: JSON.stringify(doc) })
const RENDERED = 'Intelligent UI rendered.'
const savedText = (id, rev) => `${RENDERED}\n${rev > 1 ? 'Updated' : 'Saved'} widget "dinner-plan" (id ${id}, rev ${rev}, saved to you)`
/** Token-sized deltas, as a model streams them. */
function streamed(callId, args, { result = RENDERED, upTo = args.length, hold = false, size = 30, delay = 20 } = {}) {
  const events = []
  for (let i = 0; i < upTo; i += size) events.push({ type: 'tool_stream', payload: { id: callId, name: 'intelligent_ui', delta: args.slice(i, Math.min(upTo, i + size)) }, delay })
  if (hold) return [...events, { type: '__hold' }]
  return [...events, { type: 'tool_call', payload: { id: callId, name: 'intelligent_ui', arguments: args } }, { type: 'tool_result', payload: { id: callId, result } }]
}
const record = (id, callId, args, result) => ({ id, role: 'model', content: '', timestamp: Date.now(), tool_calls: [{ id: callId, type: 'function', function: { name: 'intelligent_ui', arguments: args }, ui_content_offset: 0 }], tool_results: [typeof result === 'string' ? { tool_call_id: callId, name: 'intelligent_ui', content: result, isError: false } : { tool_call_id: callId, name: 'intelligent_ui', ...result }] })
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const results = [], report = {}
  let failed = 0
  const check = (name, ok, detail) => { results.push({ name, ok, detail }); if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  | ${JSON.stringify(detail)}`}`) }
  const stub = await startStubEngine({
    sessions: [SESSION], messages: HISTORY, models: [{ id: 'm1', name: 'Intelligent UI test', provider: 'stub', contextWindow: 128000 }],
    // No widget store in the stub: a saved widget reads as unavailable, so the chat card stays the live one.
    handle: ({ path: p }) => p.startsWith('/agent/widgets') ? { __code: 404, body: { error: 'not found' } } : undefined,
  })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-iui-stream-'))
  for (const dir of [path.join(home, 'userdata'), path.join(home, 'userdata-dev')]) {
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'test' }))
  }
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
  try {
    const win = await app.firstWindow()
    await win.setViewportSize({ width: 1280, height: 820 }).catch(() => {})
    await win.waitForSelector('#root')
    await win.evaluate(version => { localStorage.setItem('forsion_tangu_onboarding_version', version); localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_tangu_onboarding_done', '1') }, require('../package.json').version)
    await win.reload()
    for (const label of ['跳过引导', 'Skip']) { const b = win.getByText(label, { exact: true }); if (await b.count()) await b.first().click().catch(() => {}) }
    const openSession = async () => {
      await win.waitForSelector('.dv-groupview:visible', { timeout: 30000 })
      await enterSpace(win, 'tangu')
      const row = win.locator('.t2s-srow[data-sel-id="s1"]').first()
      if (!await row.isVisible()) await win.locator('.dv-edge-left').click().catch(() => {})
      await row.click({ timeout: 15000 })
      await win.locator('.t2-stream').first().waitFor()
      await sleep(1500)
    }
    await openSession()
    const send = async text => { const ta = win.locator('.t2c-ta').first(); await ta.waitFor({ timeout: 15000 }); await ta.fill(text); await ta.press('Enter') }
    const gap = () => win.evaluate(() => { const s = document.querySelector('.t2-stream'); return Math.round(s.scrollHeight - s.scrollTop - s.clientHeight) })
    const jumpShown = async () => await win.locator('.t2-jump').count() > 0
    const toBottom = async () => { if (await jumpShown()) await win.locator('.t2-jump').first().click(); await sleep(500) }
    const anchor = () => win.evaluate(() => {
      const root = document.querySelector('.t2-stream'), rect = root.getBoundingClientRect()
      const node = [...root.querySelectorAll('[id^="tocmsg-"]')].find(el => el.getBoundingClientRect().bottom > rect.top + 1)
      return { id: node?.id, offset: node ? Math.round(node.getBoundingClientRect().top - rect.top) : null }
    })
    const cardOf = id => win.locator(`.intelligent-ui[data-document-id="${id}"]`)
    const plusOf = card => card.getByRole('button', { name: '用餐人数 +', exact: true })
    const complete = card => card.and(win.locator('[data-complete="true"]')).waitFor({ timeout: 30000 })
    const top = loc => loc.evaluate(el => Math.round(el.getBoundingClientRect().top))

    // ── A. Untouched at the bottom: follows every delta; animations do not pile up. ──
    const argsA = argsOf(docOf('dA'))
    // One sample per frame of the newest card's heading, from the empty placeholder to the finished card.
    await win.evaluate(() => {
      const frames = window.__iuiTitle = []
      const tick = () => {
        const card = [...document.querySelectorAll('.t2-stream .intelligent-ui')].at(-1), h3 = card?.querySelector('.iui-title')
        if (card) {
          const c = card.getBoundingClientRect(), r = h3?.getBoundingClientRect(), css = h3 && getComputedStyle(h3)
          frames.push({ doc: !!card.dataset.documentId, text: h3?.textContent ?? null, skeleton: !!card.querySelector('.iui-skeleton'),
            box: r ? [r.left - c.left, r.top - c.top, r.width, r.height].map(Math.round).join() : null, font: css ? `${css.font} ${css.color} ${css.opacity}` : null,
            moving: [card, h3].some(el => el?.getAnimations().length) })
        }
        if (card?.dataset.complete !== 'true') requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    stub.script(streamed('uiA', argsA))
    await send('A: 计划晚餐')
    const cardA = cardOf('dA')
    await win.locator('.t2-stream .intelligent-ui:not([data-document-id]) > .iui-title').waitFor({ timeout: 15000 })
    await win.waitForTimeout(250) // the reply row fades in after the send animation (sendFlight.ts)
    await win.screenshot({ path: path.join(OUT, 'A-title-before-blocks.png') })
    await cardA.waitFor({ timeout: 15000 })
    const frames = await win.evaluate(() => window.__iuiTitle), arrived = frames.findIndex(f => f.doc)
    const titled = frames.slice(0, arrived).filter(f => f.text !== null), last = titled.at(-1), first = frames[arrived]
    check('A the title shows whole, above the placeholder, before the first block', titled.length > 1 && titled.every(f => f.text === dinner.title && f.skeleton), { frames: titled.length, text: last?.text })
    check('A the title keeps its place and look, without an entrance, when the first block arrives', !!last && first.text === last.text && first.box === last.box && first.font === last.font && !last.moving && !first.moving, { before: last, after: first })
    const gaps = [], anims = []
    while (await cardA.getAttribute('data-complete') !== 'true') {
      gaps.push(await gap())
      // The card's own: everything else on the page (spinners, the streaming dot) is not this change's.
      anims.push(await cardA.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').map(a => a.animationName || a.id || 'anim')))
      await sleep(120)
    }
    await sleep(400)
    const peak = anims.reduce((a, b) => (b.length > a.length ? b : a), [])
    const names = Object.fromEntries([...new Set(peak)].map(n => [n, peak.filter(x => x === n).length]))
    report.follow = { samples: gaps.length, maxGap: Math.max(...gaps), finalGap: await gap(), maxRunningCardAnimations: peak.length, atPeak: names }
    check('A untouched at the bottom: follows token-sized deltas to the end', gaps.length > 10 && Math.max(...gaps) < 40 && report.follow.finalGap < 40, report.follow)
    check('A the card\'s animations stay bounded while blocks stream in', peak.length <= 8, { peak: peak.length, names })

    // ── C. Scrolled up mid-stream: the reading position holds to the end. ──
    stub.script(streamed('uiC', argsOf(docOf('dC'))))
    await send('C: 再来一份')
    const cardC = cardOf('dC')
    await plusOf(cardC).waitFor({ timeout: 15000 })
    const box = await win.locator('.t2-stream').first().boundingBox()
    await win.mouse.move(box.x + box.width / 2, box.y + 200)
    await win.mouse.wheel(0, -700); await sleep(500)
    const before = await anchor()
    await complete(cardC); await sleep(500)
    const after = await anchor()
    check('C scrolled up mid-stream: same message, same offset at the end', before.id === after.id && Math.abs(before.offset - after.offset) <= 4 && await gap() > 100, { before, after })
    await toBottom()

    // ── B. Working in the card mid-stream: values, ticks, node identity, focus, selection; the control does not drift. ──
    stub.script(streamed('uiB', argsOf(docOf('dB')), { delay: 45 }))
    await send('B: 我边看边改')
    const cardB = cardOf('dB'), plusB = plusOf(cardB)
    await plusB.waitFor({ timeout: 15000 })
    await plusB.click(); await plusB.click()
    // Input latency while deltas arrive: event to two frames later, on the control itself.
    const timings = []
    for (let i = 0; i < 12; i++) timings.push(await plusB.evaluate(el => new Promise(resolve => {
      const start = performance.now(), buttons = el.parentElement.querySelectorAll('button'), value = Number(el.parentElement.querySelector('output').textContent)
      ;(value >= 7 ? buttons[0] : buttons[1]).click(); requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)))
    })))
    const streamingAtEnd = await cardB.getAttribute('data-complete') === 'false'
    timings.sort((a, b) => a - b)
    report.latency = { p50: Math.round(timings[5]), p95: Math.round(timings[Math.ceil(timings.length * .95) - 1]), max: Math.round(timings.at(-1)), measuredWhileStreaming: streamingAtEnd }
    check('B local click-to-paint P95 under 100 ms while deltas arrive', streamingAtEnd && report.latency.p95 < 100, report.latency)
    const chicken = cardB.locator('.iui-check-rows label').filter({ hasText: '去骨鸡腿肉' })
    await chicken.waitFor({ timeout: 15000 })
    await chicken.getByRole('checkbox').check()
    await plusB.focus()
    await plusB.evaluate(el => { el.dataset.probe = 'plus' })
    await chicken.getByRole('checkbox').evaluate(el => { el.dataset.probe = 'tick' })
    const plusTop = await top(plusB)
    const select = sel => cardB.evaluate((card, sel) => {
      const host = card.querySelector(sel)
      if (!host) return `missing ${sel}`
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT, { acceptNode: n => n.textContent.trim().length > 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP })
      const node = walker.nextNode(), range = document.createRange()
      if (!node) return `no text in ${sel}`
      range.setStart(node, 0); range.setEnd(node, Math.min(node.textContent.length, 6))
      getSelection().removeAllRanges(); getSelection().addRange(range)
      window.__probeNode = node
      return getSelection().toString()
    }, sel)
    const selected = () => win.evaluate(() => { const s = getSelection(); return { text: s.toString(), same: s.rangeCount > 0 && s.anchorNode === window.__probeNode && window.__probeNode.isConnected } })
    for (const [what, sel] of [['prose', '[data-block-id="intro"] .iui-prose'], ['math', '[data-block-id="read"] .katex-html'], ['code', '[data-block-id="read"] pre']]) {
      const text = await select(sel)
      await sleep(700) // ~23 deltas arrive meanwhile
      const now = await selected()
      check(`B selection in ${what} survives deltas`, now.same && now.text === text, { text, now })
    }
    const valueB = await cardB.locator('output').textContent()
    await plusB.focus()
    await complete(cardB); await sleep(600)
    const stillB = await plusB.evaluate(el => ({ same: el.dataset.probe === 'plus', focused: document.activeElement === el }))
    check('B value, tick and control node survive completion', await cardB.locator('output').textContent() === valueB && await chicken.getByRole('checkbox').evaluate(el => el.checked && el.dataset.probe === 'tick') && stillB.same, { valueB, stillB })
    check('B focus stays on the control through completion', stillB.focused, stillB)
    const plusTopEnd = await top(plusB)
    check('B the control being used does not slide away while the answer grows', Math.abs(plusTopEnd - plusTop) <= 2 && await gap() > 40, { plusTop, plusTopEnd, gap: await gap() })
    check('B the way down is offered once new content passed the bottom', await jumpShown())

    // ── B2. Typing a follow-up ends the pause: the reply is followed to the bottom. ──
    stub.script([{ type: 'token', payload: { delta: '好的,' }, delay: 200 }, ...streamed('uiD', argsOf({ ...dinner, id: 'dD' }), { size: 400, delay: 40 })])
    await send('B2: 那换成六个人')
    await complete(cardOf('dD')); await sleep(800)
    check('B2 a typed follow-up is followed to the bottom, no jump button', await gap() < 40 && !(await jumpShown()), { gap: await gap(), jump: await jumpShown() })

    // ── D. Idle at the bottom: opening a fold in the card grows it without moving what was clicked. ──
    const cardD = cardOf('dD'), fold = cardD.locator('summary').filter({ hasText: '准备顺序' })
    await fold.scrollIntoViewIfNeeded(); await toBottom()
    const atBottom = await gap() < 40
    const inView = await fold.evaluate(el => { const r = el.getBoundingClientRect(), s = document.querySelector('.t2-stream').getBoundingClientRect(); return r.top >= s.top && r.bottom <= s.bottom })
    const foldTop = await top(fold)
    await fold.click(); await sleep(600)
    const foldTopEnd = await top(fold)
    check('D idle at the bottom: a fold opened in the card stays under the pointer', atBottom && inView && Math.abs(foldTopEnd - foldTop) <= 2, { atBottom, inView, foldTop, foldTopEnd })
    await win.locator('.t2c-ta').first().focus(); await sleep(300)

    // ── E. New widget: what was changed while it streamed is still there once the result names the widget. ──
    await toBottom()
    stub.script(streamed('uiE', argsOf(docOf('dE')), { result: savedText('w_s1', 1) }))
    await send('E: 存成小组件')
    const cardE = cardOf('dE'), plusE = plusOf(cardE)
    await plusE.waitFor({ timeout: 15000 })
    await plusE.click(); await plusE.click(); await plusE.focus()
    await plusE.evaluate(el => { el.dataset.probe = 'plusE' })
    await complete(cardE); await sleep(800)
    const e = await plusE.evaluate(el => ({ same: el.dataset.probe === 'plusE', focused: document.activeElement === el, widget: !!el.closest('[data-widget-id="w_s1"]') && !!el.closest('.intelligent-ui').querySelector('.wgt-meta') })).catch(() => ({ same: false }))
    check('E saved widget keeps the value set while streaming', await cardE.locator('output').textContent() === '6', { value: await cardE.locator('output').textContent() })
    check('E saved widget keeps the same control node and focus', e.same && e.focused && e.widget, e)
    await win.locator('.t2c-ta').first().focus()

    // ── F. Updated widget with state already stored: only what was touched while streaming goes over it. ──
    await win.evaluate(() => {
      const entries = JSON.parse(localStorage.getItem('forsion_intelligent_ui_v1') || '[]')
      entries.push({ key: JSON.stringify(['widget', 'w_s2', 1]), state: { values: { main: 'tofu' }, purchased: {}, expanded: {}, vars: {} } })
      localStorage.setItem('forsion_intelligent_ui_v1', JSON.stringify(entries))
    })
    await toBottom()
    stub.script(streamed('uiF', argsOf(docOf('dF')), { result: savedText('w_s2', 2) }))
    await send('F: 改一下那个小组件')
    const cardF = cardOf('dF'), plusF = plusOf(cardF)
    await plusF.waitFor({ timeout: 15000 })
    await plusF.click()
    await complete(cardF); await sleep(800)
    const f = { people: await cardF.locator('output').textContent(), tofu: await cardF.getByRole('radio', { name: /香菇烧豆腐/ }).isChecked() }
    check('F updated widget: the touched value over the stored state, the stored choice kept', f.people === '5' && f.tofu, f)
    await win.locator('.t2c-ta').first().focus()

    // ── G. Stopped mid-stream: the part that arrived and the value set stay readable, nothing runs. ──
    await toBottom()
    const argsG = argsOf(docOf('dG')), cutG = argsG.indexOf('\\"id\\":\\"steps\\"')
    stub.script(streamed('uiG', argsG, { upTo: cutG, hold: true }))
    await send('G: 中途停下')
    const cardG = cardOf('dG'), plusG = plusOf(cardG)
    await plusG.waitFor({ timeout: 15000 })
    await cardG.locator('[data-block-id="shopping"]').waitFor({ timeout: 15000 })
    for (let i = 0; i < 3; i++) await plusG.click()
    // G2. Replay cumulative arguments for the same call. Each following token is a delivery barrier.
    const prefix = argsG.slice(0, cutG), short = prefix.slice(0, prefix.indexOf(String.raw`\"id\":\"shopping\"`))
    const blockIds = () => cardG.locator('[data-block-id]').evaluateAll(nodes => nodes.map(n => n.dataset.blockId))
    const ids = await blockIds()
    await plusG.evaluate(el => { el.dataset.probe = 'replay' })
    for (const [i, raw] of [prefix, short, prefix + 'oops}', prefix].entries()) {
      const marker = `ReplayFrame${i}`
      if (!stub.emit('r7', [
        { type: 'tool_call', payload: { id: 'uiG', name: 'intelligent_ui', arguments: raw } },
        { type: 'token', payload: { delta: marker + '\n\n' } },
      ])) throw new Error('Expected the interrupted card stream to remain open')
      await win.locator('.t2-stream').filter({ hasText: marker }).first().waitFor({ state: 'attached', timeout: 10000 })
      const now = await blockIds()
      check(`G2 replay ${i}: blocks, text and edited control stay`, short.length > 0 && short.length < prefix.length
        && ids.includes('shopping') && new Set(now).size === now.length && JSON.stringify(now) === JSON.stringify(ids)
        && await plusG.getAttribute('data-probe') === 'replay' && await cardG.locator('output').textContent() === '7'
        && (await win.locator('.t2-stream').first().textContent()).split('ReplayFrame0').length === 2, now)
    }
    await win.locator('.t2c-stop').first().click()
    await win.locator('.t2c-stop').first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => {})
    await sleep(800)
    const g = { cards: await cardG.count(), value: await cardG.locator('output').textContent().catch(() => null), complete: await cardG.getAttribute('data-complete').catch(() => null), blocks: await cardG.locator('.iui-block').count().catch(() => 0) }
    check('G stopped mid-stream: the card keeps its blocks and the value set', g.cards === 1 && g.value === '7' && g.complete === 'false' && g.blocks >= 4, g)

    // ── Reload: history is authoritative; every card comes back as the user left it. ──
    const msgId = n => `a-r${n}` // runs: A=1 C=2 B=3 B2=4 E=5 F=6 G=7
    stub.state.messages = [...HISTORY,
      record(msgId(5), 'uiE', argsOf(docOf('dE')), savedText('w_s1', 1)),
      record(msgId(6), 'uiF', argsOf(docOf('dF')), savedText('w_s2', 2)),
      // What a stopped engine leaves behind: the call and a placeholder result ("not finished, outcome unknown").
      record(msgId(7), 'uiG', argsG.slice(0, cutG), { inflight: { state: 'started' } }),
    ]
    await win.reload(); await openSession()
    await cardOf('dE').waitFor({ timeout: 15000 })
    const r = {
      e: await cardOf('dE').locator('output').textContent(),
      f: await cardOf('dF').locator('output').textContent(), fTofu: await cardOf('dF').getByRole('radio', { name: /香菇烧豆腐/ }).isChecked(),
      gCards: await cardOf('dG').count(), g: await cardOf('dG').locator('output').textContent().catch(() => null),
    }
    check('reload: the new widget keeps the value set while it streamed', r.e === '6', r)
    check('reload: the updated widget keeps touched and stored values', r.f === '5' && r.fTofu, r)
    check('reload: the stopped card comes back with its prefix and value, not as a bare step', r.gCards === 1 && r.g === '7', r)
    await win.screenshot({ path: path.join(OUT, 'after-reload.png') })
  } finally {
    fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ results, report }, null, 2))
    await app.close().catch(() => {})
    await Promise.resolve(stub.close?.()).catch(() => {})
  }
  console.log(`\n${results.length - failed}/${results.length} passed · ${JSON.stringify(report)}`)
  process.exit(failed ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
