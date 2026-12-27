/**
 * Muse 私聊里要点的卡与磨合期按钮(方案 Muse与Agent升级_2026-10-29)的真 Electron 台架。桩引擎扮一台 Muse 刚开起来的电脑:
 * 一条主动消息、一张插件卡、六张进卡片堆的卡(三问 / 设置变更 / 两周小结 / 功能推荐 / 观察结果 / 规则)。
 * 断言:
 *  R1 主动消息下面有「有用 / 少来点这种」,卡片消息没有;点了发 verdict,按钮变成「记下了：这类少来」,刷新不再出现
 *  R2 插件卡留在消息里,带「不感兴趣」,不进卡片堆;卡片堆 5 张。点「不感兴趣」先在卡下出理由行(不发请求),「取消」回去,选「时机不对」才发 dismiss + reason;
 *     R2e 勾「附上这条原文」时登录的是 A,发之前换成了 B → 原文带着 A 去发、被 account-changed 挡下,B 那边一条都没有,提示写明换了账号
 *  R3 围栏不进正文;待处理的卡流里一行指向对话最下面
 *  R4 三问:没选时「好了」不可点;选完发 answers;流里变回执
 *  R5 设置卡:旧值 → 新值;点「改」只传 action;回执「已改成 …」
 *  R6 小结:提议采纳行 + 升档问句,「去设置」落到 Muse 设置页、不写卡;改一条(index + text)、删一条、「都对」,记忆跟着动由引擎单测钉
 *  R7 功能卡点「不感兴趣」:动作行原地换成理由行;勾「附上这条原文」+ 选「我早知道了」→ 发 dismiss + reason,收卡之后随账号的反馈通道收到这张卡上的字
 *  R8 规则卡写清当 · 只在 · 做;点「改一下」发 edit,打开画布定位到建好的规则;卡片堆清空
 *  R9 观察结果卡写清天数和命中;「再看 7 天」发 extend,流里变回执
 * 量的是 out/ 产物:改了源码先 `npx electron-vite build`。
 *   node ../.claude/hooks/devlock.cjs run --vehicle=e2e --what="Muse 卡片台架" --eta=3 -- node scripts/muse-cards.e2e.cjs
 *   SHOT_DIR=… 指定截图目录;LANG_EN=1 拍英文;DARK=1 拍深色
 */
const path = require('path')
const { launch, boot, enterSpace, openTanguChats, makeReporter, shotDir } = require('./lib/uiux-electron.cjs')

const MUSE = '5e0d7c11-7a2b-4c1e-9d10-0000000000a1'
const LIB = '/tmp/forsion-musecards-lib'
const at = (m) => new Date(Date.now() - m * 60_000).toISOString().replace('T', ' ').slice(0, 19)
const sess = { id: MUSE, title: 'Muse', summary: '', model_id: 'm1', archived: false, emoji: null, project_path: null, project_name: null, projectless: true,
  agent_config: { soloAgentSlug: 'muse', agentSlug: 'muse', execMode: 'host', cwd: LIB, preset: null }, created_at: at(600), updated_at: at(1) }
const AGENTS = [{ slug: 'muse', name: 'Muse', description: 'Background agent', createdBy: 'system', libraryDir: LIB }]
const fence = (id) => `\`\`\`forsion-muse-card\n{"id":"${id}"}\n\`\`\``
const T0 = Date.now() - 50 * 60_000
const dm = (id, n, origin, content) => ({ id, role: 'model', agent_slug: 'muse', origin, timestamp: T0 + n * 60_000, content })
const MSGS = [
  dm('p1', 1, 'proactive', '下午三点的组会材料还没打开过，要我先列个提纲吗？'),
  dm('c-plugin', 2, 'proactive:card', `这周你开了 9 份 PDF，这个插件能批注和对比。\n\n${fence('plugin')}`),
  dm('c-intro', 3, 'proactive:card', fence('intro')),
  dm('c-settings', 4, 'proactive:card', fence('settings')),
  dm('c-summary', 5, 'proactive:card', fence('summary')),
  dm('c-feature', 6, 'proactive:card', `你常问昨天看过什么。\n\n${fence('feature')}`),
  dm('c-observed', 6.5, 'proactive:notice', fence('rule-observed')),
  dm('c-rule', 7, 'proactive:card', `打开 Figma 时要不要提醒你先活动一下？\n\n${fence('rule')}`),
]
const RULE = { desc: '打开 Figma 时提醒我活动一下', cond: { type: 'computer.app_opened', params: { app: 'Figma' } }, cooldownHours: 2, actions: [{ type: 'remind', title: '先活动一下' }], only: { weekdays: [1, 2, 3, 4, 5] }, maxPerDay: 2 }
const card = (id, kind, payload) => ({ id, kind, key: null, payload, status: 'pending', result: null, created_at: T0, decided_at: null })
const FEATURE_TITLE = '电脑历史'
const ACCOUNT_A = 'https://api.forsion.test::u-a'
const ACCOUNT_B = 'https://api.forsion.test::u-b'
const ITEM = { id: 'better-pdf', name: 'Better PDF', author: 'Forsion', summary: '批注与对比', type: 'plugin', installSlug: 'better-pdf', latestVersion: '1.0.0', tags: [] }

async function main() {
  const r = makeReporter()
  const dir = shotDir('muse-cards')
  const cards = [
    card('plugin', 'plugin', { item: ITEM }),
    card('intro', 'intro', {}),
    card('settings', 'settings', { patch: { activeHours: { start: 9, end: 23 } }, changes: [{ field: 'activeHours', from: null, to: { start: 9, end: 23 } }, { field: 'notify', from: 'immediate', to: 'digest' }] }),
    card('summary', 'summary', { lead: '两周下来，我记住了这几条。', items: ['晚上十点以后别提工作', '日报只要三条', '论文先给提纲再给全文'], proposals: { proposed: 11, adopted: 8, askUpgrade: true } }),
    card('feature', 'feature', { feature: 'computer-history', title: FEATURE_TITLE, why: '打开后我能回答「昨天看过什么」。' }),
    card('rule-observed', 'rule-observed', { triggerId: 'w-paper', desc: '新论文入库后写摘要', hits: 4, days: 7 }),
    card('rule', 'rule', { rule: RULE }),
  ]
  const access = process.env.CARD_SCENE === 'access'
  const off = process.env.CARD_SCENE === 'off'
  const routine = process.env.ROUTINE_CARD_ONLY === '1'
  const cloudOnly = process.env.CLOUD_CARD_ONLY === '1'
  if (cloudOnly || routine) {
    cards.splice(0, cards.length, card('settings', 'settings', access ? {
      configProposal: { source: 'aria', key: 'mode', value: 'auto', stamp: 'example', mode: 'ask', folders: ['/Projects/Notes'] },
      changes: [{ field: 'mode', from: 'ask', to: 'auto' }],
    } : off ? {
      routineProposal: { source: 'aria', cachePaused: true },
      changes: [{ field: 'heartbeatMinutes', from: 'cloud', to: 0 }, { field: 'maxDmPerDay', from: 0, to: 3 }],
    } : routine ? {
      routineProposal: { source: 'aria' },
      changes: [{ field: 'heartbeatMinutes', from: 120, to: 60 },
        { field: 'activeHours', from: null, to: { start: 8, end: 23 } },
        { field: 'notify', from: 'immediate', to: 'digest' }],
    } : {
      cloudProposal: { source: 'aria', heartbeat_mode: 'cloud', cache_mode: 'cloud' },
      changes: [{ field: 'heartbeatMode', from: 120, to: 'cloud' }, { field: 'cacheMode', from: 'off', to: 'cloud' }],
    }))
  }
  const seen = { decide: [], feedback: [] }
  const byId = (id) => cards.find((c) => c.id === id)
  const ctx = await launch({
    tag: 'muse-cards',
    fixtures: { agents: AGENTS, sessions: [] },
    stubOverride: async ({ path: p, method, url, body: readBody }) => {
      if (p === '/agent/sessions' && method === 'GET') return { sessions: [sess] }
      if (p === '/agent/sessions/attention') return { sessions: [] }
      if (p === `/agent/sessions/${MUSE}/config`) return { agent_config: sess.agent_config }
      if (p === `/agent/sessions/${MUSE}/messages` && method === 'GET') return { messages: cloudOnly || routine ? MSGS.filter(m => m.id === 'c-settings') : MSGS }
      if (p === `/agent/sessions/${MUSE}/read`) return { ok: true }
      if (p === '/agent/runs') return { runs: [] }
      if (p === '/agent/solo/agent/muse/open') return { session: sess, created: false }
      if (p === '/agent/special/config') return { config: { historian: { enabled: false }, muse: { enabled: true, mode: 'ask', allowedFolders: [] } } }
      if (p === '/agent/special/muse/status') return { status: { enabled: true, running: false, lastCycleAt: T0, sessionId: null, feedbackUntil: Date.now() + 86_400_000 } }
      if (p === '/agent/special/muse/library') return { root: LIB, files: [] }
      if (p === '/agent/special/muse/todos') return { todos: [] }
      if (p === '/agent/special/approvals') return { approvals: [] }
      if (p === '/agent/special/muse/triggers') return { triggers: [{ ...RULE, id: 'w-rule', enabled: false, lastFiredAt: null, createdAt: new Date(T0).toISOString() }] }
      if (p === '/agent/special/automation/actions') return { tools: [] }
      if (p === '/agent/special/automation/sources') return { sources: [{ id: 'computer.app_opened', group: 'computer', name: { zh: '打开了 App', en: 'Opened an app' }, params: [{ key: 'app', type: 'app', name: { zh: 'App', en: 'App' }, required: true }], eventSource: 'computer', defaultCooldownHours: 2, requires: [], available: true }] }
      if (p === '/agent/special/automation/executions') return { executions: [] }
      if (p === '/agent/special/automation/sessions') return { sessions: [] }
      if (p === '/agent/special/schedule') return { schedules: [] }
      if (p === '/agent/special/muse/cards') { const s = url.searchParams.get('status'); return { cards: cards.filter((c) => !s || c.status === s) } }
      let m = /^\/agent\/special\/muse\/cards\/([^/]+)$/.exec(p)
      if (m) return { card: byId(m[1]) }
      m = /^\/agent\/special\/muse\/cards\/([^/]+)\/decide$/.exec(p)
      if (m && method === 'POST') {
        const c = byId(m[1])
        const body = await readBody()
        seen.decide.push({ id: m[1], ...body })
        if (body.action === 'remove') c.payload = { ...c.payload, items: c.payload.items.filter((_, i) => i !== body.index) }
        else { c.status = body.action === 'dismiss' ? 'dismissed' : 'done'; c.result = body.action }
        return { ok: true, card: c, ...(m[1] === 'rule' ? { trigger: { id: 'w-rule' } } : {}) }
      }
      m = /^\/agent\/special\/muse\/cards\/([^/]+)\/summary-edit$/.exec(p)
      if (m && method === 'POST') {
        const c = byId(m[1]), body = await readBody()
        seen.decide.push({ id: m[1], action: 'edit', ...body })
        c.payload = { ...c.payload, items: c.payload.items.map((x, i) => (i === body.index ? body.text : x)) }
        return { ok: true, card: c }
      }
      m = /^\/agent\/special\/muse\/messages\/([^/]+)\/feedback$/.exec(p)
      if (m && method === 'POST') { seen.feedback.push({ id: m[1], ...(await readBody()) }); return { ok: true } }
      return undefined
    },
  })
  const { win } = ctx
  // 随账号的反馈通道(Extend 的 feedback:submit)在台架里没有:主进程里接住,只记下收到的正文。
  // 账号:auth:status 报一个登录着的账号 A(渲染层 authInfo.accountId 从这来);feedback:submit 照 Extend 的口径认 expectedAccountId ——
  // 主进程「当前账号」(__account)对不上就回 account-changed、不记。下面 R2e 在引擎调用期间把它换成 B,模拟中途换号。
  await ctx.app.evaluate(({ ipcMain }, acct) => {
    globalThis.__feedbackSubmits = []
    globalThis.__feedbackRefused = []
    globalThis.__account = acct
    try { ipcMain.removeHandler('auth:status') } catch { /* 没注册过 */ }
    ipcMain.handle('auth:status', () => ({ loggedIn: true, tokenValid: null, cloudUrl: 'https://api.forsion.test', accountId: acct, username: 'e2e', nickname: null, avatar: null, membershipTier: null, tokenSource: 'tangu-login', backendState: null }))
    try { ipcMain.removeHandler('feedback:submit') } catch { /* 没注册过 */ }
    ipcMain.handle('feedback:submit', (_e, input) => {
      if (input?.expectedAccountId !== undefined && input.expectedAccountId !== globalThis.__account) { globalThis.__feedbackRefused.push(input); return { ok: false, error: 'account-changed' } }
      globalThis.__feedbackSubmits.push(input); return { ok: true, id: 'fb-1' }
    })
  }, ACCOUNT_A)
  const feedbackSubmits = () => ctx.app.evaluate(() => globalThis.__feedbackSubmits)
  const feedbackRefused = () => ctx.app.evaluate(() => globalThis.__feedbackRefused)
  const switchAccount = (id) => ctx.app.evaluate((_m, v) => { globalThis.__account = v }, id)
  const last = () => seen.decide[seen.decide.length - 1] || {}
  /** 请求体按字段比,不按键序(前端拼 body 的顺序不是契约) */
  const sameFields = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(b).every((k) => a[k] === b[k])
  const inCard = (kind) => `[data-pending-deck] .t2c-apv [data-muse-card="${kind}"]`
  try {
    await boot(ctx.app, win, { space: 'tangu', width: 1440, height: 900 })
    await win.evaluate((en) => { if (en) localStorage.setItem('tangu_locale', 'en') }, !!process.env.LANG_EN)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.addStyleTag({ content: ".sync-setup-backdrop { display: none !important; }" }) // 隔离首次同步弹窗，避免遮住私聊。
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await enterSpace(win, 'tangu')
    if (process.env.DARK) await win.evaluate(() => { const e = document.documentElement; e.dataset.mode = 'dark'; e.classList.add('dark') })
    const row = win.locator('.t2o-row', { has: win.locator('.t2o-name', { hasText: /^Muse$/ }) }).first()
    await row.waitFor({ timeout: 20_000 })
    await row.click()
    if (cloudOnly || routine) {
      if (routine) {
        const bw = await ctx.app.browserWindow(win)
        await bw.evaluate(w => w.webContents.setZoomFactor(1.1))
      }
      const item = win.locator(inCard('settings'))
      await item.waitFor({ timeout: 15000 })
      await win.waitForTimeout(500)
      const text = await item.innerText()
      const expected = process.env.LANG_EN
        ? [['Heartbeat', 'Every 2 h → Every 1 h'], ['Active hours', 'All day → 8:00–23:00'], ['Notifications', 'Right away → Daily digest']]
        : [['心跳间隔', '每 2 小时 → 每 1 小时'], ['作息时段', '全天 → 8–23 点'], ['通知方式', '即时 → 日报']]
      const rows = await item.locator('.t2-musecard-row > div').evaluateAll(nodes =>
        nodes.map(row => [row.querySelector('b')?.textContent, row.querySelector('span')?.textContent]))
      const fields = access ? /询问我 → 全自动|Ask me → Full automation/.test(text) && text.includes('/Projects/Notes') &&
        /执行命令|commands/.test(text) :
        off ? /跟随云端 → 关闭定时心跳|Follow cloud → Off/.test(text) && /每日不限.*→ 3 条|No daily cap.*→ 3 a day/.test(text) &&
        /缓存续期也会暂停|pauses cloud cache/.test(text) :
        routine ? JSON.stringify(rows) === JSON.stringify(expected) && /用量和费用|usage and costs/.test(text) : (text.match(/跟随云端|Follow cloud/g) || []).length === 2
      r.check('提议者、设置变化和确认动作', text.includes('aria') && fields &&
        /确认修改|Confirm changes/.test(text) && !seen.decide.length, text)
      await win.screenshot({ path: path.join(dir, routine ? 'routine-card.png' : 'cloud-card.png') })
      if (access) {
        r.check('核对影响前不可确认', await item.locator('button.primary').isDisabled() && !seen.decide.length, text)
        await item.locator('input[type=checkbox]').check()
        r.check('勾选不写配置', !seen.decide.length, text)
      }
      await item.locator('button.primary').click()
      const receipt = win.locator('#tocmsg-c-settings [data-muse-card-line="done"]')
      await receipt.waitFor({ timeout: 8000 })
      const line = await receipt.innerText()
      const receiptFields = access ? /权限档.*全自动|Approval level.*Full automation/.test(line) :
        off ? /关闭定时心跳.*3 条|Off.*3 a day/.test(line) : routine ? /作息时段|Active hours/.test(line) && /通知方式|Notifications/.test(line) : /缓存续期|Cache refresh/.test(line)
      r.check('确认只发送专用动作，回执区分设置项', seen.decide.length === 1 &&
        sameFields(seen.decide[0], access ? { id: 'settings', action: 'apply_config', expected: 'example' } :
          { id: 'settings', action: routine ? 'apply_routine' : 'apply_cloud' }) &&
        receiptFields && (access || /心跳|Heartbeat/.test(line)), line)
      process.exitCode = r.summary() ? 1 : 0
      return
    }
    await win.locator('#tocmsg-c-feature').waitFor({ timeout: 15_000 })
    await win.waitForSelector('#tocmsg-p1 [data-muse-feedback]', { timeout: 10_000 }).catch(() => {})
    await win.waitForSelector(inCard('intro'), { timeout: 10_000 }).catch(() => {})

    const state = () => win.evaluate(() => ({
      fb: document.querySelector('#tocmsg-p1 [data-muse-feedback]')?.getAttribute('data-muse-feedback') || '',
      fbText: document.querySelector('#tocmsg-p1 [data-muse-feedback]')?.textContent || '',
      fbOnCards: !!document.querySelector('#tocmsg-c-intro [data-muse-feedback], #tocmsg-c-plugin [data-muse-feedback]'),
      leak: /forsion-muse-card/.test(document.querySelector('.t2-stream-inner')?.textContent || ''),
      deckN: document.querySelector('[data-pending-deck] .t2c-apv')?.getAttribute('data-approval-tray') || '0',
      pluginBtn: !!document.querySelector('#tocmsg-c-plugin .mk-chat-card-actions'),
      pluginInDeck: !!document.querySelector('[data-pending-deck] .mk-chat-card-actions'),
      pointer: document.querySelector('#tocmsg-c-intro [data-muse-card-line]')?.getAttribute('data-muse-card-line') || '',
    }))
    const s0 = await state()
    r.check('R1a 主动消息下面有反馈按钮,卡片消息没有', s0.fb === 'open' && !s0.fbOnCards, JSON.stringify(s0))
    r.check('R2 插件卡留在消息里,不进卡片堆;卡片堆 6 张', s0.pluginBtn && !s0.pluginInDeck && s0.deckN === '6', JSON.stringify(s0))
    await win.screenshot({ path: path.join(dir, 'plugin.png') })
    r.check('R3 围栏不进正文;待处理的卡流里一行指路', !s0.leak && s0.pointer === 'pending', JSON.stringify(s0))
    await win.screenshot({ path: path.join(dir, 'intro.png') })

    await win.locator('#tocmsg-p1 [data-muse-feedback] button').nth(1).click()
    await win.waitForSelector('#tocmsg-p1 [data-muse-feedback="down"]', { timeout: 5000 }).catch(() => {})
    const s1 = await state()
    r.check('R1b 点「少来点这种」发 down,按钮变回执', seen.feedback[0]?.id === 'p1' && seen.feedback[0]?.verdict === 'down' && /记下了：这类少来|fewer of these/.test(s1.fbText), JSON.stringify({ s1, f: seen.feedback }))

    // ── 插件卡 ──
    const pluginNo = win.locator('#tocmsg-c-plugin .mk-chat-card-actions button', { hasText: /不感兴趣|Not interested/ })
    const decidedPlugin = seen.decide.length
    await pluginNo.click()
    await win.waitForSelector('#tocmsg-c-plugin [data-reason-prompt]', { timeout: 5000 }).catch(() => {})
    const pluginReasons = await win.locator('#tocmsg-c-plugin [data-reason-prompt] [data-reason]').count()
    r.check('R2c 插件卡「不感兴趣」先出理由行(4 个理由 + 直接关掉),还没发请求', pluginReasons === 5 && seen.decide.length === decidedPlugin, `理由按钮 ${pluginReasons};decide ${decidedPlugin}→${seen.decide.length}`)
    await win.locator('#tocmsg-c-plugin [data-reason-cancel]').click()
    r.check('R2d 「取消」收起理由行,卡还在、没发请求', await win.locator('#tocmsg-c-plugin [data-reason-prompt]').count() === 0 && seen.decide.length === decidedPlugin)
    await pluginNo.click()
    // 勾「附上这条原文」时登录的是 A;发出去之前主进程已经换成 B(等同收卡请求在途时换号)→ 原文不能随 B 发出去
    await win.locator('#tocmsg-c-plugin [data-reason-share]').check()
    await switchAccount(ACCOUNT_B)
    await win.locator('#tocmsg-c-plugin [data-reason="timing"]').click()
    await win.waitForSelector('#tocmsg-c-plugin [data-muse-card-line="dismissed"]', { timeout: 5000 }).catch(() => {})
    r.check('R2b 选「时机不对」发 dismiss + reason,流里留回执', sameFields(last(), { id: 'plugin', action: 'dismiss', reason: 'timing' }) && await win.locator('#tocmsg-c-plugin [data-muse-card-line="dismissed"]').count() === 1, JSON.stringify(last()))
    let refused = []
    for (let i = 0; i < 20 && !refused.length; i++) { refused = await feedbackRefused(); if (!refused.length) await win.waitForTimeout(150) }
    const changedToast = await win.waitForFunction(() => /勾选之后换了账号|account changed after you ticked/.test(document.body.innerText), null, { timeout: 5000 }).then(() => true).catch(() => false)
    r.check('R2e 勾选后换了号:原文带着勾选时的账号去发,被拒(account-changed),没有落进新账号,提示写明换了账号',
      refused.length === 1 && refused[0].expectedAccountId === ACCOUNT_A && /\[muse-card:plugin\]/.test(refused[0].description || '') && (await feedbackSubmits()).length === 0 && changedToast,
      JSON.stringify({ refused, changedToast }))
    await switchAccount(ACCOUNT_A)

    // ── 三问 ──
    const q = (n) => win.locator(`${inCard('intro')} .t2-musecard-q`).nth(n).locator('button')
    const done = win.locator(`${inCard('intro')} > .t2-taskcard-actions button.primary`)
    r.check('R4a 什么都没选时「好了」不可点', await done.isDisabled())
    await q(0).nth(1).click()
    await q(1).nth(1).click()
    await q(2).nth(1).click()
    await q(2).nth(3).click()
    await win.screenshot({ path: path.join(dir, 'intro-picked.png') })
    await done.click()
    await win.waitForSelector(inCard('settings'), { timeout: 5000 }).catch(() => {})
    await win.waitForSelector('#tocmsg-c-intro [data-muse-card-line="done"]', { timeout: 5000 }).catch(() => {})
    r.check('R4b 发 answers,流里变回执,卡片堆换下一张', JSON.stringify(last().answers) === JSON.stringify({ when: 'daytime', pace: 'daily', focus: ['study', 'inbox'] }) && last().action === 'answer' && await win.locator('#tocmsg-c-intro [data-muse-card-line="done"]').count() === 1, JSON.stringify(last()))

    // ── 设置 ──
    const rows = await win.locator(`${inCard('settings')} .t2-musecard-row`).allInnerTexts()
    r.check('R5a 旧值 → 新值', /全天 → 9–23 点|All day → 9:00–23:00/.test(rows[0] || '') && /即时 → 日报|Right away → Daily digest/.test(rows[1] || ''), JSON.stringify(rows))
    await win.waitForTimeout(600) // 卡片入场过渡
    await win.screenshot({ path: path.join(dir, 'settings.png') })
    await win.locator(`${inCard('settings')} button.primary`).click()
    await win.waitForSelector(inCard('summary'), { timeout: 5000 }).catch(() => {})
    await win.waitForSelector('#tocmsg-c-settings [data-muse-card-line="done"]', { timeout: 5000 }).catch(() => {})
    const line = await win.locator('#tocmsg-c-settings [data-muse-card-line]').textContent().catch(() => '')
    r.check('R5b 点「改」只传 action,回执写新值', JSON.stringify(last()) === JSON.stringify({ id: 'settings', action: 'apply' }) && /已改成 9–23 点、日报|Changed to 9:00–23:00, Daily digest/.test(line), JSON.stringify({ last: last(), line }))

    // ── 小结 ──
    await win.waitForTimeout(600) // 卡片入场过渡
    await win.screenshot({ path: path.join(dir, 'summary.png') })
    const proposalsLine = await win.locator(`${inCard('summary')} [data-muse-proposals]`).textContent().catch(() => '')
    const upgradeAsk = await win.locator(`${inCard('summary')} [data-muse-upgrade]`).textContent().catch(() => '')
    r.check('R6d 小结多一行提议采纳数,采纳率高时问升档', /提了 11 条，你采纳了 8 条|Proposals in the last two weeks: 11\. You accepted 8/.test(proposalsLine) && /代批|Agent approves/.test(upgradeAsk), `${proposalsLine} | ${upgradeAsk}`)
    const decidedBefore = seen.decide.length
    const settingsOpened = ctx.app.waitForEvent('window', { timeout: 10_000 }).catch(() => null)
    await win.locator(`${inCard('summary')} button[data-action="muse-settings"]`).click()
    const settings = await settingsOpened
    await settings?.locator('#special-muse-tab[aria-selected="true"]').waitFor({ timeout: 10_000 }).catch(() => {})
    const onMuseTab = await settings?.locator('#special-muse-tab[aria-selected="true"]').count().catch(() => 0)
    r.check('R6e 「去设置」落到 Muse 设置页,不写卡、不改档', onMuseTab === 1 && seen.decide.length === decidedBefore, `muse 页签=${onMuseTab};decide ${decidedBefore}→${seen.decide.length}`)
    await settings?.close().catch(() => {})
    const sRow = (n) => win.locator(`${inCard('summary')} .t2-musecard-row`).nth(n)
    await sRow(0).locator('button').first().click()
    await sRow(0).locator('input').fill('晚上十一点以后别提工作')
    await sRow(0).locator('input').press('Enter')
    await win.waitForFunction(() => !document.querySelector('[data-muse-card="summary"] input'), null, { timeout: 5000 }).catch(() => {})
    r.check('R6a 改一条发 index + text', last().action === 'edit' && last().index === 0 && last().expected === '晚上十点以后别提工作' && last().text === '晚上十一点以后别提工作', JSON.stringify(last()))
    await win.waitForFunction(() => /十一点/.test(document.querySelector('[data-muse-card="summary"]')?.textContent || ''), null, { timeout: 5000 }).catch(() => {})
    await sRow(1).locator('button').nth(1).click()
    await win.waitForFunction(() => document.querySelectorAll('[data-muse-card="summary"] .t2-musecard-row').length === 2, null, { timeout: 5000 }).catch(() => {})
    r.check('R6b 删一条发 index;卡还在', last().action === 'remove' && last().index === 1 && last().expected === '日报只要三条' && await sRow(0).count() === 1, JSON.stringify(last()))
    await win.locator(`${inCard('summary')} > .t2-taskcard-actions button.primary`).click()
    await win.waitForSelector(inCard('feature'), { timeout: 5000 }).catch(() => {})
    r.check('R6c 「都对」收起', last().action === 'ok', JSON.stringify(last()))

    // ── 功能卡 ──
    await win.waitForTimeout(600) // 卡片入场过渡
    await win.screenshot({ path: path.join(dir, 'feature.png') })
    const decidedFeature = seen.decide.length
    await win.locator(`${inCard('feature')} button`).nth(1).click()
    await win.waitForSelector(`${inCard('feature')} [data-reason-prompt]`, { timeout: 5000 }).catch(() => {})
    r.check('R7a 功能卡「不感兴趣」:动作行原地换成理由行,带「附上这条原文」,还没发请求',
      await win.locator(`${inCard('feature')} > .t2-taskcard-actions`).count() === 0 && await win.locator(`${inCard('feature')} [data-reason-share]`).count() === 1 && seen.decide.length === decidedFeature)
    await win.locator(`${inCard('feature')} [data-reason-share]`).check()
    await win.screenshot({ path: path.join(dir, 'feature-reasons.png') })
    await win.locator(`${inCard('feature')} [data-reason="known"]`).click()
    await win.waitForSelector(inCard('rule-observed'), { timeout: 5000 }).catch(() => {})
    r.check('R7 选「我早知道了」发 dismiss + reason', sameFields(last(), { id: 'feature', action: 'dismiss', reason: 'known' }), JSON.stringify(last()))
    let fbs = []
    for (let i = 0; i < 20 && !fbs.length; i++) { fbs = await feedbackSubmits(); if (!fbs.length) await win.waitForTimeout(150) }
    const ticket = fbs[0]?.description || ''
    r.check('R7b 勾了附原文:收卡后随账号发一条,写明卡种、理由和卡上的字,带上勾选时的账号', fbs.length === 1 && /\[muse-card:feature\]/.test(ticket) && /我早知道了|Already knew/.test(ticket) && ticket.includes(FEATURE_TITLE) && fbs[0]?.expectedAccountId === ACCOUNT_A, JSON.stringify(fbs))

    // ── 观察结果卡 ──
    await win.waitForTimeout(600) // 卡片入场过渡
    await win.screenshot({ path: path.join(dir, 'rule-observed.png') })
    const observedText = await win.locator(inCard('rule-observed')).innerText().catch(() => '')
    r.check('R9a 观察结果卡写清天数和命中,四个按钮', /新论文入库后写摘要/.test(observedText) && /7 天，命中 4 次|7 d with 4 matches/.test(observedText) && await win.locator(`${inCard('rule-observed')} button`).count() === 4, observedText)
    await win.locator(`${inCard('rule-observed')} button`, { hasText: /再看 7 天|Watch 7 more/ }).click()
    await win.waitForSelector('#tocmsg-c-observed [data-muse-card-line="done"]', { timeout: 5000 }).catch(() => {})
    r.check('R9b 「再看 7 天」发 extend,流里变回执', last().id === 'rule-observed' && last().action === 'extend' && /再观察 7 天|7 more days/.test(await win.locator('#tocmsg-c-observed [data-muse-card-line]').textContent().catch(() => '')), JSON.stringify(last()))
    await win.waitForSelector(inCard('rule'), { timeout: 5000 }).catch(() => {})

    // ── 规则卡 ──
    await win.waitForTimeout(600) // 卡片入场过渡
    await win.screenshot({ path: path.join(dir, 'rule.png') })
    const ruleText = await win.locator(inCard('rule')).innerText().catch(() => '')
    r.check('R8a 规则卡写清当 · 只在 · 做,四个按钮', /打开了 Figma|Opened Figma/.test(ruleText) && /工作日|Weekdays/.test(ruleText) && /直接提醒「先活动一下」|Remind you/.test(ruleText) && await win.locator(`${inCard('rule')} .t2-taskcard-actions button`).count() === 4, ruleText)
    await win.locator(`${inCard('rule')} button`, { hasText: /改一下|Change it/ }).click()
    await win.waitForSelector('.auto-canvas', { timeout: 10_000 }).catch(() => {})
    await win.waitForTimeout(600)
    await win.screenshot({ path: path.join(dir, 'rule-canvas.png') })
    const firstNode = await win.locator('.auto-flow-node').first().innerText().catch(() => '')
    const saveLine = await win.locator('.auto-save-status').innerText().catch(() => '')
    r.check('R8b 「改一下」发 edit,画布里是这条规则,不是空白草稿', last().id === 'rule' && last().action === 'edit' && /打开了 App|Opened an app/.test(firstNode) && !/名称|name/i.test(saveLine), JSON.stringify({ firstNode, saveLine }))
    r.check('R8c 卡片堆清空', byId('rule').status === 'done', JSON.stringify(byId('rule')))
    await win.screenshot({ path: path.join(dir, 'done.png') })

    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.addStyleTag({ content: ".sync-setup-backdrop { display: none !important; }" }) // 隔离首次同步弹窗，避免遮住私聊。
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    // R8 的「改一下」在 Tangu 里开了自动化(左栏下钻到规则列表),重载后恢复的是那一档:先回会话列表。
    await openTanguChats(win)
    await row.click()
    await win.waitForSelector('#tocmsg-p1 [data-muse-feedback]', { timeout: 10_000 }).catch(() => {})
    r.check('R1c 刷新后还是回执,不再出按钮', (await state()).fb === 'down', JSON.stringify(await state()))
    console.log(`截图:${dir}`)
  } finally {
    await ctx.close()
  }
  process.exitCode = r.summary() ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
