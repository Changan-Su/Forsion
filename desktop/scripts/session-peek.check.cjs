/**
 * 「随用随走」第 1 处(12-19):聊天里点到别的会话 → 右边迷你会话小窗(ChildChatPanel,peer 目标),不整页换掉眼前的对话。
 * 桩引擎:主会话 P、它的子会话 K(K 的回答里引用了 P:`[[session:P|…]]`)。全程在 K 里看。
 * 断言:
 *  S1 点 K 顶上「来自 P」→ 小窗出现且显示 P 的消息;主区仍是 K、活动行仍是 K、标签数没变
 *  S2 小窗里回一句 → 那次 run 发给 P(不是 K),没新建会话、没给 P 写父会话
 *  S3 关掉小窗 → 主区、活动行仍是 K
 *  S4 正文里的会话 [[链接]] 也进小窗
 *  S6 小窗里再点 P 的子会话行 → 小窗就地换成那个子会话(不挂到没开面板的 P 下)
 *  S5 「进入完整会话」→ 小窗收起,主区整页换成小窗里那个会话
 *  S7 再整页进 P → 没有残留小窗
 *  S8 动态小窗(铃铛)里点会话条目 → 动态收起,右边迷你小窗打开那个会话,主区仍是 P(随用随走第 6 项)
 *  S9 动态小窗里 ⌘ / Ctrl 点会话条目 → 照旧整页打开
 * 量的是 out/ 产物:改了源码先 `npx electron-vite build`。
 *   node ../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="会话链接小窗台架" --eta=2 -- npm run check:sessionpeek
 *   SHOT_DIR=… 指定截图目录;LANG_EN=1 拍英文
 */
const path = require('path')
const { launch, boot, enterSpace, makeReporter, shotDir, sleep } = require('./lib/uiux-electron.cjs')

const P = '5e5510a0-7c1d-4b3e-9a11-0000000000a1'
const K = '5e5510a0-7c1d-4b3e-9a11-0000000000c1'
const C = '5e5510a0-7c1d-4b3e-9a11-0000000000c2'
const D = '5e5510a0-7c1d-4b3e-9a11-0000000000d1'
const T = Date.now() - 30 * 60_000

function sessions(dir) {
  const base = { summary: '', archived: false, model_id: 'm1', agent_config: null, project_path: dir, project_name: 'Forsion', projectless: false }
  const at = (m) => new Date(Date.now() - m * 60_000).toISOString().replace('T', ' ').slice(0, 19)
  const row = (id, title, mins, extra = {}) => ({ ...base, id, title, created_at: at(mins + 60), updated_at: at(mins), ...extra })
  return [
    row(P, '三家笔记软件的离线同步怎么做', 2),
    row(K, '查 Obsidian Sync 的冲突处理', 1, { parent_session_id: P }),
    row(C, '查 Notion 离线模式', 3, { parent_session_id: P }),
    // 单聊 Agent 的会话:进动态的「对话」(S8)
    row(D, '和 Scout 的单聊', 4, { agent_config: { soloAgentSlug: 'scout' } }),
  ]
}
const pMsgs = [
  { id: 'pu1', role: 'user', timestamp: T, content: '帮我查一下 Obsidian、Notion、Logseq 这三家怎么处理离线编辑和冲突。' },
  { id: 'pa1', role: 'model', timestamp: T + 60_000,
    tool_calls: [K, C].map((_, i) => ({ id: `s${i}`, type: 'function', function: { name: 'start_session', arguments: JSON.stringify({ title: `t${i}`, message: 'brief' }) } })),
    tool_results: [K, C].map((k, i) => ({ tool_call_id: `s${i}`, name: 'start_session', content: `Started child session "t${i}" (id ${k}). It is working on its own.`, isError: false })),
    content: '主会话里的回答:三家分头查,子会话查完会回来告诉我。' },
]
const cMsgs = [
  { id: 'cu1', role: 'user', timestamp: T + 100_000, content: '查 Notion 离线模式。' },
  { id: 'ca1', role: 'model', timestamp: T + 110_000, content: 'Notion 子会话的回答:离线时只读缓存过的页面。' },
]
const dMsgs = [
  { id: 'du1', role: 'user', timestamp: T + 200_000, content: '明天提醒我看同步方案。' },
  { id: 'da1', role: 'model', timestamp: T + 210_000, content: '单聊里的回答:好的,明早九点提醒你。' },
]
const kMsgs = [
  { id: 'ku1', role: 'user', timestamp: T + 120_000, content: '查 Obsidian Sync 遇到同一段两边都改时怎么处理。' },
  { id: 'ka1', role: 'model', timestamp: T + 180_000, content: `子会话里的回答:Obsidian Sync 按段落三方合并。背景见 [[session:${P}|主会话的讨论]]。` },
]

async function main() {
  const r = makeReporter()
  const dir = shotDir('session-peek')
  let projectDir = ''
  const ctx = await launch({
    tag: 'session-peek',
    fixtures: { agents: [], sessions: [] },
    stubOverride: ({ path: p, method }) => {
      if (p === '/agent/sessions' && method === 'GET') return { sessions: sessions(projectDir) }
      let m = /^\/agent\/sessions\/([^/]+)\/messages$/.exec(p)
      if (m && method === 'GET') return { messages: m[1] === P ? pMsgs : m[1] === K ? kMsgs : m[1] === C ? cMsgs : m[1] === D ? dMsgs : [] }
      m = /^\/agent\/sessions\/([^/]+)\/detail$/.exec(p)
      if (m) { const s = sessions(projectDir).find((x) => x.id === m[1]); if (s) return { session: { ...s, kind: 'user' } } }
      return undefined
    },
  })
  projectDir = ctx.projectDir
  const { app, win, stub } = ctx
  try {
    await boot(app, win, { space: 'tangu', width: 1320, height: 840 })
    if (process.env.LANG_EN) {
      await win.evaluate(() => localStorage.setItem('tangu_locale', 'en'))
      await win.reload({ waitUntil: 'domcontentloaded' })
      await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    }
    await enterSpace(win, 'tangu')
    const row = (id) => win.locator(`.t2s-srow[data-sel-id="${id}"]`).first()
    await row(K).waitFor({ timeout: 20_000 })
    await row(K).click()
    await win.locator('#tocmsg-ka1').first().waitFor({ timeout: 15_000 })
    // 主区(小窗外)显示的是哪个会话、活动行、标签数
    const state = () => win.evaluate(({ P, K }) => {
      const outside = (sel) => [...document.querySelectorAll(sel)].some((el) => !el.closest('.child-chat-panel'))
      const inside = (sel) => [...document.querySelectorAll('.child-chat-panel')].some((p) => !!p.querySelector(sel))
      const activeRow = (id) => !!document.querySelector(`.t2s-srow[data-sel-id="${id}"].active, .t2s-srow[data-sel-id="${id}"][aria-current="true"], .t2s-srow[data-sel-id="${id}"][aria-selected="true"]`)
      return {
        mainK: outside('#tocmsg-ka1'), mainP: outside('#tocmsg-pa1'), panelP: inside('#tocmsg-pa1'),
        panel: document.querySelector('[data-peek-session]')?.getAttribute('data-peek-session') || '',
        activeK: activeRow(K), activeP: activeRow(P), tabs: document.querySelectorAll('.dv-tab').length,
      }
    }, { P, K })
    const before = await state()
    // activeK / tabs 先证选择器真的量得到东西,后面「没变」才不是空断言
    r.check('S0 起点:主区是 K、活动行是 K、量得到标签', before.mainK && !before.mainP && before.activeK && before.tabs > 0, JSON.stringify(before))

    // ── S1 父会话链接 → 小窗 ──
    await win.locator(`[data-peek-link="${P}"]`).first().click()
    await win.locator(`[data-peek-session="${P}"]`).waitFor({ timeout: 10_000 })
    await win.locator('.child-chat-panel #tocmsg-pa1').first().waitFor({ timeout: 10_000 }).catch(() => {})
    await sleep(500)
    const s1 = await state()
    r.check('S1 点「来自」父会话 → 小窗出现且显示 P 的消息', s1.panel === P && s1.panelP, JSON.stringify(s1))
    r.check('S1b 主区仍是 K(没整页换)', s1.mainK && !s1.mainP, JSON.stringify(s1))
    r.check('S1c 活动行没变、标签数没变', s1.activeK === before.activeK && !s1.activeP && s1.tabs === before.tabs, JSON.stringify({ before, s1 }))
    r.check('S1d 小窗头有「进入完整会话」', await win.locator('[data-peek-open-full]').count() === 1, '')
    await win.screenshot({ path: path.join(dir, `peek-open${process.env.LANG_EN ? '-en' : ''}.png`) })

    // ── S2 小窗里回一句 → 发给 P ──
    const runsBefore = stub.seen.runs.length
    const createsBefore = stub.seen.sessionCreates.length
    const box = win.locator('.child-chat-panel [contenteditable="true"], .child-chat-panel textarea').first()
    await box.click()
    await win.keyboard.type('小窗里接着问一句')
    await win.keyboard.press('Enter')
    for (let i = 0; i < 40 && stub.seen.runs.length === runsBefore; i++) await sleep(150)
    const run = stub.seen.runs[runsBefore]
    r.check('S2 回复发给 P(不是眼前的 K)', !!run && run.sessionId === P && String(run.message || '').includes('小窗里接着问一句'), JSON.stringify(run && { sessionId: run.sessionId, message: run.message }))
    r.check('S2b 只发了一次、没新建会话', stub.seen.runs.length === runsBefore + 1 && stub.seen.sessionCreates.length === createsBefore, `${stub.seen.runs.length - runsBefore} runs / ${stub.seen.sessionCreates.length - createsBefore} creates`)
    const parentWrites = stub.seen.configs.filter((c) => JSON.stringify(c).includes('parent_session_id'))
    r.check('S2c 没给 P 写父会话关系', parentWrites.length === 0, JSON.stringify(parentWrites).slice(0, 300))
    await sleep(600)
    const s2 = await state()
    r.check('S2d 发完主区仍是 K、活动行没变', s2.mainK && !s2.mainP && !s2.activeP, JSON.stringify(s2))

    // ── S3 关小窗 ──
    await win.locator(`[data-peek-session="${P}"] .agent-desk-head .icon-btn`).last().click()
    await win.locator('[data-peek-session]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
    const s3 = await state()
    r.check('S3 关掉小窗 → 小窗没了,主区和活动行仍是 K', !s3.panel && s3.mainK && !s3.mainP && !s3.activeP && s3.tabs === before.tabs, JSON.stringify(s3))

    // ── S4 正文 [[会话]] 链接 ──
    await win.locator(`#tocmsg-ka1 [data-session-link="${P}"]`).first().click()
    await win.locator(`[data-peek-session="${P}"]`).waitFor({ timeout: 10_000 }).catch(() => {})
    const s4 = await state()
    r.check('S4 正文里的会话链接也进小窗,主区不换', s4.panel === P && s4.mainK && !s4.mainP, JSON.stringify(s4))

    // ── S6 小窗里点 P 的子会话行 → 小窗就地换成它(不挂到没开面板的 P 下)──
    await win.locator(`.child-chat-panel [data-child-session="${C}"]`).first().click()
    await win.locator(`[data-peek-session="${C}"]`).waitFor({ timeout: 10_000 }).catch(() => {})
    await win.locator('.child-chat-panel #tocmsg-ca1').first().waitFor({ timeout: 10_000 }).catch(() => {})
    const s6 = await state()
    const panelC = await win.locator('.child-chat-panel #tocmsg-ca1').count()
    r.check('S6 小窗里点子会话行 → 小窗换成它(载出它的消息),主区仍是 K', s6.panel === C && panelC > 0 && s6.mainK && !s6.mainP, JSON.stringify({ ...s6, panelC }))

    // ── S5 进入完整会话 ──
    await win.locator('[data-peek-open-full]').click()
    await win.locator('#tocmsg-ca1').first().waitFor({ timeout: 10_000 }).catch(() => {})
    await sleep(500)
    const s5 = await state()
    const mainC = await win.evaluate(() => [...document.querySelectorAll('#tocmsg-ca1')].some((el) => !el.closest('.child-chat-panel')))
    r.check('S5 「进入完整会话」→ 小窗收起、主区整页换成它', !s5.panel && mainC && !s5.mainK, JSON.stringify({ ...s5, mainC }))
    await win.screenshot({ path: path.join(dir, 'peek-full.png') })

    // ── S7 整页进 P:不该冒出一个之前挂错地方的小窗 ──
    await row(P).click()
    await win.locator('#tocmsg-pa1').first().waitFor({ timeout: 10_000 }).catch(() => {})
    await sleep(600)
    const s7 = await state()
    const anyPanel = await win.locator('.child-chat-panel').count()
    r.check('S7 整页进 P 没有残留小窗', s7.mainP && anyPanel === 0, JSON.stringify({ ...s7, anyPanel }))

    // ── S8 动态小窗里的会话条目 → 迷你小窗(不切 Space、不整页换)──
    const bell = win.locator('button[data-activity]').first()
    const actRow = win.locator(`.act-pop .act-item[data-sel-id="session:${D}"]`).first()
    await bell.click()
    await actRow.waitFor({ timeout: 10_000 })
    await actRow.click()
    await win.locator(`[data-peek-session="${D}"]`).waitFor({ timeout: 10_000 }).catch(() => {})
    await win.locator('.child-chat-panel #tocmsg-da1').first().waitFor({ timeout: 10_000 }).catch(() => {})
    await sleep(400)
    const s8 = await state()
    const s8x = await win.evaluate(() => ({ pop: !!document.querySelector('.act-pop'), panelD: !!document.querySelector('.child-chat-panel #tocmsg-da1'), panels: document.querySelectorAll('.child-chat-panel').length,
      mainD: [...document.querySelectorAll('#tocmsg-da1')].some((el) => !el.closest('.child-chat-panel')) }))
    r.check('S8 动态里点会话条目 → 动态收起,迷你小窗显示它,主区仍是 P', s8.panel === D && s8x.panelD && s8x.panels === 1 && !s8x.pop && s8.mainP && !s8x.mainD, JSON.stringify({ ...s8, ...s8x }))
    await win.screenshot({ path: path.join(dir, `activity-peek${process.env.LANG_EN ? '-en' : ''}.png`) })

    // ── S9 ⌘ / Ctrl 点 → 照旧整页 ──
    await win.locator(`[data-peek-session="${D}"] .agent-desk-head .icon-btn`).last().click()
    await win.locator('[data-peek-session]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
    await bell.click()
    await actRow.waitFor({ timeout: 10_000 })
    await actRow.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
    await win.locator('#tocmsg-da1').first().waitFor({ timeout: 10_000 }).catch(() => {})
    await sleep(500)
    const s9 = await state()
    const mainD = await win.evaluate(() => [...document.querySelectorAll('#tocmsg-da1')].some((el) => !el.closest('.child-chat-panel')))
    r.check('S9 动态里 ⌘ 点会话条目 → 照旧整页打开它,没有小窗', mainD && !s9.panel && !s9.mainP, JSON.stringify({ ...s9, mainD }))
    console.log(`截图:${dir}`)
  } finally {
    await ctx.close()
  }
  process.exitCode = r.summary() ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
