/** Native Intelligent UI in real isolated Electron. Stub transports deterministic events;
 * --evidence=<live archive raw directory> additionally replays actual GPT-6 Luna documents.
 * --demo leaves the isolated window open for review. Never touches installed app data. */
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')
const ROOT = path.resolve(__dirname, '..'), OUT = path.join(ROOT, 'outputs/intelligent-ui')
const fixtures = require('./fixtures/intelligent-ui.json')
const DEMO = process.argv.includes('--demo')
const PREVIEW = process.argv.includes('--preview')
const RETRY_ONLY = process.argv.includes('--retry-only')
const evidence = process.argv.find(s => s.startsWith('--evidence='))?.slice(11)
const SESSION = { id: 's1', title: 'Forsion Intelligent UI', summary: '', model_id: 'm1', archived: false, agent_config: null, project_path: '/tmp/intelligent-ui-demo', project_name: 'Intelligent UI', created_at: '2026-10-09 09:00:00', updated_at: '2026-10-09 09:00:00' }
const argsOf = doc => JSON.stringify({ document: JSON.stringify(doc) })
const record = (id, callId, doc) => ({ id, role: 'model', content: '', timestamp: Date.now(), tool_calls: [{ id: callId, type: 'function', function: { name: 'intelligent_ui', arguments: argsOf(doc) }, ui_content_offset: 0 }], tool_results: [{ tool_call_id: callId, name: 'intelligent_ui', content: 'Intelligent UI rendered.', isError: false }] })
async function send(win, text) {
  const ta = win.locator('.t2c-ta').first()
  await ta.waitFor({ timeout: 15000 }); await ta.fill(text); await ta.press('Enter')
}
async function openSession(win) {
  await win.waitForSelector('.dv-groupview', { timeout: 30000 })
  await enterSpace(win, 'tangu')
  if (!(await win.locator('.t2s-search input').first().isVisible().catch(() => false))) await win.locator('.dv-edge-left').click().catch(() => {})
  await win.locator('.t2s-srow[data-sel-id="s1"]').first().click({ timeout: 15000 })
}
async function reveal(win, target) {
  const box = await win.locator('.t2-asst-col').first().boundingBox()
  await win.mouse.move(box.x + 40, 180)
  await win.mouse.wheel(0, -800)
  // Wheel scrolling is asynchronous; let that gesture finish before positioning
  // the heading, otherwise the captured viewport can show the previous answer.
  await win.waitForTimeout(300)
  const heading = target.locator('.iui-title')
  await heading.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await win.waitForTimeout(250)
  assert.ok(await heading.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom < innerHeight }), 'screenshot shows the intended document heading')
}
/** Wait until a card's images have all loaded. The options go in the third slot: page.waitForFunction(fn, arg, options);
 * in the second they are the predicate's argument and the default 30s applies. On timeout, say which image is missing. */
async function imagesLoaded(win, id, count, timeout = 20000) {
  await win.waitForFunction(([id, count]) => {
    const imgs = [...document.querySelectorAll(`[data-document-id="${id}"] img`)]
    return imgs.length === count && imgs.every(i => i.complete && i.naturalWidth > 0)
  }, [id, count], { timeout }).catch(async error => {
    const state = await win.evaluate(id => [...document.querySelectorAll(`[data-document-id="${id}"] img`)].map(i => ({ src: (i.getAttribute('src') || '').split('/').pop(), complete: i.complete, naturalWidth: i.naturalWidth, top: Math.round(i.getBoundingClientRect().top) })), id).catch(() => null)
    throw new Error(`${id}: ${count} images did not load in ${timeout}ms (viewport height ${await win.evaluate(() => innerHeight).catch(() => '?')}): ${JSON.stringify(state)}\n${error.message}`)
  })
}
async function checkFailedRetry(win, stub, check) {
  const originalMessages = stub.state.messages
  const failed = { version: 1, id: 'retry-failed', title: 'Retry drawing', inputs: [], resources: [], blocks: [{ id: 'text', kind: 'text', markdown: 'FAILED-CARD-CONTENT' }] }
  const retried = { ...failed, id: 'retry-new', blocks: [{ id: 'text', kind: 'text', markdown: 'RETRY-CARD-CONTENT' }] }
  const rejectedArgs = argsOf(failed), retryArgs = argsOf(retried)
  const oldCard = win.locator('[data-document-id="retry-failed"]'), newCard = win.locator('[data-document-id="retry-new"]')
  stub.script([
    { type: 'tool_stream', payload: { id: 'retry-bad', name: 'intelligent_ui', delta: rejectedArgs } },
    { type: 'tool_call', payload: { id: 'retry-bad', name: 'intelligent_ui', arguments: rejectedArgs }, delay: 1500 },
    { type: 'tool_result', payload: { id: 'retry-bad', result: 'Error: invalid document', isError: true } },
    { type: 'token', payload: { delta: 'Retrying the drawing.' } },
    { type: 'tool_stream', payload: { id: 'retry-ok', name: 'intelligent_ui', delta: retryArgs }, delay: 1500 },
    { type: 'tool_call', payload: { id: 'retry-ok', name: 'intelligent_ui', arguments: retryArgs }, delay: 1500 },
    { type: 'tool_result', payload: { id: 'retry-ok', result: 'Intelligent UI rendered.' } },
  ])
  await send(win, 'Check Intelligent UI drawing failure and retry')
  await oldCard.waitFor()
  check('initial draft renders while streaming', await oldCard.textContent().then(s => s.includes('FAILED-CARD-CONTENT')))
  await oldCard.waitFor({ state: 'detached' })
  check('failed draft is removed as soon as the tool rejects it', await oldCard.count() === 0)
  await newCard.waitFor()
  check('retry streams across a text segment without a duplicate', await oldCard.count() === 0 && await newCard.count() === 1 && await newCard.getAttribute('data-complete') === 'false')
  await win.waitForSelector('[data-document-id="retry-new"][data-complete="true"]')
  check('completed retry is the only remaining card', await oldCard.count() === 0 && await newCard.count() === 1)
  await win.screenshot({ path: path.join(OUT, 'retry-completed.png') })
  const history = record('retry-history', 'retry-ok', retried)
  const rejected = record('retry-history', 'retry-bad', failed)
  rejected.tool_results[0] = { ...rejected.tool_results[0], content: 'Error: invalid document', isError: true }
  history.content = 'Retrying the drawing.'
  history.tool_calls = [{ ...rejected.tool_calls[0], ui_content_offset: 0 }, { ...history.tool_calls[0], ui_content_offset: history.content.length }]
  history.tool_results = [...rejected.tool_results, ...history.tool_results]
  for (const segmented of [true, false]) {
    const replay = JSON.parse(JSON.stringify(history))
    if (!segmented) replay.tool_calls.forEach(c => { delete c.ui_content_offset })
    stub.state.messages = [replay]
    await win.reload(); await openSession(win)
    await newCard.waitFor()
    check(`${segmented ? 'segmented' : 'legacy'} history has only the successful retry`, await oldCard.count() === 0 && await newCard.count() === 1 && !(await win.locator('.t2-asst-col').innerText()).includes('FAILED-CARD-CONTENT'))
  }
  stub.state.messages = [rejected]
  await win.reload(); await openSession(win)
  await win.locator('.t2-asst-col').waitFor()
  check('failed call without a retry keeps its error record only', await win.locator('.tool-group').count() > 0 && await oldCard.count() === 0 && !(await win.locator('.t2-asst-col').innerText()).includes('FAILED-CARD-CONTENT'))
  stub.state.messages = originalMessages
}
async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const checks = [], timings = []
  const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log(`PASS ${name}`) }
  const stub = await startStubEngine({ sessions: [SESSION], messages: [], models: [{ id: 'm1', name: 'Intelligent UI test', provider: 'stub', contextWindow: 128000 }] })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-intelligent-ui-'))
  for (const dir of [path.join(home, 'userdata'), path.join(home, 'userdata-dev')]) {
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'test' }))
  }
  const app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
  let win
  try {
    win = await app.firstWindow()
    await win.waitForSelector('#root')
    await win.evaluate(version => { localStorage.setItem('forsion_tangu_onboarding_version', version); localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_tangu_onboarding_done', '1') }, require('../package.json').version)
    await win.reload()
    for (const label of ['跳过引导', 'Skip']) { const b = win.getByText(label, { exact: true }); if (await b.count()) await b.first().click().catch(() => {}) }
    await openSession(win)
    if (process.argv.includes('--reading-only')) {
      const doc = { version: 2, id: 'reading', title: 'Lecture 1–2 · Counting and probability', inputs: [], resources: [], state: [], derived: [], blocks: [
        { id: 'formula', kind: 'text', markdown: '**One distribution, many microstates.** For distinguishable particles, $n_i$ counts particles in state $i$.\n\n$$\n\\Omega_d=\\frac{N!}{\\prod_i n_i!},\\qquad P_d=\\frac{\\Omega_d}{\\Omega}\n$$\n\n[[/tmp/course/Lecture02.pdf#page=5|Lecture 2 · page 5]] [Notes](notes.md:4)\n\n```bash\necho example\n```' },
        { id: 'long', kind: 'text', markdown: '$$\n\\langle n_0\\rangle=\\frac{3\\times4+2\\times12+1\\times12+2\\times6+0\\times1}{35}=\\frac{60}{35}\\approx1.714285714285714\n$$' },
        { id: 'details', kind: 'disclosure', title: 'Average occupation', markdown: '$$\n\\langle n_i\\rangle=\\sum_d P_d n_i^{(d)}\n$$' },
      ] };
      stub.state.messages = [record('reading', 'reading-call', doc)];
      await win.reload(); await openSession(win);
      const card = win.locator('[data-document-id="reading"]');
      await card.waitFor();
      check('historical card renders inline and display math', await card.locator('.katex').count() === 5 && await card.locator('.katex-error').count() === 0);
      check('PDF citation renders as a native file link', await card.locator('[data-wiki="/tmp/course/Lecture02.pdf"]').count() === 1);
      check('relative links use the real session directory', await card.locator('[data-wiki="/tmp/intelligent-ui-demo/notes.md"]').count() === 1);
      await card.locator('summary').click();
      await card.locator('details .katex').waitFor({ state: 'visible' });
      check('disclosure math expands', await card.locator('details .katex').isVisible());
      await card.locator('.md-math > button').first().click();
      await card.locator('.md-math > button .lucide-check').first().waitFor();
      const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
      check('formula copy returns original TeX', copied.includes('\\frac{N!}') && !copied.includes('$$'));
      check('code blocks cannot execute', await card.locator('.md-code-run').count() === 0);
      for (const [theme, width] of [['light', 720], ['dark', 360]]) {
        await win.evaluate(theme => localStorage.setItem('forsion_theme_pref', theme), theme);
        await win.reload(); await openSession(win);
        await card.locator('summary').click();
        await card.evaluate((el, width) => { el.style.maxWidth = `${width}px`; }, width);
        await reveal(win, card);
        check(`reading fits ${width}px`, await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await win.screenshot({ path: path.join(OUT, `reading-${theme}.png`) });
      }
      fs.writeFileSync(path.join(OUT, 'reading-results.json'), JSON.stringify({ checks }, null, 2));
      return;
    }
    if (PREVIEW) {
      const previews = [record('preview-dinner', 'preview-dinner', fixtures.dinner), record('preview-media', 'preview-media', fixtures.media), record('preview-pick', 'preview-pick', fixtures.pick), record('preview-research', 'preview-research', fixtures.research)]
      previews[0].content = 'Intelligent UI · 本地演示。人数、选项、清单与图片可直接操作。下方附真模型生成样本；此窗口使用隔离的测试后端。'
      if (evidence) for (const name of ['intelligentplan', 'intelligentmedia']) {
        const payload = JSON.parse(fs.readFileSync(path.join(evidence, `${name}-evidence.json`), 'utf8'))
        payload.documents.forEach((doc, i) => previews.push(record(`${name}-${i}`, `${name}-${i}`, doc)))
      }
      stub.state.messages = previews
      stub.script([{ type: 'token', payload: { delta: '此窗口是本地交互演示，追问消息已正确发送到测试后端。真实 GPT-6 Luna 生成结果见下面的样本与验证报告。' } }])
      await win.reload(); await openSession(win)
      await reveal(win, win.locator('[data-document-id="dinner"]'))
      await win.screenshot({ path: path.join(OUT, 'preview-dinner.png') })
      console.log(`PREVIEW_READY ${OUT}`)
      await new Promise(resolve => app.on('close', resolve))
      return
    }
    if (RETRY_ONLY) {
      await checkFailedRetry(win, stub, check)
      fs.writeFileSync(path.join(OUT, 'retry-results.json'), JSON.stringify({ checks }, null, 2))
      console.log(`${checks.length} retry checks passed. Screenshots: ${OUT}`)
      return
    }
    const args = argsOf(fixtures.dinner)
    const cut = args.indexOf('\\"id\\":\\"menu\\"') - 2
    assert.ok(cut > 0, 'stream boundary fixture')
    stub.script([
      { type: 'tool_stream', payload: { id: 'ui1', name: 'intelligent_ui', delta: args.slice(0, cut) }, delay: 100 },
      { type: 'tool_stream', payload: { id: 'ui1', name: 'intelligent_ui', delta: args.slice(cut) }, delay: 4000 },
      { type: 'tool_call', payload: { id: 'ui1', name: 'intelligent_ui', arguments: args } },
      { type: 'tool_result', payload: { id: 'ui1', result: 'Intelligent UI rendered.' } },
    ])
    await send(win, '安排一顿周末晚餐，用 Intelligent UI 展示')
    const dinner = win.locator('.intelligent-ui[data-document-id="dinner"]')
    const plus = dinner.getByRole('button', { name: '用餐人数 +', exact: true })
    await plus.waitFor({ timeout: 15000 })
    check('streaming controls available before completion', await dinner.getAttribute('data-complete') === 'false')
    check('a placeholder stands in for the part still to come', await dinner.locator('.iui-skeleton').count() === 1 && await dinner.getAttribute('data-streamed') !== null)
    await plus.click(); await plus.click()
    await plus.focus()
    await plus.evaluate(el => { el.dataset.identityProbe = 'same-node' })
    await win.waitForSelector('.intelligent-ui[data-document-id="dinner"][data-complete="true"]')
    check('user edit survives late completion', await dinner.locator('output').textContent() === '6')
    check('placeholder leaves once the document is complete', await dinner.locator('.iui-skeleton').count() === 0)
    check('control identity and focus survive new blocks', await plus.evaluate(el => el.dataset.identityProbe === 'same-node' && document.activeElement === el))
    const chicken = dinner.locator('.iui-check-rows label').filter({ hasText: '去骨鸡腿肉' })
    check('quantity is computed locally', (await chicken.innerText()).includes('900 g'))
    await chicken.getByRole('checkbox').check()
    await plus.click()
    check('increased requirement shows shortfall', (await chicken.innerText()).includes('还需 150 g') && await chicken.getByRole('checkbox').evaluate(el => el.indeterminate))
    await dinner.getByRole('radio', { name: /香菇烧豆腐/ }).check()
    check('choice changes current checklist', await chicken.count() === 0 && await dinner.locator('.iui-check-rows label').filter({ hasText: '豆腐' }).count() === 1)
    await dinner.getByRole('radio', { name: /宫保鸡丁/ }).check()
    check('returning choice retains purchased amount', (await chicken.innerText()).includes('还需 150 g'))
    await dinner.getByRole('button', { name: '用餐人数 −', exact: true }).click()
    await dinner.locator('summary').filter({ hasText: '准备顺序' }).click()
    await dinner.getByRole('button', { name: '复制清单', exact: true }).click()
    await dinner.getByText('已复制', { exact: true }).waitFor()
    const clipboard = await app.evaluate(({ clipboard }) => clipboard.readText())
    check('copy uses current derived quantities', clipboard.includes('900 g') && clipboard.includes('去骨鸡腿肉'))
    check('all local interactions produce no model request', stub.seen.runs.length === 1)
    await reveal(win, dinner); await win.screenshot({ path: path.join(OUT, 'dinner-light.png') })
    // Authoritative history on reload; state must remain scoped to original message/call.
    stub.state.messages = [record('a-r1', 'ui1', fixtures.dinner)]
    await win.reload(); await openSession(win)
    await dinner.waitFor()
    check('replayed history does not animate in', await dinner.getAttribute('data-streamed') === null)
    check('refresh restores values, checks and disclosure', await dinner.locator('output').textContent() === '6' && await chicken.getByRole('checkbox').isChecked() && await dinner.locator('[data-block-id="steps"] details').getAttribute('open') !== null)
    const radio = dinner.getByRole('radio', { name: /宫保鸡丁/ })
    await radio.focus(); await win.keyboard.press('ArrowRight')
    check('native choice group supports keyboard arrows', await dinner.getByRole('radio', { name: /番茄炖牛腩/ }).isChecked())
    await win.keyboard.press('ArrowLeft')
    const disclosure = dinner.locator('summary').filter({ hasText: '准备顺序' })
    await disclosure.focus(); await win.keyboard.press('Space')
    check('disclosure supports keyboard toggle', await dinner.locator('[data-block-id="steps"] details').getAttribute('open') === null)
    await win.keyboard.press('Enter')
    // Measure the actual event-to-paint path; Playwright scheduling is excluded from these timings.
    for (let i = 0; i < 12; i++) timings.push(await plus.evaluate(el => new Promise(resolve => {
      const start = performance.now(); const buttons = el.parentElement.querySelectorAll('button'); const value = Number(el.parentElement.querySelector('output').textContent); (value >= 7 ? buttons[0] : buttons[1]).click(); requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)))
    })))
    check('local P95 feedback under 100 ms', timings.sort((a, b) => a - b)[Math.ceil(timings.length * .95) - 1] < 100)
    // Explicit follow-up is the one path that starts a new turn.
    stub.script([{ type: 'token', payload: { delta: '收到全素菜单请求。' } }])
    await dinner.getByRole('button', { name: '改成全素菜单', exact: true }).click()
    await win.waitForTimeout(350)
    check('model action sends exactly one visible contextual prompt', stub.seen.runs.length === 2 && /当前选择/.test(stub.seen.runs[1].message))
    // Replay multimedia + linked research as persisted events, including a historical Sketch.
    const legacy = { id: 'legacy', role: 'model', content: '', timestamp: Date.now(), tool_calls: [{ id: 'sk-old', type: 'function', function: { name: 'sketch', arguments: JSON.stringify({ html: '<p>Legacy Sketch still renders</p>', title: 'Historical Sketch' }) } }], tool_results: [{ tool_call_id: 'sk-old', name: 'sketch', content: 'Sketch rendered.' }] }
    const records = [record('a-r1', 'ui1', fixtures.dinner), record('media', 'ui-media', fixtures.media), record('pick', 'ui-pick', fixtures.pick), record('sources', 'ui-sources', fixtures.research), record('edge', 'ui-edge', fixtures.edge), record('repeat', 'ui-repeat', fixtures.repeat), record('four', 'ui-four', fixtures.four), record('nested', 'ui-nested', fixtures.nested), legacy]
    if (evidence) for (const name of ['intelligentplan', 'intelligentmedia']) {
      const payload = JSON.parse(fs.readFileSync(path.join(evidence, `${name}-evidence.json`), 'utf8'))
      payload.documents.forEach((doc, i) => records.push(record(`${name}-${i}`, `${name}-${i}`, doc)))
    }
    stub.state.messages = records
    await win.reload(); await openSession(win)
    // Just opened, following the bottom, the historical Sketch (last record) in view: a reader wheels up with the pointer
    // over its iframe. The wheel fires inside the frame, so the chat used to keep following and snapped back to the
    // bottom on the next growth (12-11). The card runtime forwards the gesture; growth below must now leave the reader be.
    if (!evidence) {
      const frame = win.locator('iframe.sketch-frame').first()
      await frame.waitFor()
      await win.waitForTimeout(500)
      const box = await frame.boundingBox()
      const gap = () => win.evaluate(() => { const el = document.querySelector('.t2-stream'); return Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) })
      const hit = await win.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [box.x + box.width / 2, box.y + box.height / 2])
      assert.ok(hit === 'IFRAME' && await gap() < 40, `setup: following the bottom with the pointer over the Sketch (hit=${hit})`)
      await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await win.mouse.wheel(0, -600); await win.waitForTimeout(400)
      const up = await gap()
      await win.evaluate(() => { const d = document.createElement('div'); d.id = 'grow-probe'; d.style.height = '400px'; document.querySelector('.t2-stream-inner').appendChild(d) })
      await win.waitForTimeout(400)
      const after = await gap()
      await win.evaluate(() => document.getElementById('grow-probe')?.remove())
      console.log(`  Sketch wheel: gap after wheel=${up}, after growth=${after}`)
      check('wheeling up over a Sketch card releases bottom-following', up > 300 && after > up)
    }
    const media = win.locator('.intelligent-ui[data-document-id="images"]')
    // Reach the card the way a reader does: reveal() starts with a real upward wheel, which releases bottom-following.
    // A bare scrollIntoView does not, so the chat follows the content as it grows and pulls the card back out of view,
    // and the third (lazy) image never starts loading.
    await reveal(win, media)
    await imagesLoaded(win, 'images', 3)
    check('three real remote images load in native renderer', await media.locator('img').count() === 3)
    check('the card stays where the reader scrolled while its images load', await media.locator('.iui-title').evaluate(el => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight }))
    await media.locator('.iui-image-toggle').first().click()
    check('image expands at original ratio', await media.locator('.iui-picture[data-expanded]').count() === 1)
    await media.locator('.iui-image-toggle').first().click()
    check('image source is an ordinary attributed link', await media.getByRole('link', { name: 'github.com', exact: true }).first().getAttribute('href') === 'https://github.com/sachinchoolur/lightGallery')
    await reveal(win, media); await win.screenshot({ path: path.join(OUT, 'media-light.png') })
    check('historical Sketch is still sandboxed', await win.locator('iframe.sketch-frame').getAttribute('sandbox') === 'allow-scripts allow-forms')
    const sources = win.locator('[data-document-id="research"]')
    await reveal(win, sources); await win.screenshot({ path: path.join(OUT, 'research-light.png') })
    const brief = sources.locator('.iui-source summary > span').first()
    check('source summary is readable without opening it', await brief.evaluate(el => el.getBoundingClientRect().height > 10 && getComputedStyle(el).webkitLineClamp === '2'))
    await sources.locator('.iui-source summary').first().click()
    check('source summary expands independently', await sources.locator('.iui-source details[open]').count() === 1 && await brief.evaluate(el => getComputedStyle(el).display === 'block'))
    // Picture options: one row of selectable cards. Looking closer must never change the choice.
    const pick = win.locator('.intelligent-ui[data-document-id="cover-pick"]'), cards = pick.locator('.iui-pick-card')
    await reveal(win, pick)
    await imagesLoaded(win, 'cover-pick', 3)
    const tops = await cards.evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().top)))
    check('picture options sit in one row', tops.length === 3 && new Set(tops).size === 1 && await pick.locator('.iui-gallery, .iui-comparison').count() === 0)
    await cards.nth(1).click()
    check('clicking a picture card selects it', await pick.getByRole('radio', { name: /斜线构图/ }).isChecked() && await cards.nth(1).getAttribute('data-selected') !== null && await cards.nth(0).getAttribute('data-selected') === null)
    // In-card motion (2026-10-11): a picture growing to full width glides the cards and blocks it displaces (FLIP on the
    // document's own parts) instead of jumping. Stretched to 1.2s here so the middle of the move can be looked at.
    const gliding = () => pick.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.constructor.name === 'Animation' && a.playState === 'running' && a.effect?.target?.matches?.('[data-flip]')).length)
    await pick.evaluate(el => el.style.setProperty('--duration-slow', '1.2s'))
    await cards.nth(0).hover(); await cards.nth(0).getByRole('button', { name: '展开原图', exact: true }).click()
    const moving = await gliding()
    check('expanding a picture glides the cards and blocks it displaces', moving >= 3, `running=${moving}`)
    await win.waitForTimeout(300); await win.screenshot({ path: path.join(OUT, 'pick-expand-mid.png') })
    await pick.evaluate(el => el.style.removeProperty('--duration-slow')); await win.waitForTimeout(1100)
    check('expanding a picture does not change the choice', await pick.locator('.iui-pick-card[data-expanded]').count() === 1 && await pick.getByRole('radio', { name: /斜线构图/ }).isChecked())
    await cards.nth(0).getByRole('button', { name: '收起原图', exact: true }).click()
    await pick.getByRole('radio', { name: /斜线构图/ }).focus(); await win.keyboard.press('ArrowRight')
    check('picture cards keep radio keyboard behaviour and drive conditions', await pick.getByRole('radio', { name: /岸边留白/ }).isChecked() && await pick.locator('[data-block-id="shore-note"]').count() === 1)
    check('picture card keeps its source when no source list repeats it', await cards.nth(0).getByRole('link', { name: 'github.com', exact: true }).getAttribute('href') === 'https://github.com/sachinchoolur/lightGallery')
    // The corner control must stay inside the card: an overflowing one scrolls the clipped card when focused.
    check('picture card content is not displaced by its corner control', await cards.evaluateAll(es => es.every(e => e.scrollLeft === 0 && e.scrollWidth <= e.clientWidth && e.querySelector('button').getBoundingClientRect().width < 40)))
    await win.evaluate(() => document.activeElement?.blur?.()); await win.mouse.move(700, 120)
    await reveal(win, pick); await win.screenshot({ path: path.join(OUT, 'pick-light.png') })
    await pick.getByRole('radio', { name: /岸边留白/ }).focus(); await win.keyboard.press('ArrowLeft'); await win.waitForTimeout(400)
    await win.screenshot({ path: path.join(OUT, 'pick-focus-light.png') })
    // A block that moves down takes its pictures with it. Frozen at the first frame of the glide, every part that was
    // already there must still sit exactly where it was: a picture measured after its block had started moving would
    // be thrown off by the block's own shift (Codex review, 2026-10-11).
    const nested = win.locator('.intelligent-ui[data-document-id="nested-move"]')
    await reveal(win, nested)
    await win.waitForFunction(() => { const imgs = [...document.querySelectorAll('[data-document-id="nested-move"] img')]; return imgs.length === 2 && imgs.every(i => i.complete && i.naturalWidth > 0) }, null, { timeout: 20000 })
    // Positions relative to the first block: the chat may scroll as the answer grows, which moves everything alike.
    const placed = el => { const o = el.querySelector('[data-flip]').getBoundingClientRect(); return Object.fromEntries([...el.querySelectorAll('[data-flip]')].map(p => { const r = p.getBoundingClientRect(); return [p.dataset.flip, [Math.round(r.left - o.left), Math.round(r.top - o.top)]] })) }
    const beforeMove = await nested.evaluate(placed)
    await nested.evaluate(el => el.style.setProperty('--duration-slow', '5s'))
    await nested.getByRole('radio', { name: '显示', exact: true }).check()
    await nested.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => { if (a.id === 'iui-flip') { a.pause(); a.currentTime = 0 } }))
    const atStart = await nested.evaluate(placed)
    const drift = Object.keys(beforeMove).filter(k => !atStart[k] || Math.abs(beforeMove[k][0] - atStart[k][0]) > 1 || Math.abs(beforeMove[k][1] - atStart[k][1]) > 1)
    if (drift.length) console.log('nested glide drift', JSON.stringify({ beforeMove, atStart }))
    check('a block that moves down carries its pictures: the glide starts from where everything was', Object.keys(beforeMove).length === 4 && !!atStart['b:why'] && drift.length === 0)
    await nested.evaluate(el => { el.getAnimations({ subtree: true }).forEach(a => { if (a.id === 'iui-flip') a.finish() }); el.style.removeProperty('--duration-slow') })
    // What GPT-6 Luna really wrote on 2026-10-09: the option pictures again in a gallery and in a comparison.
    // `.first()`: replaying that day's archive with --evidence adds the same document a second time.
    const repeat = win.locator('.intelligent-ui[data-document-id="cover-photo-selection"]').first()
    await win.evaluate(() => document.activeElement?.blur?.()); await reveal(win, repeat)
    check('a picture shown as an option is not drawn again in a gallery or comparison', await repeat.locator('.iui-pick-card').count() === 3 && await repeat.locator('img').count() === 3
      && await repeat.locator('.iui-block-gallery').count() === 0 && await repeat.locator('.iui-comparison article').count() === 3)
    await win.screenshot({ path: path.join(OUT, 'repeat-light.png') })
    // What Grok 4.7 really wrote for a four-wallpaper pick. Four cards sit two by two, not three and one.
    const four = win.locator('.intelligent-ui[data-document-id="wallpaper-left-icons"]').first()
    await reveal(win, four)
    const perRow = await four.locator('.iui-pick-card').evaluateAll(es => Object.values(es.reduce((rows, e) => { const top = Math.round(e.getBoundingClientRect().top); rows[top] = (rows[top] || 0) + 1; return rows }, {})))
    check('four picture options sit two by two', perRow.length === 2 && perRow.every(n => n === 2))
    await win.waitForFunction(() => [...document.querySelectorAll('[data-document-id="wallpaper-left-icons"] img')].every(i => i.complete && i.naturalWidth > 0), null, { timeout: 20000 }).catch(() => {})
    await win.mouse.move(5, 5); await win.waitForTimeout(300); await win.screenshot({ path: path.join(OUT, 'four-light.png') })
    // Component widths within the real chat container, not a separate prototype page.
    for (const width of [320, 375, 768]) {
      await media.evaluate((el, w) => { el.style.width = `${w}px`; el.style.maxWidth = '100%' }, width)
      check(`no horizontal overflow at container ${width}`, await media.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      if (width === 320) { await reveal(win, media); await win.screenshot({ path: path.join(OUT, 'media-320.png') }) }
    }
    await media.evaluate(el => { el.style.removeProperty('width'); el.style.removeProperty('max-width') })
    // 481px is just above the stacking breakpoint: four wide-glyph segments and a long host have the least room there.
    const edge = win.locator('.intelligent-ui[data-document-id="edge-widths"]')
    // The card sits outside the chat answer's .t2-content, so its fences need their own block look (10-28 feedback: code read as loose text).
    const fence = edge.locator('[data-block-id="code"] pre')
    check('a code fence is a filled block with a visible copy icon and no run key', await fence.evaluate(el => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(getComputedStyle(el).paddingLeft) > 0)
      && await edge.locator('[data-block-id="code"]').getByTitle('复制代码').evaluate(b => b.querySelector('svg')?.getBoundingClientRect().width >= 12) && await edge.locator('[data-testid="code-run"]').count() === 0)
    for (const width of [481, 320]) {
      await edge.evaluate((el, w) => { el.style.width = `${w}px`; el.style.maxWidth = '100%' }, width)
      const fits = await edge.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll('.iui-seg .iui-parallel, .iui-seg label, .iui-source > a, [data-block-id="code"] > div')].every(n => n.scrollWidth <= n.clientWidth + 1))
      check(`wide segments, a long source host and a long code line stay inside a ${width}px answer`, await edge.locator('.iui-seg').count() === 1 && fits)
    }
    await edge.evaluate(el => { el.style.removeProperty('width'); el.style.removeProperty('max-width') })
    const fold = win.locator('[data-document-id="dinner"] [data-block-id="steps"] details'), tick = win.locator('[data-document-id="dinner"] .iui-check-rows input').first()
    check('a fold opens and closes by height, a tick settles in', await fold.evaluate(el => getComputedStyle(el, '::details-content').transitionProperty.includes('block-size'))
      && await tick.evaluate(el => getComputedStyle(el, '::after').transitionProperty.includes('scale')))
    // Clicked and read in one turn: a 150ms glide could end before a second evaluate arrives.
    const chevronTurns = () => win.locator('[data-document-id="dinner"] [data-block-id="steps"] summary').evaluate(el => {
      el.click(); const turns = el.querySelector('svg').getAnimations().some(a => a.transitionProperty === 'transform'); el.click(); return turns })
    check('a fold chevron turns', await chevronTurns())
    await win.emulateMedia({ reducedMotion: 'reduce' })
    await reveal(win, pick); await cards.nth(0).hover(); await cards.nth(0).getByRole('button', { name: '展开原图', exact: true }).click()
    check('reduced motion: a picture changes size without gliding', await pick.locator('.iui-pick-card[data-expanded]').count() === 1 && await gliding() === 0)
    await cards.nth(0).getByRole('button', { name: '收起原图', exact: true }).click()
    // base.css keeps color and opacity fades under reduced motion, so a duration above zero is expected here; what must go is the turn.
    check('reduced motion removes chevron transitions', !await chevronTurns())
    await win.evaluate(() => { localStorage.setItem('tangu_locale', 'en'); localStorage.setItem('forsion_theme_pref', 'dark') })
    await win.reload(); await openSession(win); await media.scrollIntoViewIfNeeded()
    check('English native controls', await win.getByRole('button', { name: 'Copy list', exact: true }).count() >= 1)
    await reveal(win, media); await win.screenshot({ path: path.join(OUT, 'media-dark-en.png') })
    await reveal(win, pick); await win.screenshot({ path: path.join(OUT, 'pick-dark-en.png') })
    await reveal(win, dinner); await win.screenshot({ path: path.join(OUT, 'dinner-dark-en.png') })
    await reveal(win, sources); await win.screenshot({ path: path.join(OUT, 'research-dark-en.png') })
    if (evidence) check('real model documents render after history hydration', await win.locator('.intelligent-ui').count() === records.length - 1)
    await win.route('**/1-480.jpg', route => route.abort())
    await win.reload(); await openSession(win)
    await reveal(win, media)
    const retry = media.getByRole('button', { name: 'Retry image', exact: true }).first()
    await retry.waitFor({ timeout: 20000 })
    check('failed image preserves readable fallback', await media.getByText('Image unavailable', { exact: true }).count() >= 1)
    await win.unroute('**/1-480.jpg'); await retry.click()
    await win.waitForFunction(() => document.querySelector('[data-document-id="images"] img')?.naturalWidth > 0)
    check('failed image can be retried', await media.locator('img').count() === 3)
    await checkFailedRetry(win, stub, check)
    fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ checks, p95Ms: timings[Math.ceil(timings.length * .95) - 1], evidence: evidence || null }, null, 2))
    console.log(`${checks.length} checks passed. Screenshots: ${OUT}`)
    if (DEMO) {
      await win.evaluate(() => { localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light') }); await win.reload(); await openSession(win); await dinner.scrollIntoViewIfNeeded()
      console.log('Review window remains open; close it to finish.')
      await new Promise(resolve => app.on('close', resolve))
    }
  } catch (error) {
    if (win) await win.screenshot({ path: path.join(OUT, 'failure.png') }).catch(() => {})
    throw error
  } finally { await app.close().catch(() => {}); await stub.close(); fs.rmSync(home, { recursive: true, force: true }) }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
