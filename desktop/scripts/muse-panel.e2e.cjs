/**
 * Muse 面板「叫醒」与「最近几轮」(2026-11-08,Muse Space 右栏方案 B 里不等主区模板先上的两件)的真 Electron 台架。
 * 桩引擎按新引擎的两条路由回(POST /agent/special/muse/wake、GET /agent/special/muse/rounds),量渲染与接线:
 *  A 状态行:空闲时右边出「叫醒」;点了 → 引擎收到 POST /muse/wake,下面写「叫醒了，马上开始」、按钮收起;
 *    被让位挡着 → 写「你那边有对话在跑，跑完它就醒」;起来了 → 「正在想」、不出叫醒;
 *  B 最近几轮:在跑的那轮不列;每行 时间 · 怎么醒的 · 用了多久 / 写了几个文件 · 提了几条待办;规则按名字、失败写原因;
 *    点一行 → 打开那一轮的会话(主区新标签显示它的内容);点回主区「Muse」标签 → 右栏回到面板;不设「全部」;
 *  C 旧引擎(status 没有 wakePending、rounds 404)→ 两块都不画;
 *  D 英文界面的文案;
 *  E 后台额度停摆(中英各一遍):面板状态行、欠着的、最近几轮;今日简报的状态卡;信里的卡(停着 / 试过 / 恢复后);私聊末尾一行;
 *    「换后台模型」落到资料页并展开那个菜单。引擎只给一份 quotaPause,几处写的是同一件事。
 * 亮 / 暗各拍一张右栏(SHOT_DIR 指定出图目录;缺省系统临时目录)。
 *
 *   npx electron-vite build
 *   node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="Muse 面板台架" --eta=3 -- node scripts/muse-panel.e2e.cjs
 * 负对照:同一脚本对着没有这两块的构建跑(main 上 11-08 之前)→ A、B、D 全红,C 照绿。
 */
const path = require('path')
const { launch, boot, shotDir, makeReporter, sleep } = require('./lib/uiux-electron.cjs')

const OUT = shotDir('muse-panel')
const MIN = 60_000
const now = Date.now()
const st = {
  enabled: true, hasModel: true, running: false, restartsThisWindow: 1, maxRestartsPerWindow: 6, lastCycleAt: now - 38 * MIN, lastError: null,
  sessionId: 'mr-1', mode: 'ask', heartbeatMinutes: 120, pendingApprovals: 0, sleepUntil: null, sleepReason: null, spaceStamp: 0,
  wakePending: false, wakeBlocked: null,
}
const ROUNDS = [
  { runId: 'r0', sessionId: 'mr-0', status: 'running', trigger: 'heartbeat', startedAt: now - 1 * MIN, endedAt: null, files: 0, todos: 0, error: null },
  { runId: 'r1', sessionId: 'mr-1', status: 'done', trigger: 'manual', startedAt: now - 38 * MIN, endedAt: now - 37 * MIN, files: 2, todos: 1, error: null },
  { runId: 'r2', sessionId: 'mr-2', status: 'failed', trigger: 'rule:t1', startedAt: now - 3 * 60 * MIN, endedAt: now - 3 * 60 * MIN + 20_000, files: 0, todos: 0, error: 'upstream 529' },
  { runId: 'r3', sessionId: 'mr-3', status: 'done', trigger: 'heartbeat', startedAt: now - 5 * 60 * MIN, endedAt: now - 5 * 60 * MIN + 95_000, files: 0, todos: 0, error: null },
]
const ROUND2_TEXT = '规则那轮写到一半:上游 529,这轮先停在这里。'
const TRIGGERS = [{ id: 't1', desc: '打开 Figma 时提醒伸展', cond: { type: 'event_seen', match: 'Figma' }, enabled: true, cooldownHours: 1 }]

// ── E 的数据:12 月 21 日停下,26 日恢复 ──
const year = new Date().getFullYear()
const day = (m, d, h, mi) => new Date(year, m - 1, d, h, mi).getTime()
const sql = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19)
const PAUSE_ID = '33333333-3333-4333-8333-333333333333'
const WEEKLY = { name: 'Weekly plugin check', dueAt: day(12, 22, 23, 0), lasting: true }
const REMIND = { name: 'Send the book list', dueAt: day(12, 23, 9, 0), lasting: false }
const PAUSE = { id: PAUSE_ID, phase: 'stopped', chatgpt: true, modelId: 'codex/gpt-6-luna', startedAt: day(12, 21, 21, 0), resetAt: day(12, 26, 22, 3), triedAt: null, owed: [WEEKLY], result: null }
const RESULT = { runId: 'q1', sessionId: 'mr-1', at: day(12, 26, 22, 4), via: 'quota', done: [WEEKLY], skipped: [REMIND], half: [] }
const quotaRounds = (done) => [
  ...(done ? [{ runId: 'q1', sessionId: 'mr-1', status: 'done', trigger: 'catchup', startedAt: RESULT.at, endedAt: RESULT.at + 3 * MIN, files: 1, todos: 0, error: null, caught: { done: [WEEKLY], skipped: [REMIND], half: [] } }] : []),
  { runId: 'q2', sessionId: 'mr-2', status: 'failed', trigger: 'heartbeat', startedAt: PAUSE.startedAt, endedAt: PAUSE.startedAt + 6000, files: 0, todos: 0, error: 'usage limit', quota: 'chatgpt', stopped: { until: done ? RESULT.at : null } },
  { runId: 'q3', sessionId: 'mr-3', status: 'done', trigger: 'heartbeat', startedAt: PAUSE.startedAt - 120 * MIN, endedAt: PAUSE.startedAt - 118 * MIN, files: 1, todos: 0, error: null },
]
const letterOf = (done) => ({ id: 'l-q', sender_kind: 'agent', sender_id: 'muse', origin_broadcast_id: null, thread: { kind: 'quota-pause', pauseId: PAUSE_ID }, read_at: null, archived_at: null, created_at: sql(PAUSE.startedAt),
  title: done ? '后台已恢复：ChatGPT 额度回来了' : '后台停下了：ChatGPT 额度用完', title_en: done ? 'Background runs resumed: ChatGPT quota is back' : 'Background runs paused: ChatGPT quota used up',
  body: done ? '卜算子接着跑了。' : '卜算子在后台走的是你的 ChatGPT 订阅。', body_en: done ? 'Muse picked up again.' : 'Muse runs in the background on your ChatGPT plan.' })
const DM = { id: 'dm-muse', title: 'Muse', summary: '', model_id: 'cloud-auto', archived: false, emoji: null, project_path: null, project_name: null, projectless: true, agent_config: { soloAgentSlug: 'muse', agentSlug: 'muse', execMode: 'host', cwd: '/tmp/muse-lib', preset: null }, created_at: sql(now - 86_400_000), updated_at: sql(now) }
const superView = () => ({ enabled: true, model: '', followModel: 'codex/gpt-6-luna', quotaPause: PAUSE, entries: [], impressions: {}, spent: 0, total: 1_000_000, hours: 5, cap: 0, life: 15, socialShare: 15, pace: 60, autonomy: 'work', focus: '', reading: '',
  overview: { remaining: 1, legacy: 0, agents: [{ slug: 'muse', status: 'idle', used: 0, pending: 0, cached: 0, gross: 0, left: 1, projected: 0 }] } })
/** 只在 E 里开:其余几段的桩原样。 */
const quotaStub = (p, method, url) => {
  if (p === '/agent/sessions' && method === 'GET') return { sessions: [DM] }
  if (p === '/agent/sessions/dm-muse/config') return { agent_config: DM.agent_config }
  if (p === '/agent/sessions/dm-muse/read') return { ok: true }
  if (p === '/agent/sessions/dm-muse/messages') return { messages: [{ id: 'u0', role: 'user', content: '每周看一眼装了哪些插件。', timestamp: now - 90 * MIN }, { id: 'a0', role: 'model', agent_slug: 'muse', content: '记下了。', timestamp: now - 89 * MIN }] }
  if (p === '/agent/solo/agent/muse/open') return { session: DM, created: false }
  if (p === '/agent/models') return { models: [{ id: 'cloud-auto', name: 'Auto', provider: 'forsion', source: 'forsion' }, { id: 'codex/gpt-6-luna', name: 'GPT 6 Luna', provider: 'codex', source: 'direct' }], defaultModelId: 'cloud-auto', directProviders: [] }
  if (p === '/agent/special/super') return url.searchParams.has('flags') ? { enabled: ['muse'] } : superView()
  if (p === '/agent/special/muse/rounds') return { rounds: quotaRounds(world.quota === 'done') }
  if (p === `/agent/special/muse/pause/${PAUSE_ID}`) return { pause: world.quota === 'done' ? { ...PAUSE, phase: 'done', owed: [], result: RESULT } : st.quotaPause }
  if (p === '/agent/special/muse/space' && method === 'GET') return { view: { enabled: true, hasDoc: true, libraryRoot: '/tmp/muse-lib', hero: null, prepared: [], cards: [{ key: 'status', ref: { builtin: 'status' }, source: 'default' }], hidden: [], proposed: [], sections: { prepared: true, today: true }, rev: { doc: 1, placement: 0 }, problems: [], stoppedAt: null } }
  if (p === '/agent/inbox') return { messages: url.searchParams.get('filter') === 'archived' ? [] : [letterOf(world.quota === 'done')] }
  if (p === '/agent/inbox/unread-count') return { count: 1, latestId: 'l-q', latestAt: sql(PAUSE.startedAt), revision: String(world.quota) }
  return undefined
}

const world = { legacy: false, wakes: 0, reads: new Set(), quota: '' }
const override = async ({ path: p, method, url }) => {
  if (/\/agent\/sessions\/mr-\d/.test(p) || /session_id=mr-\d/.test(url.search)) world.reads.add((p.match(/mr-\d/) || url.search.match(/mr-\d/))[0])
  const quota = world.quota && quotaStub(p, method, url)
  if (quota) return quota
  if (p === '/agent/sessions/mr-2/messages') return { messages: [{ id: 'm-r2', role: 'assistant', content: ROUND2_TEXT, timestamp: now - 3 * 60 * MIN + 15_000 }] }
  if (p === '/agent/special/muse/status') {
    if (!world.legacy) return { status: st }
    const { wakePending, wakeBlocked, ...old } = st // 旧引擎:没有这两个字段
    return { status: old }
  }
  if (p === '/agent/special/muse/wake' && method === 'POST') {
    if (world.legacy) return { __code: 404, body: { detail: 'Not found' } }
    world.wakes++
    st.wakePending = !world.quota
    if (world.quota) st.quotaPause = { ...PAUSE, triedAt: now }
    return { status: st }
  }
  if (p === '/agent/special/muse/rounds') return world.legacy ? { __code: 404, body: { detail: 'Not found' } } : { rounds: ROUNDS }
  if (p === '/agent/special/muse/triggers') return { triggers: TRIGGERS }
  if (p === '/agent/special/muse/todos') return { todos: [] }
  if (p === '/agent/special/approvals') return { approvals: [] }
  if (p === '/agent/special/schedule' && method === 'GET') return { schedules: [] }
  if (p === '/agent/special/muse/library') return { root: '/tmp/muse-lib', files: [] }
  return undefined
}

async function main() {
  const r = makeReporter()
  const ctx = await launch({ tag: 'muse-panel', fixtures: { agents: [{ slug: 'muse', name: 'Muse', nameZh: '卜算子', nameEn: 'Muse', description: 'Muse', createdBy: 'system' }], sessions: [] }, stubOverride: override })
  const { app, win } = ctx
  const panel = win.locator('[data-muse-panel]').first()
  const text = () => panel.innerText().catch(() => '')
  const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(250) } return false }
  const shot = async (name) => { await sleep(400); const f = path.join(OUT, `${name}.png`); await panel.screenshot({ path: f }); r.note('shot', f) }
  // 直接以某个 Space 启动:缺省的左侧条上没有 Muse
  const goSpace = async (id) => { await win.evaluate((v) => { localStorage.setItem('forsion_default_space', v); localStorage.setItem('forsion_tangu_active_space', v) }, id); await win.reload(); await win.waitForSelector('.dv-groupview', { timeout: 30000 }); await sleep(1200) }
  // 回到面板:点开一轮后那个会话开在 Muse Space 主区的新标签里,右栏按「主视图规则」换成它的伴随面板(Muse 面板还在,压在后面)。
  // 用户回来 = 点主区的「Muse」标签;再点一次 Ribbon 上的 Muse(已是当前 Space)不会把它翻回来。
  const backToPanel = async () => {
    if ((await win.evaluate(() => localStorage.getItem('forsion_tangu_active_space'))) !== 'muse') await goSpace('muse')
    if (!(await panel.isVisible().catch(() => false))) await win.locator('.dv-tab', { hasText: /卜算子|Muse/ }).first().click().catch(() => {})
    await panel.waitFor({ timeout: 15000 })
  }
  const reload = async () => { await win.reload(); await win.waitForSelector('.dv-groupview', { timeout: 30000 }); await backToPanel() }
  const theme = async (mode) => {
    await win.evaluate((m) => { localStorage.setItem('forsion_theme_pref', m); localStorage.setItem('forsion_theme', m) }, mode)
    await reload()
  }
  try {
    await boot(app, win, { space: null, width: 1512, height: 950 })
    await goSpace('muse')
    r.check('进 Muse Space', await panel.waitFor({ timeout: 15000 }).then(() => true, () => false))
    await until(async () => (await win.locator('[data-section="rounds"] .mv-round').count()) > 0)

    // ── B 最近几轮 ──
    const rows = win.locator('[data-section="rounds"] .mv-round')
    const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-round-id')))
    r.check('B1 最近几轮三行,在跑的那轮不列', JSON.stringify(ids) === JSON.stringify(['r1', 'r2', 'r3']), JSON.stringify(ids))
    const [t1, t2, t3] = await rows.evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')))
    r.check('B2 叫醒那轮:你叫醒的 · 1 分钟 / 写了 2 个文件 · 提了 1 条待办', /你叫醒的 · 1 分钟/.test(t1) && /写了 2 个文件 · 提了 1 条待办/.test(t1), t1)
    r.check('B3 规则那轮写规则名,失败写原因', /规则「打开 Figma 时提醒伸展」 · 20 秒/.test(t2) && /没跑完：upstream 529/.test(t2), t2)
    r.check('B4 心跳那轮:心跳 · 2 分钟 / 没写文件，也没提待办', /心跳 · 2 分钟/.test(t3) && /没写文件，也没提待办/.test(t3), t3)

    // ── A 叫醒 ──
    const wakeBtn = panel.locator('[data-action="muse-wake"]')
    r.check('A1 空闲时状态行右边出「叫醒」', (await wakeBtn.count()) === 1 && (await wakeBtn.innerText()) === '叫醒')
    await shot('p-idle-light')
    await wakeBtn.click()
    r.check('A2 点了 → 引擎收到 POST /agent/special/muse/wake', await until(async () => world.wakes === 1), `wakes=${world.wakes}`)
    r.check('A3 下面写「叫醒了，马上开始」,按钮收起', await until(async () => /叫醒了，马上开始/.test(await text()) && (await wakeBtn.count()) === 0), await text())
    st.wakeBlocked = 'userActive'
    r.check('A4 被让位挡着 → 写「你那边有对话在跑，跑完它就醒」', await until(async () => /你那边有对话在跑，跑完它就醒/.test(await text())), await text())
    st.wakePending = false; st.wakeBlocked = null; st.running = true
    r.check('A5 起来了 → 状态「正在想」,不出叫醒、不留提示', await until(async () => /正在想/.test(await text()) && (await wakeBtn.count()) === 0 && (await win.locator('[data-wake-note]').count()) === 0), await text())
    st.running = false

    // ── B 点一行 / 全部 ──
    await win.locator('[data-round-id="r2"]').click()
    r.check('B5 点一行 → 打开那一轮的会话,主区显示它的内容', await until(async () => world.reads.has('mr-2') && /上游 529,这轮先停在这里/.test(await win.locator('.t2-stream-inner:visible').first().innerText().catch(() => ''))), JSON.stringify([...world.reads]))
    await backToPanel()
    r.check('B5b 点回主区「Muse」标签 → 右栏回到 Muse 面板', await panel.isVisible())
    r.check('B6 「最近几轮」不带「全部」链接(自动化里只看得到最新一轮,链过去名不副实)', (await win.locator('[data-section="rounds"] .mv-link').count()) === 0)

    // ── 暗色 ──
    await theme('dark')
    await until(async () => (await win.locator('[data-section="rounds"] .mv-round').count()) === 3)
    await shot('p-idle-dark')
    await theme('light')

    // ── D 英文 ──
    await win.evaluate(() => localStorage.setItem('tangu_locale', 'en'))
    await reload()
    const en = await until(async () => { const s = await text(); return /Wake/.test(s) && /Recent rounds/.test(s) && /You woke it · 1 min/.test(s) && /Wrote 2 files · Added 1 to-do/.test(s) }, 10000)
    r.check('D1 英文:Wake / Recent rounds / You woke it · 1 min / Wrote 2 files · Added 1 to-do', en, (await text()).replace(/\s+/g, ' ').slice(0, 400))
    await shot('p-idle-en')
    // ── E 额度停摆 ──
    const until1 = async (sel, re) => { let got = ''; const ok = await until(async () => { got = (await win.locator(sel).last().innerText().catch(() => '')).replace(/\s+/g, ' ').trim(); return re.test(got) }, 10000); return [ok, got] }
    const openLetter = async (title, small = false) => {
      await win.locator('.rb-space[aria-label^="动态"], .rb-space[aria-label^="Activity"]').first().click()
      await win.getByText(title, { exact: false }).last().click({ timeout: 8000 })
      if (!small) await win.locator('[data-peek-expand]').click({ timeout: 3000 }).catch(() => {})
      await win.locator('[data-quota-card]').last().waitFor({ timeout: 10000 })
    }
    const page = async (name) => { await sleep(500); const f = path.join(OUT, `${name}.png`); await win.screenshot({ path: f }); r.note('shot', f) }
    const quotaCase = async (loc, say) => {
      const has = async (id, what, sel, re) => { const [ok, got] = await until1(sel, re); r.check(`${id} ${loc} ${what}`, ok, got) }
      world.quota = 'stopped'; st.quotaPause = PAUSE; st.lastError = 'usage limit'
      await win.evaluate((l) => localStorage.setItem('tangu_locale', l), loc)
      await goSpace('muse'); await backToPanel()
      await has('E1', '面板状态行', '[data-muse-panel] .mv-st', say.panel)
      await has('E2', '心跳那行写停着,不写下次时间', '[data-next-heartbeat] .mv-time', say.beat)
      await has('E3', '最近几轮:额度那轮写从这里停下', '[data-round-id="q2"]', say.stopped)
      await has('E4', '今日简报的状态卡', '.msb-big', say.card)
      r.check(`E5 ${loc} 停着时不再摆引擎的报错原文、不出「叫醒」`, !/usage limit/.test(await text()) && (await wakeBtn.count()) === 0, (await text()).replace(/\s+/g, ' ').slice(0, 200))
      await page(`q-muse-${loc}`)
      const before = world.wakes
      await panel.locator('[data-action="quota-try"]').click()
      await has('E6', '试一次没成 → 写「试过了」', '[data-muse-panel] [data-quota-owed]', say.tried)
      r.check(`E7 ${loc} 试一次就是叫醒那条接口`, world.wakes === before + 1)

      await openLetter(say.letter)
      await has('E8', '信里的卡:停到几点、欠着的、试过的、两个按钮', '[data-quota-card="stopped"]', say.cardStopped)
      await page(`q-letter-${loc}`)
      await goSpace('muse'); await openLetter(say.letter, true) // 从小窗点:它收起时会还焦点,不能把刚展开的菜单关掉
      await win.locator('[data-choice="quota-model"]').last().click()
      r.check(`E9 ${loc} 换后台模型 → 卜算子资料页,模型菜单已展开`, await until(async () => (await win.locator('[data-agent-profile="muse"] [data-profile-field="museModel"] .is-open').count()) > 0 && (await win.locator('.model-select-menu .quota-same-tag').count()) === 2, 12000))
      r.check(`E9b ${loc} 跳走之后读信的小窗收起,不盖在资料页上`, await until(async () => (await win.locator('[data-quota-card]:visible').count()) === 0, 4000))
      await sleep(800)
      r.check(`E9c ${loc} 小窗收完,模型菜单还开着`, await win.locator('.model-select-menu').isVisible())
      await page(`q-menu-${loc}`)

      st.quotaPause = PAUSE
      await goSpace('tangu')
      await win.locator('.dv-tab', { hasText: /卜算子|Muse/ }).first().click({ timeout: 8000 }) // 唯一的会话就是这段私聊,上一步打开的资料页在它右边
      await has('E10', '私聊末尾一行', '.t2-stream-inner > [data-quota-pause]', say.dm)
      await page(`q-dm-${loc}`)

      world.quota = 'done'; st.quotaPause = null; st.lastError = null
      await openLetter(say.letterDone)
      await has('E11', '恢复后的卡:几点接着跑的、看那一轮(清单在信的正文里,不重复)', '[data-quota-card="done"]', say.cardDone)
      await page(`q-done-${loc}`)
      await goSpace('muse'); await backToPanel()
      await has('E12', '最近几轮:补跑那轮写结果', '[data-round-id="q1"]', say.caught)
      await has('E13', '最近几轮:停到几点', '[data-round-id="q2"]', say.untilWhen)
      r.check(`E14 ${loc} 恢复后面板不再写停着`, (await panel.locator('[data-quota-pause]').count()) === 0)
      await shot(`q-panel-done-${loc}`)
    }
    await quotaCase('zh', {
      panel: /^停着 · ChatGPT 额度用完 ?试一次 12月26日 22:03 恢复，到点自己接着跑 · 换后台模型 欠着 1 件：Weekly plugin check$/, beat: /^停着$/, stopped: /心跳 · 6 秒 没跑成：ChatGPT 额度用完。从这里停下$/,
      card: /^停着 ?ChatGPT 额度用完$/, tried: /^试过了，额度还没回来，仍按 12月26日 22:03 等$/, letter: '后台停下了：ChatGPT 额度用完',
      cardStopped: /停着 ?· ?12月26日 22:03 恢复 欠着 1 件：Weekly plugin check 试过了，.*换后台模型 ?选不走 ChatGPT 订阅的，选好马上接着跑.*试一次 ?额度提前回来了用这个/,
      dm: /^后台停着：ChatGPT 额度用完，12月26日 22:03 恢复。在这里聊天不受影响 ?换后台模型 ?试一次$/, letterDone: '后台已恢复：ChatGPT 额度回来了',
      cardDone: /已恢复 ?· ?12月26日 22:04 接着跑了 ?1? ?看补跑的那一轮$/,
      caught: /补跑 · 3 分钟 补上 1 件：Weekly plugin check 没补 1 件，已经过时：12月23日 09:00 Send the book list$/, untilWhen: /没跑成：ChatGPT 额度用完。从这里停到 12月26日 22:04$/,
    })
    await quotaCase('en', {
      panel: /^Paused · ChatGPT quota used up ?Try now Resets Dec 26, 22:03, then picks up by itself · Change background model 1 item waiting: Weekly plugin check$/, beat: /^Paused$/, stopped: /Heartbeat · 6s Did not finish: ChatGPT quota used up\. Paused from here$/,
      card: /^Paused ?ChatGPT quota used up$/, tried: /^Tried again\. Still no quota, waiting until Dec 26, 22:03$/, letter: 'Background runs paused: ChatGPT quota used up',
      cardStopped: /Paused ?· ?resets Dec 26, 22:03 1 item waiting: Weekly plugin check Tried again\. .*Change background model ?Pick one outside your ChatGPT plan to start right away.*Try now ?In case the quota came back early/,
      dm: /^Background runs paused: ChatGPT quota used up, resets Dec 26, 22:03\. Chatting here still works ?Change background model ?Try now$/, letterDone: 'Background runs resumed: ChatGPT quota is back',
      cardDone: /Resumed ?· ?picked up again Dec 26, 22:04 ?1? ?Open the catch-up run$/,
      caught: /Catch-up · 3 min Caught up on 1 item: Weekly plugin check Skipped 1 item, out of date: Dec 23, 09:00 Send the book list$/, untilWhen: /Did not finish: ChatGPT quota used up\. Paused from here until Dec 26, 22:04$/,
    })
    world.quota = ''; delete st.quotaPause
    await goSpace('muse')

    // ── C 旧引擎 ──(切回中文的同时换成旧引擎:面板按状态签名才重拉「最近几轮」,重载后第一次就该看到 404)
    world.legacy = true
    await win.evaluate(() => localStorage.setItem('tangu_locale', 'zh'))
    await reload()
    r.check('C1 旧引擎(没有 wakePending、rounds 404)→ 不出叫醒、不出最近几轮',
      await until(async () => (await wakeBtn.count()) === 0 && (await win.locator('[data-section="rounds"]').count()) === 0, 10000), await text())
  } catch (e) {
    r.check('台架跑完', false, String((e && e.stack) || e).slice(0, 600))
    const f = path.join(OUT, 'fail.png')
    await win.screenshot({ path: f }).then(() => r.note('fail shot', f), () => {})
    r.note('active space', String(await win.evaluate(() => localStorage.getItem('forsion_tangu_active_space')).catch(() => '?')))
    r.note('dom', JSON.stringify(await win.evaluate(() => ({
      panels: document.querySelectorAll('[data-muse-panel]').length,
      panelRects: [...document.querySelectorAll('[data-muse-panel]')].map((e) => e.getClientRects().length),
      tabs: [...document.querySelectorAll('.dv-tab')].map((e) => `${e.classList.contains('dv-active-tab') ? '*' : ''}${(e.textContent || '').trim()}`),
    })).catch(() => null)))
  } finally {
    await ctx.close()
  }
  process.exit(r.summary() ? 1 : 0)
}

main()
