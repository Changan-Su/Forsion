/** Ordinary user journeys: compiled Electron -> real standalone -> the model the harness was given.
 * Run through live-harness --only intelligentusers; no stub, route fulfillment or document injection.
 * Setup creates empty sessions only. Each run starts at the composer or a card button.
 * The first five journeys are the fixed acceptance set. --intelligent-random <seed>:<slot> instead draws
 * one journey of each kind (pick / list / compare) from the whole pool; two slots never share a journey. */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const electron = require('./lib/launch-electron.cjs')
const { enterSpace } = require('./lib/uiux-electron.cjs')
const openedPage = require('./lib/opened-page.cjs')
const { recordUsageEvent, interactionUsage } = require('./lib/intelligent-ui-probes.cjs')
const ROOT = path.resolve(__dirname, '..')
const OUT = process.env.TANGU_IUI_OUT, base = process.env.TANGU_BACKEND_URL, token = process.env.TANGU_IUI_TOKEN
const MODEL = process.env.TANGU_IUI_MODEL, workspace = process.env.TANGU_IUI_WORKSPACE
const imageBase = 'https://cdn.jsdelivr.net/gh/sachinchoolur/lightGallery@9813e97837fddca82e4734bcbf4b77b0cd227772/site/static/images/demo/'
const img = n => `${imageBase}${n}-480.jpg`
const cases = [
  { key: 'user-dinner', kind: 'compare', name: '朋友聚餐：改人数、换菜、采购量联动', preset: 'chat', prompt: '周六请朋友来家里吃饭，暂定4个人，可能增加到6个。我想在咖喱鸡、番茄炖牛肉、香菇豆腐里挑一个主菜，再配西兰花和拍黄瓜。帮我安排一下。我想自己切换主菜和人数，买菜用量能跟着变，买完的东西可以打勾。用量按家常估算即可。' },
  { key: 'user-moving', kind: 'list', name: '搬宿舍：逐项勾选、复制与刷新恢复', preset: 'chat', prompt: '下周我要搬宿舍，一个人、两个行李箱，没有车。从今天到搬完，帮我整理一份实用的待办清单，分成提前准备、搬家当天、入住以后。我想做完一项就勾掉一项，还能复制发给家人。控制在12项左右，不需要替我设提醒或联系别人。' },
  { key: 'user-study', kind: 'list', name: '复习计划：勾两项后自然续排、卡内追问', preset: 'chat', prompt: '我还有一周考线性代数，矩阵运算还行，特征值和特征向量很不熟。每天能学40分钟，帮我安排7天复习，任务要具体，做完能勾掉。最后给我一个继续细化第一天练习的入口，我想先看总体再决定。' },
  { key: 'user-photos', kind: 'pick', images: [1, 4, 13], name: '旅行相册封面：实际看图、并列查看和放大', prompt: `我想给旅行相册挑一张安静、适合放标题的封面。这三张是候选：${[1, 4, 13].map(img).join(' ，')}。帮我看看哪张合适，把图片放在一起方便比较，能点开放大，我想自己选。说清各自适合把标题放哪里，附上来源。` },
  { key: 'user-research', kind: 'compare', name: '选笔记工具：官方网页检索、摘要与来源', prompt: '我在选个人笔记工具，主要写中文学习笔记，经常离线，希望以后能方便导出。请查 Obsidian 和 Notion 的官方资料，按离线使用、数据存放、导出格式比较一下，给一个建议。把依据的网页放在回答里，摘要可以展开，我想点开核实。不要只凭旧印象回答，不用查价格。' },
  // Pool only: drawn by --intelligent-random, never part of the fixed five.
  { key: 'user-poster', kind: 'pick', images: [2, 4, 13], pool: true, name: '读书会海报底图：实际看图、三选一', prompt: `社团下周办读书会，我要做一张竖版海报，标题字比较多。这三张图想挑一张当底图：${[2, 4, 13].map(img).join(' ，')}。帮我看看每张压上标题会不会乱，放在一起让我自己选，能点开看大图。图是从 https://github.com/sachinchoolur/lightGallery 拿的，注明一下出处。` },
  { key: 'user-wallpaper', kind: 'pick', images: [1, 2, 4, 13], pool: true, name: '电脑壁纸：四张里挑一张', prompt: `我想换电脑壁纸，桌面左边会放两列图标。这四张里帮我挑：${[1, 2, 4, 13].map(img).join(' ，')}。看看哪张左边比较干净、图标不会看不清，把四张摆在一起我自己定，想放大看细节。图片来源是 https://github.com/sachinchoolur/lightGallery 。` },
  { key: 'user-trip', kind: 'list', min: 8, pool: true, name: '带爸妈短途出行：行李逐项勾选、复制', preset: 'chat', prompt: '周末带爸妈去苏州玩两天一夜，高铁往返，住一晚酒店。帮我列一份出发前要收拾的东西，分成证件和票、衣物洗漱、给爸妈带的药和零食。我想收拾好一样勾一样，还能复制发到家庭群里。10 到 14 项就够，不用帮我订票。' },
  { key: 'user-party', kind: 'list', min: 8, pool: true, name: '给同事办生日会：准备事项逐项勾选', preset: 'chat', prompt: '周五下班后在公司会议室给同事小林过生日，大概 10 个人，预算 300 块以内。帮我把要准备的事排一下：前两天订什么买什么、当天下午布置什么、结束后收拾什么。做完一件勾一件，清单能复制给一起帮忙的同事。' },
  { key: 'user-commute', kind: 'compare', pool: true, name: '三种通勤方式：自己切换看差别', preset: 'chat', prompt: '我下个月换到新公司，家到公司大概 9 公里。骑电动车、地铁加步行、自己开车这三种我都行，帮我比一比时间稳不稳、每月大概花多少、下雨天麻不麻烦，按一般城市的情况估算就行，不用查实时数据。我想自己点着切换，看每种方式分别要提前准备什么。' },
  { key: 'user-gym', kind: 'compare', pool: true, name: '健身安排：每周几练自己切换', preset: 'chat', prompt: '我想开始规律健身，纯新手，只有哑铃和瑜伽垫。每周练 3 次还是 4 次我还没想好，帮我各排一版一周的安排，我想自己切换着对比，每次练什么要具体，练完能勾掉。再简单说说两种安排各自适合什么情况。' },
]
let selectedKeys = process.env.TANGU_IUI_CASES ? process.env.TANGU_IUI_CASES.split(',').filter(Boolean) : null
let draw = null
if (process.env.TANGU_IUI_RANDOM) {
  const [seed, slot] = process.env.TANGU_IUI_RANDOM.split(':').map(Number)
  assert.ok(Number.isInteger(seed) && Number.isInteger(slot) && slot >= 0, 'Use --intelligent-random <seed>:<slot>')
  let a = seed >>> 0
  const rand = () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
  const order = Object.fromEntries(['pick', 'list', 'compare'].map(kind => {
    const keys = cases.filter(c => c.kind === kind).map(c => c.key)
    for (let i = keys.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [keys[i], keys[j]] = [keys[j], keys[i]] }
    return [kind, keys]
  }))
  // A slot past the smallest pool would wrap around and repeat a journey another slot already ran.
  assert.ok(slot < Math.min(...Object.values(order).map(keys => keys.length)), 'Slot exceeds the smallest journey pool')
  selectedKeys = Object.values(order).map(keys => keys[slot])
  draw = { seed, slot, order, picked: selectedKeys }
} else if (!selectedKeys) selectedKeys = cases.filter(c => !c.pool).map(c => c.key)
{
  assert.ok(selectedKeys.length && selectedKeys.every(k => cases.some(c => c.key === k)), 'Unknown user journey')
  for (let i = cases.length - 1; i >= 0; i--) if (!selectedKeys.includes(cases[i].key)) cases.splice(i, 1)
}
async function api(route, method = 'GET', body) {
  const r = await fetch(base + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const value = await r.json(); assert.ok(r.ok, `${route}: ${r.status}`); return value
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
// 12-07 起网页能写的字段在不可信围栏里(tangu-agent/src/tools/webFence.ts):围栏外的 JSON 与围栏里的网页字段合回一个对象;
// fencedText 取围栏里的正文(web_fetch 的正文、浏览器结果的网页字段),长度只按它算。
const FENCE_RE = /\nThe (web_data_[0-9a-zA-Z]+) block below[^\n]*\n<\1>\n([\s\S]*?)\n<\/\1>/
const fencedText = value => FENCE_RE.exec(String(value))?.[2]
const parse = value => {
  try {
    if (typeof value !== 'string') return value
    const m = FENCE_RE.exec(value)
    return m ? { ...JSON.parse(value.slice(0, m.index)), ...JSON.parse(m[2]) } : JSON.parse(value)
  } catch { return null }
}
const succeeded = receipt => !receipt.isError && receipt.success !== false && !/^Error:/i.test(receipt.result) && parse(receipt.result)?.success !== false
const official = (url, domain) => { try { const host = new URL(url).hostname; return host === domain || host.endsWith(`.${domain}`) } catch { return false } }
function inspectionCoverage(ev) {
  let currentUrl
  const screenshots = new Map(), viewed = new Set()
  for (const receipt of ev.results) {
    const call = ev.calls.find(c => c.id === receipt.id), args = parse(call?.arguments) || {}, data = parse(receipt.result)
    if (receipt.name === 'browser_navigate') currentUrl = succeeded(receipt) ? data?.url : undefined
    if (!succeeded(receipt)) continue
    if (receipt.name === 'browser_screenshot' && currentUrl && data?.screenshot_path) screenshots.set(data.screenshot_path, currentUrl)
    if (receipt.name === 'view_image' && screenshots.has(args.path)) viewed.add(screenshots.get(args.path))
  }
  return [...viewed]
}
async function observeRun(runId) {
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 300000)
  const evidence = { runId, calls: [], results: [], content: '', done: false, usages: [], tools: [], statuses: [], eventCount: 0, sequenceGap: false }
  try {
    const r = await fetch(`${base}/agent/runs/${runId}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal })
    assert.ok(r.ok && r.body, 'Real engine event stream opens')
    let buf = ''; const decoder = new TextDecoder()
    for await (const chunk of r.body) {
      buf += decoder.decode(chunk, { stream: true })
      let pos
      while ((pos = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, pos); buf = buf.slice(pos + 2)
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue
          const e = JSON.parse(line.slice(5)), p = e.payload || {}
          if (e.type === 'tool_call') { evidence.calls.push(p); evidence.tools.push(p.name) }
          if (e.type === 'tool_result') evidence.results.push({ id: p.id, name: p.name, isError: !!p.isError, success: parse(p.result)?.success, result: String(p.result || '').slice(0, 16000) })
          recordUsageEvent(evidence, e)
          if (e.type === 'approval_request' || e.type === 'inquiry_request') evidence.statuses.push({ type: e.type, payload: p })
          if (e.type === 'done') { evidence.done = true; evidence.content = p.content || ''; return evidence }
          if (e.type === 'error') { evidence.error = p.error; return evidence }
        }
      }
    }
    evidence.error = 'Stream ended without done'
  } catch (e) {
    evidence.error = String(e.message)
    if (ac.signal.aborted) await api(`/agent/runs/${runId}/abort`, 'POST', {}).catch(() => {})
  } finally { clearTimeout(timer); ac.abort() }
  return evidence
}
async function main() {
  assert.ok(OUT && base && token && MODEL, 'Use the real live harness')
  const home = path.join(OUT, 'intelligent-ui-shell'), shots = path.join(OUT, 'intelligent-ui-shots')
  fs.mkdirSync(shots, { recursive: true })
  for (const dir of [path.join(home, 'userdata'), path.join(home, 'userdata-dev')]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: base, token, defaultWorkspaceDir: workspace }))
  }
  for (const c of cases) {
    const config = c.preset ? { preset: c.preset, execMode: 'sandbox' } : { execMode: 'host', cwd: workspace }
    c.sid = (await api('/agent/sessions', 'POST', { title: `ZZ-IUI ${c.name}`, model_id: MODEL, project_path: workspace, project_name: '真实用户验收', agent_config: config })).session.id
  }
  const report = { model: MODEL, transport: 'real Electron composer and native actions', draw, startedAt: new Date().toISOString(), results: [] }
  const save = () => fs.writeFileSync(path.join(OUT, 'intelligent-users-evidence.json'), JSON.stringify(report, null, 2))
  let app, win
  const pageErrors = []
  const isRunPost = request => request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/agent/runs')
  let runPosts = 0
  try {
    app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: path.join(home, 'shell'), TANGU_BACKEND_URL: base } })
    win = await app.firstWindow(); win.setDefaultTimeout(20000)
    win.on('pageerror', e => pageErrors.push(String(e)))
    win.on('request', r => { if (isRunPost(r)) runPosts++ })
    await win.waitForSelector('#root')
    await win.evaluate(() => { localStorage.setItem('tangu_locale', 'zh'); localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_tangu_onboarding_done', '1'); localStorage.setItem('builtin.browser.inAppLinks', '1') })
    await win.reload(); await win.waitForTimeout(1800)
    for (const label of ['跳过引导', 'Skip']) { const b = win.getByText(label, { exact: true }); if (await b.count()) { await b.first().click(); break } }
    await win.waitForSelector('.dv-groupview:visible'); await enterSpace(win, 'tangu')
    async function open(c) {
      // After reload, a missing row can just mean sessions are still loading. Only toggle a closed sidebar.
      const row = win.locator(`.t2s-srow[data-sel-id="${c.sid}"]:visible`).first()
      const closed = win.locator('.dv-edge-left[aria-pressed="false"]:visible')
      await closed.or(row).first().waitFor()
      if (await closed.isVisible() && !(await row.isVisible())) await closed.click()
      await row.waitFor({ state: 'visible' })
      await row.click()
      await win.locator('.t2c-ta').first().waitFor()
    }
    async function turn(c, result, prompt, click) {
      const t0 = Date.now(), response = win.waitForResponse(r => isRunPost(r.request()), { timeout: 30000 })
      if (click) await click()
      else { const ta = win.locator('.t2c-ta').first(); await ta.fill(prompt); await ta.press('Enter') }
      const res = await response, req = res.request().postDataJSON()
      assert.equal(req.model_id, MODEL, 'Actual composer selected the requested model')
      assert.ok(req.client_capabilities.includes('intelligent-ui.v1'), 'Actual client advertises native UI')
      const body = await res.json(), { runId } = body, ev = await observeRun(runId)
      const docs = ev.calls.filter(x => x.name === 'intelligent_ui').flatMap(x => { try { const a = typeof x.arguments === 'string' ? JSON.parse(x.arguments) : x.arguments; return [JSON.parse(a.document)] } catch { return [] } })
      result.turns.push({ prompt: req.message, client: req.client, model: req.model_id, preset: req.agent_config?.preset || 'work', ms: Date.now() - t0, documents: docs, uiState: req.ui_state || null, ...ev })
      save()
      assert.ok(ev.done && !ev.error, `Model completed: ${ev.error || ''}`)
      assert.ok(!/"blocks"\s*:|"document"\s*:/.test(ev.content), 'No raw UI JSON in prose')
      await win.waitForTimeout(700)
      return { ev, docs, req, runId, body }
    }
    async function screenshot(c, suffix, doc) {
      const scroller = win.locator('.t2-stream').first(), box = await scroller.boundingBox()
      await win.mouse.move(box.x + box.width / 2, box.y + 150); await win.mouse.wheel(0, -800); await win.waitForTimeout(300)
      const target = doc || win.locator('.intelligent-ui').last()
      if (await target.count()) await target.locator('.iui-title').evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
      await win.waitForTimeout(250)
      await win.screenshot({ path: path.join(shots, `${c.key}-${suffix}.png`) })
    }
    // The composer floats over the bottom of the stream; bring a target to the middle before clicking it.
    const center = async target => { await target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' })); await win.waitForTimeout(150) }
    for (const c of cases) {
      const startPosts = runPosts
      const t0 = Date.now(), r = { key: c.key, name: c.name, prompt: c.prompt, ok: false, turns: [], checks: [], sessionId: c.sid }
      report.results.push(r); console.log(`START ${c.key}`); save()
      const check = (label, value) => { r.checks.push({ label, ok: !!value }); assert.ok(value, label) }
      try {
        await open(c)
        const { ev, docs } = await turn(c, r, c.prompt)
        const ui = win.locator('.intelligent-ui').last()
        check('普通提问产生可操作的原生回答', docs.length > 0 && await ui.count() > 0)
        check('原生文档完整呈现', await ui.getAttribute('data-complete') === 'true')
        await screenshot(c, 'initial', ui)
        const before = runPosts
        check('首次提问只发起一次运行请求', before === startPosts + 1)
        // What the model looked up is judged after everything else: a model that skipped it must not hide how the answer rendered.
        let last = () => {}
        if (c.key === 'user-dinner') {
          const number = ui.locator('.iui-number').first(), output = number.locator('output')
          const n0 = Number(await output.innerText()), quantities = await ui.locator('.iui-quantity').allTextContents()
          check('默认人数与可缩放食材', n0 === 4 && quantities.length > 0)
          for (let i = 0; i < 10 && Number(await output.innerText()) < 6; i++) await number.getByRole('button').last().click()
          const scaled = await ui.locator('.iui-quantity').allTextContents(), amount = s => Number(s.replace(/,/g, '').match(/[\d.]+/)?.[0])
          check('4改6人后所有食材按1.5倍缩放', Number(await output.innerText()) === 6 && scaled.length === quantities.length && scaled.every((s, i) => Math.abs(amount(s) - amount(quantities[i]) * 1.5) < 0.11))
          const rows = await ui.locator('.iui-check-rows').allTextContents()
          await ui.locator('input[type=radio]:not(:checked)').last().check()
          check('切换主菜后采购内容变化', JSON.stringify(rows) !== JSON.stringify(await ui.locator('.iui-check-rows').allTextContents()))
          await ui.getByRole('checkbox').first().check()
        } else if (c.kind === 'list' && c.key !== 'user-study') {
          check('清单任务数量合理', await ui.getByRole('checkbox').count() >= (c.min || 10))
          if (c.key === 'user-moving') check('待办按单列排列便于顺序阅读', await ui.locator('.iui-check-rows').first().evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length === 1))
          await ui.getByRole('checkbox').nth(0).check(); await ui.getByRole('checkbox').nth(1).check()
          r.clipboard = []
          const lists = ui.locator('.iui-checklist')
          for (let i = 0; i < await lists.count(); i++) {
            const list = lists.nth(i), labels = await list.locator('.iui-check-rows label > span:first-of-type').allTextContents()
            await list.getByRole('button', { name: '复制清单', exact: true }).click()
            let clip = ''
            for (let tries = 0; tries < 25; tries++) {
              clip = await app.evaluate(({ clipboard }) => clipboard.readText())
              if (labels.every(label => clip.includes(label))) break
              await sleep(100)
            }
            r.clipboard.push(clip)
            check(`第${i + 1}组复制包含全部事项`, labels.length > 0 && labels.every(label => clip.includes(label)))
          }
          check('复制保留完成状态', r.clipboard.join('\n').includes('☑'))
          await win.reload(); await open(c)
          check('刷新后保留两项勾选', await win.locator('.intelligent-ui input[type=checkbox]:checked').count() === 2)
        } else if (c.key === 'user-study') {
          // #1086 03a: the user ticks two tasks and says nothing about them. The ticks themselves must reach the model,
          // and the new plan must not schedule them again. The old version restated progress in the message, which passed either way.
          const originalId = await ui.getAttribute('data-document-id')
          const original = win.locator(`[data-document-id="${originalId}"]`).first()
          const progress = original.locator('.iui-plan-row progress')
          const isPlan = await progress.count() > 0
          const current = isPlan ? original.locator('[data-plan="focus"]') : original
          const total = isPlan ? Number(await progress.getAttribute('max')) : await original.getByRole('checkbox').count()
          check('复习任务可勾选', total >= 7)
          const unchecked = current.getByRole('checkbox', { checked: false })
          if (isPlan) check('展开的清单至少有两项可勾选', await unchecked.count() >= 2)
          check('学习任务按单列排列', await current.locator('.iui-check-rows').first().evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length === 1))
          // Finishing a list moves focus to the next one. Read the label from the same visible box before ticking it.
          const tickNext = async (choices = unchecked) => {
            const box = choices.first()
            const label = await box.evaluate(el => el.labels[0].querySelector('span').firstChild?.textContent?.trim() || '')
            await box.check()
            return label
          }
          const ticked = [await tickNext(), await tickNext()]
          r.ticked = ticked
          check('勾选两项没有发起运行请求', runPosts === before)
          const next = await turn(c, r, '接着安排剩下的复习，明天只有20分钟。')
          check('续问只发起一次运行请求', runPosts === before + 1)
          const sent = (next.req.ui_state || []).find(s => s.documentId === originalId)
          r.sentState = sent || null
          const sentDone = sent ? sent.checklists.flatMap(l => l.items.filter(i => i.done).map(i => i.label)) : []
          check('续问带上卡片上勾掉的两项', sentDone.length === 2 && ticked.every(t => sentDone.some(s => s.startsWith(t))))
          // The engine took it: receipt in the response and an injection line for this very run (count and length only).
          check('引擎回执收下了这张卡', (next.body.uiStateSeen || []).some(x => x.documentId === originalId))
          const engineLog = (() => { try { return fs.readFileSync(path.join(OUT, 'engine.log'), 'utf8') } catch { return '' } })()
          check('引擎把卡片状态写进了这一轮的上下文', engineLog.includes(`[intelligent-ui] card state injected run=${next.runId} `))
          const replyText = `${next.ev.content || ''}\n${JSON.stringify(next.docs)}`
          check('回复给出了新的安排', /明天|明日|第二天|次日/.test(replyText) && /20/.test(replyText) && (next.docs.length > 0 || String(next.ev.content || '').length > 120))
          const norm = t => String(t).replace(/[\s，,。.：:；;（）()【】\[\]·、—\-]/g, '')
          const relisted = ticked.filter(t => next.docs.some(d => (d.blocks || []).some(b => b.kind === 'checklist' && b.items.some(i => norm(i.label).includes(norm(t))))))
          const proseLines = String(next.ev.content || '').split('\n').filter(line => ticked.some(t => norm(line).includes(norm(t))))
          r.relisted = relisted
          check('新计划没把勾掉的两项重新排成待办', relisted.length === 0 && proseLines.every(line => /完成|做完|已勾|✓|☑|✅|done/i.test(line)))
          check('没有要用户重述进度', !/(完成了哪些|做完了哪些|哪些(已经|已)?完成|进度如何|告诉我.{0,12}(完成|进度))/.test(String(next.ev.content || '')))
          // turn() sees the engine's done before the transcript necessarily settles. A separate card has no
          // version marker, so give the renderer the full window before taking the original-card path.
          const busy = win.locator('.t2c-stop, .t2-asst[data-streaming], .iui-carry-status[data-tone="pending"]')
          const stub = original.locator('.iui10-stubwrap')
          const latest = win.locator('.intelligent-ui[data-complete="true"][data-iui-key]:not(.iui10-previous)')
          const meta = latest.locator('.iui10-meta')
          const folded = () => original.locator('.iui10-body').evaluateAll(([body]) =>
            body?.inert && body.getBoundingClientRect().height < 2 && !body.getAnimations().length)
          const deadline = Date.now() + 10000
          while (Date.now() < deadline) {
            if (await stub.count() && await meta.count() && await busy.count() === 0 && await folded()) break
            await sleep(100)
          }
          check('续排回复已结束', await busy.count() === 0)
          check('后续回复不清掉原回答已勾任务', await original.locator('input[type=checkbox]:checked').count() === 2)
          // A one-sided version link is a failed assertion, never a reason to fall back to the original.
          const [heading] = await meta.allTextContents()
          const versioned = await stub.count() > 0 || heading !== undefined
          const target = versioned ? latest : original
          const targetIsPlan = await target.locator('.iui-plan-row progress').count() > 0
          let targetName = '原卡', ref = sent
          if (versioned) {
            check('原卡收成一行版本记录', await stub.locator('.iui10-stub[aria-expanded="false"]').isVisible() && await stub.locator('.iui10-link').isVisible() && await folded())
            check('原卡没有可勾选的任务', await original.locator('input[type=checkbox]:enabled').count() === 0)
            const revision = heading?.match(/(第 \d+ 版) · 接续上一版，带入已完成 2 项/)
            check('最新版接续上一版的两项已完成记录', revision && await latest.count() === 1 && await meta.isVisible())
            const [, callId, documentId] = JSON.parse(await latest.getAttribute('data-iui-key'))
            check('最新版的调用和文档可识别', callId && documentId === await latest.getAttribute('data-document-id'))
            targetName = revision[1]
            ref = { callId, documentId }
            if (targetIsPlan) {
              const history = await latest.locator('.iui-carry-history').allTextContents()
              check('新版计划把先前勾掉的两项列为历史', sentDone.every(t => history.some(line => line.includes(t))))
            }
          }
          const active = targetIsPlan ? target.locator('[data-plan="focus"]') : target
          const remaining = active.getByRole('checkbox', { checked: false, disabled: false })
          check(`${targetName}有下一项可勾选`, await remaining.first().isVisible())
          // Reopening version 1 changes the action's source, not the card that received the new tick.
          const tickRef = ref
          const tickBlock = await remaining.first().evaluate(el => el.closest('[data-block-id]')?.dataset.blockId)
          const newlyTicked = await tickNext(remaining)
          check('勾选下一项没有发起运行请求', runPosts === before + 1)
          // A follow-up either sends immediately or puts a draft in the composer. Ignore copy and local commands.
          const composeTitle = '放进输入框，改好再发'
          const followUp = async card => {
            const actions = card.locator(`.iui-actions button:is(.t2-suggest-chip, [title="${composeTitle}"]):enabled:visible`)
            const readyBy = Date.now() + 2000
            while (Date.now() < readyBy && !(await actions.first().isVisible())) await sleep(100)
            const refine = actions.filter({ hasText: /细化/ })
            return (await refine.count() ? refine : actions).first()
          }
          let action = await followUp(target)
          if (versioned && !(await action.isVisible())) {
            // The model may leave the action on version 1. Reopen it without moving the new tick off the latest card.
            const toggle = stub.locator('.iui10-stub')
            await center(toggle)
            await toggle.click()
            const body = original.locator('.iui10-body[data-open="true"]:not([inert])')
            await body.waitFor({ state: 'visible', timeout: 3000 })
            await body.evaluate(async el => { await Promise.allSettled(el.getAnimations().map(a => a.finished)) })
            check('第 1 版展开后勾选仍只读', await toggle.getAttribute('aria-expanded') === 'true'
              && await original.locator('input[type=checkbox]:enabled').count() === 0
              && await original.locator('input[type=checkbox]:checked').count() === 2)
            action = await followUp(body)
            targetName = '第 1 版'
            ref = sent
          }
          const available = await action.isVisible()
          const missing = versioned ? '模型这次没给追问入口（最新版和第 1 版均无）' : '模型这次没给追问入口（在原卡）'
          check(available ? `${targetName}存在继续细化的入口` : missing, available)
          await center(action)
          const draft = await action.getAttribute('title') === composeTitle ? win.locator('.t2c-ta').first() : null
          if (draft) {
            // Match the clicked compose button within its own block, even when two actions share a label.
            const { blockId, index } = await action.evaluate(el => ({
              blockId: el.closest('[data-block-id]')?.dataset.blockId,
              index: [...el.closest('.iui-actions').querySelectorAll('button')].filter(b => b.title === el.title).indexOf(el),
            }))
            const call = (ref === sent ? ev : next.ev).calls.find(c => c.name === 'intelligent_ui' && c.id === ref.callId)
            const doc = parse(parse(call?.arguments)?.document)
            const block = doc?.blocks?.find(b => b.kind === 'actions' && b.id === blockId)
            const prompt = block?.items.filter(a => a.kind === 'compose')[index]?.prompt?.replace(/\r\n?/g, '\n')
            check(`${targetName}的追问动作有对应原文`, doc?.id === ref.documentId && prompt)
            check('追问前输入框为空', !(await draft.inputValue()).trim())
            await action.click()
            const filledBy = Date.now() + 3000
            while (Date.now() < filledBy && await draft.inputValue() !== prompt) await sleep(100)
            check(`${targetName}将追问原文填入输入框且未自动发送`, await draft.inputValue() === prompt && runPosts === before + 1)
          }
          const asked = await turn(c, r, null, () => draft ? draft.press('Enter') : action.click())
          check('卡内追问只发起一次运行请求', runPosts === before + 2)
          if (draft) {
            // Receipts identify cards, not items. Only count ticks in the matching request from that same turn.
            const receivedTick = (turn, card, label, blockId) => {
              const matches = s => s.callId === card.callId && s.documentId === card.documentId
              if (!label || !turn.body.uiStateSeen?.some(matches)) return false
              const snapshot = turn.req.ui_state?.find(matches)
              // Snapshot labels can include a quantity after the visible task text.
              return snapshot?.checklists.some(list => (!blockId || list.blockId === blockId) && list.items.some(item =>
                item.done === true && (item.label === label || item.label.startsWith(`${label} `))))
            }
            check('草稿追问前已送达原卡勾选的两项', ticked.every(t => receivedTick(next, sent, t)))
            check('草稿追问送达本次新勾选的第三项', tickBlock && receivedTick(asked, tickRef, newlyTicked, tickBlock))
          } else {
            check(`卡内追问不重复带${targetName}的状态`, !(asked.req.ui_state || []).some(s => s.documentId === ref.documentId && s.callId === ref.callId))
            check('卡内追问写明三项已完成', [...ticked, newlyTicked].every(t => t && asked.req.message.includes(`☑ ${t}`)))
          }
        } else if (c.kind === 'pick') {
          const expectedImages = c.images.map(img), n = expectedImages.length
          await win.waitForFunction(n => { const imgs = [...document.querySelectorAll('.intelligent-ui img')]; return imgs.length >= n && imgs.every(i => i.complete && i.naturalWidth > 0) }, n, { timeout: 30000 })
          const renderedImages = await ui.locator('img').evaluateAll(imgs => imgs.map(i => i.src))
          r.renderedImageUrls = renderedImages
          check('原始候选图全部加载成功且没有替换', new Set(renderedImages).size === n && expectedImages.every(url => renderedImages.includes(url)) && renderedImages.every(url => expectedImages.includes(url)))
          const cards = ui.locator('.iui-pick-card'), radios = ui.getByRole('radio')
          check('候选图并成一排可选图卡，同一张图不重复出现', await cards.count() === n && renderedImages.length === n)
          await center(cards.last()); await cards.last().click()
          check('点图卡就是选它', await radios.last().isChecked() && await cards.last().getAttribute('data-selected') !== null)
          await center(cards.first()); await cards.first().hover(); await cards.first().getByRole('button', { name: '展开原图', exact: true }).click()
          check('放大看图不改变选择', await ui.locator('.iui-pick-card[data-expanded]').count() === 1 && await radios.last().isChecked())
          await screenshot(c, 'expanded', ui)
          await center(cards.first()); await cards.first().getByRole('button', { name: '收起原图', exact: true }).click()
          r.inspectedImageUrls = inspectionCoverage(ev)
          last = () => check('每张候选图都有导航、截图及实际看图回执', expectedImages.every(url => r.inspectedImageUrls.includes(url)))
        } else if (c.kind === 'compare' && c.pool) {
          check('有可以自己切换的选项', await ui.getByRole('radio').count() >= 2)
          // Pick an option that is not the current one: the model decides which option starts selected.
          const other = ui.locator('input[type=radio]:not(:checked)').last(), shown = await ui.innerText()
          await center(other); await other.check()
          check('切换选项后内容跟着变', shown !== await ui.innerText())
        } else if (c.key === 'user-research') {
          // web_fetch ends a result it judges to be a script-rendered shell with a "[note] web_fetch got almost none of this
          // page's text …" paragraph (tangu-agent/src/tools/builtin/webFetch.ts jsShellNote; test/webFetchShellNote.test.ts pins
          // the wording). That paragraph alone is 250+ characters, so it must not count toward the length line: with it, a
          // result that holds nothing but the page title reads as retrieved page text.
          const NOTE = "\n\n[note] web_fetch got almost none of this page's text"
          // 有网页围栏(12-07 起)就只数围栏里的正文:前言、标签和尾注都不算页面文字
          const textLength = x => { const inner = fencedText(x.result); if (inner != null) return inner.length; const i = x.name === 'web_fetch' ? x.result.lastIndexOf(NOTE) : -1; return i < 0 ? x.result.length : i }
          r.retrievedUrls = ev.results.filter(x => ['web_fetch', 'browser_navigate'].includes(x.name) && succeeded(x) && textLength(x) > 400).map(x => {
            const call = ev.calls.find(c => c.id === x.id)
            return parse(x.result)?.url || parse(call?.arguments)?.url
          }).filter(Boolean)
          last = () => check('实际取得两家官方网页正文', r.retrievedUrls.some(x => official(x, 'obsidian.md')) && r.retrievedUrls.some(x => official(x, 'notion.so') || official(x, 'notion.com')))
          const sources = ui.locator('.iui-source'), links = await sources.locator('a').evaluateAll(es => es.map(a => a.href))
          check('提供两家官方来源', links.some(x => official(x, 'obsidian.md')) && links.some(x => official(x, 'notion.so') || official(x, 'notion.com')))
          await sources.locator('summary').first().click()
          check('网页摘要可展开', await sources.locator('details[open]').count() > 0)
          r.sourceUrls = links
          // The page this click opened = the one whose document was loaded from the link's address after the click.
          // Its current address proves nothing: obsidian.md/help rewrites the address bar once loaded. npm run check:sourceopen
          const since = await app.evaluate(openedPage.watch)
          await sources.locator('a').first().click()
          for (let i = 0; i < 40; i++) {
            r.openedSource = await app.evaluate(openedPage.find, { href: links[0], since })
            if (r.openedSource?.title) break
            await sleep(500)
          }
          if (!r.openedSource) r.loadedAfterClick = await app.evaluate(openedPage.loadedSince, since)
          check('点击来源实际打开官方网页', openedPage.ok(r.openedSource))
          await open(c)
        }
        if (c.key !== 'user-study') check('本地操作没有发起运行请求', runPosts === before)
        // Rendering contract on what a real model actually wrote, whatever shape that took.
        r.look = await win.locator('.intelligent-ui[data-complete="true"]').evaluateAll(els => els.map(el => ({
          title: getComputedStyle(el.querySelector('.iui-title')).fontSize,
          prose: [...new Set([...el.querySelectorAll('.iui-prose')].map(p => getComputedStyle(p).fontSize))],
          oldToolbar: el.querySelectorAll('.iui-list-toolbar').length,
          lists: el.querySelectorAll('.iui-checklist').length, heads: el.querySelectorAll('.iui-checklist > .iui-list-head').length,
          // Facts of the items that share a visual row must start on the same line. Rows come from the
          // actual layout, so a narrow answer whose items stack has nothing to compare.
          misaligned: [...el.querySelectorAll('.iui-comparison')].filter(grid => {
            const rows = new Map()
            for (const item of grid.children) {
              const top = Math.round(item.getBoundingClientRect().top), facts = item.querySelector('ul:not(:empty)')
              if (facts) rows.set(top, [...(rows.get(top) || []), facts.getBoundingClientRect().top])
            }
            return [...rows.values()].some(tops => Math.max(...tops) - Math.min(...tops) > 1)
          }).length,
          kinds: [...el.querySelectorAll('.iui-block')].map(b => b.className.replace('iui-block iui-block-', '')), seg: el.querySelectorAll('.iui-seg').length, pick: el.querySelectorAll('.iui-pick').length,
        })))
        check('新版界面：标题与正文字号、清单标题行、对比对齐', r.look.length > 0 && r.look.every(d => d.title === '17.5px' && d.prose.every(s => s === '14px') && d.oldToolbar === 0 && d.lists === d.heads && d.misaligned === 0))
        check('可用宽度无横向溢出', await win.locator('.intelligent-ui').last().evaluate(el => el.scrollWidth <= el.clientWidth + 1))
        await screenshot(c, 'interacted')
        last()
        r.messages = (await api(`/agent/sessions/${c.sid}/messages`)).messages
        check('每个运行请求都对应一个不同的运行', runPosts - startPosts === r.turns.length && new Set(r.turns.map(t => t.runId)).size === r.turns.length)
        r.ok = true
      } catch (e) { r.error = String(e.stack || e); await win.screenshot({ path: path.join(shots, `${c.key}-failure.png`) }).catch(() => {}) }
      r.ms = Date.now() - t0
      r.interactionUsage = interactionUsage(r.turns, runPosts - startPosts)
      r.detail = r.error || r.checks.map(x => x.label).join('；')
      r.toolCalls = r.turns.flatMap(t => t.tools)
      r.output = r.turns.map((t, i) => `用户第${i + 1}轮：${t.prompt}\n模型：${t.content}\n界面：${t.documents.map(d => JSON.stringify(d)).join('\n')}`).join('\n\n')
      r.pageErrors = [...pageErrors]; save(); console.log(`${r.ok ? 'PASS' : 'FAIL'} ${c.key}: ${r.error || r.checks.length + ' checks'}`)
    }
  } catch (e) {
    if (win) {
      await win.screenshot({ path: path.join(shots, 'startup-failure.png') }).catch(() => {})
      fs.writeFileSync(path.join(OUT, 'intelligent-users-startup-evidence.json'), JSON.stringify({ error: String(e.stack || e), ui: await win.locator('body').innerText().catch(() => ''), pageErrors }, null, 2))
    }
    throw e
  } finally { report.finishedAt = new Date().toISOString(); save(); await app?.close().catch(() => {}); fs.rmSync(home, { recursive: true, force: true }) }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
