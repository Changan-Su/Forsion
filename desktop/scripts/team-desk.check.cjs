/** Team UI regression: Pin Summary member rows, independent Agent Desk, chronological public remarks,
 * forwarded approvals, member child chat's approval pill = the team session's mode (5a-5f), failed approval writes roll back (5g),
 * config setters PATCH only their own keys with an old-engine PUT fallback (5d/5h/5i),
 * a direct (solo) chat without stored modes shows the agent's defaults the engine actually uses (5j/5k; team thinking stays unmapped, 5l),
 * optional Historian attachment and light/dark screenshots.
 * 6a/6d–7: mode menu (B2) — pill reads 「任务」 with an approval mini icon, agents folded into the 「任务 ›」 sub-panel (not listed flat),
 * approval levels in the 「审批 ›」 sub-panel (hover / → open it, ↑↓ move, ← returns; the two sub-panels are exclusive, 6m–6o), switch rows keep the menu open, 「任务」 leaves the approval level alone,
 * team-mode naming (no legacy 群聊 / voting copy), sub-panel placement in a narrow full-height Chat View; wide / dark / narrow shots.
 * Run after npm run build: npm run check:teamdesk (isolated Electron user data).
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
class StopEarly extends Error {}
/** 故障注入(5g):置 configPut = true 时,桩对 PUT / PATCH /agent/sessions/:id/config 回 500 —— 引擎重启 / 断网 / 409 的替身。 */
const faults = { configPut: false, hits: 0 }

const AGENTS = [
  // thinkingLevel:5l —— 团队会话钉住的就是默认 Agent xyra,它的思考缺省不该冒充成员的
  { slug: 'xyra', name: 'Xyra', description: 'General assistant', createdBy: 'user', libraryDir: '/tmp/teamdesk-lib/xyra/Library', thinkingLevel: 'high' },
  // avatar:6e 里一位走图片头像、其余走首字圆片
  { slug: 'orbit-one', name: 'Orbit One', description: 'Team desk instrument agent', createdBy: 'user', libraryDir: '/tmp/teamdesk-lib/orbit-one/Library', avatar: 'avatar.png' },
  // 5j/5k:Agent 定义里设了只读 + 思考深
  { slug: 'solo-ro', name: 'Solo RO', description: 'Read-only by default', createdBy: 'user', libraryDir: '/tmp/teamdesk-lib/solo-ro/Library', approvalMode: 'readonly', thinkingLevel: 'high' },
]
/** 1×1 青色 PNG:Orbit One 的上传头像。 */
const AVATAR_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const SESSION_ID = 'td-team'
const BRANCH_ID = 'td-branch'
const SOLO_ID = 'td-solo'
/** 与引擎 routes/solo.ts 建的私聊同形:agent_config 不带 approvalMode / thinkingLevel(引擎按 Agent 定义补)。 */
const SOLO_SESSION = {
  id: SOLO_ID, title: 'Solo RO', summary: '', archived: false, model_id: 'm1', created_at: '2026-09-16 08:00:00', updated_at: '2026-09-16 08:00:00',
  project_path: null, project_name: null, projectless: true,
  agent_config: { soloAgentSlug: 'solo-ro', agentSlug: 'solo-ro', execMode: 'host', cwd: '/tmp/teamdesk-lib/solo-ro/Library', preset: null },
}
const sessionFixtures = (projectDir) => {
  const base = { summary: '', archived: false, model_id: 'm1', created_at: '2026-09-16 09:00:00', updated_at: '2026-09-16 11:00:00' }
  return [
    { ...base, id: SESSION_ID, title: '团队模式会话', project_path: projectDir, project_name: 'Orbit Project', projectless: false,
      agent_config: { groupChat: true, groupAgents: ['xyra', 'orbit-one'], execMode: 'host', cwd: projectDir } },
    // 成员会话的分支:branchSession 把 teamMember 原样抄走,但它是普通会话 —— 引擎按父链接不认成员身份,审批跟它自己的档(5f)
    { ...base, id: BRANCH_ID, title: '成员会话分支', updated_at: '2026-09-16 10:30:00', project_path: projectDir, project_name: 'Orbit Project', projectless: false,
      agent_config: { agentSlug: 'xyra', execMode: 'host', cwd: projectDir, approvalMode: 'full-auto', teamMember: { teamSessionId: SESSION_ID } } },
  ]
}
/** 会话里已有两条消息:验证 Pin Summary 与 Agent Desk 同时可见。 */
const MESSAGES = [
  { id: 'td-m1', session_id: SESSION_ID, role: 'user', content: '先做接口和测试', timestamp: '2026-09-16 10:00:00' },
  { id: 'td-m2', session_id: SESSION_ID, role: 'model', content: '**🗣 Xyra**\n\n收到,先拆一下。', agent_slug: 'xyra', timestamp: '2026-09-16 10:00:05' },
]

/** 团队 run 的事件剧本(引擎 §6.4 事件面):两位成员同时起 → xyra 有工具活动并等审批 → 批准后两人先后发言 → 全员 DONE 收场。 */
const LONG_REPORT = '测试写好了\n\n' + Array.from({ length: 18 }, (_, i) => `第 ${i + 1} 项：接口响应、参数校验、异常处理和并发行为均已验证。`).join('\n\n') + '\n@Xyra 接口给你\nDONE'
const RUN_SCRIPT = [
  { type: 'team_member', payload: { slug: 'xyra', name: 'Xyra', phase: 'start', messageId: 'mid-x-1', cycle: 1, sessionId: 'ws-x', runId: 'child-x-1', task: '先做接口' } },
  { type: 'team_member', payload: { slug: 'orbit-one', name: 'Orbit One', phase: 'start', messageId: 'mid-o-1', cycle: 1, sessionId: 'ws-o', runId: 'child-o-1', task: '写测试' }, delay: 100 },
  { type: 'team_activity', payload: { slug: 'xyra', name: 'Xyra', messageId: 'mid-x-1', tool: 'edit_file', argsPreview: '{"path":"src/api.ts"}' }, delay: 300 },
  { type: 'approval_request', payload: { approvalId: 'ap1', runId: 'child-x-1', name: 'run_bash', arguments: '{"command":"npm test"}', preview: 'npm test', agentSlug: 'xyra', agentName: 'Xyra', messageId: 'mid-x-1' }, delay: 300 },
  // 给检查留 4s 去点「批准」(桩不会因 POST 放行,靠固定延时)
  { type: 'approval_result', payload: { approvalId: 'ap1', action: 'approve', runId: 'child-x-1', agentSlug: 'xyra', messageId: 'mid-x-1' }, delay: 4000 },
  { type: 'group_speaker', payload: { slug: 'orbit-one', name: 'Orbit One', round: 1, step: 1, phase: 'start', messageId: 'mid-o-1' }, delay: 400 },
  { type: 'group_speaker', payload: { slug: 'orbit-one', name: 'Orbit One', round: 1, step: 1, phase: 'end', messageId: 'mid-o-1', text: LONG_REPORT } },
  { type: 'team_member', payload: { slug: 'orbit-one', name: 'Orbit One', phase: 'end', reason: 'done', messageId: 'mid-o-1', sessionId: 'ws-o', runId: 'child-o-1' } },
  { type: 'group_speaker', payload: { slug: 'xyra', name: 'Xyra', round: 1, step: 2, phase: 'start', messageId: 'mid-x-1' }, delay: 1800 },
  { type: 'group_speaker', payload: { slug: 'xyra', name: 'Xyra', round: 1, step: 2, phase: 'end', messageId: 'mid-x-1', text: '接口完成:src/api.ts\nDONE' } },
  { type: 'team_member', payload: { slug: 'xyra', name: 'Xyra', phase: 'end', reason: 'done', messageId: 'mid-x-1', sessionId: 'ws-x', runId: 'child-x-1' } },
  { type: 'group_summary', payload: { messageId: 'summary-1', text: '接口与测试已完成,可以一起验收。' } },
  { type: 'group_ended', payload: { rounds: 1, reason: 'done', steps: 2, participants: [{ slug: 'xyra', name: 'Xyra' }, { slug: 'orbit-one', name: 'Orbit One' }] } },
  { type: 'done', payload: { content: '', group: true } },
]

const PROBE = `(() => {
  const q = (s, r = document) => Array.from(r.querySelectorAll(s))
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' }
  const card = document.querySelector('[data-team-desk="status"]')
  const rows = card ? q('.t2o-desk-row', card).map((r) => ({ slug: r.dataset.slug, status: r.dataset.status, activity: (r.querySelector('.t2o-desk-activity') || {}).textContent || '' })) : null
  const panel = document.querySelector('[data-team-desk="panel"]')
  return {
    statusInSummary: !!document.querySelector('.t2-tsum [data-team-desk="status"]'),
    summaryCards: q('[data-team-summary]').length,
    hasTeamCard: !!card, cardGone: !!(card && card.classList.contains('gone')), cardVisible: !!(card && vis(card)),
    plainDeskCards: q('.agent-desk-card:not([data-team-desk])').length,
    rows,
    workBubbles: q('[data-team-work]').map((e) => e.dataset.teamWork),
    approvalCards: q('.approval-card').length,
    thinking: q('.chat-thinking-live').length,
    doneMarks: q('[data-team-done]').length,
    rawDone: (document.querySelector('.t2-stream') || document.body).innerText.split(String.fromCharCode(10)).filter((l) => /(^|[^A-Za-z])DONE([^A-Za-z]|$)/.test(l)).length,
    barOrbit: (document.querySelector('.t2o-bar') || {}).dataset ? document.querySelector('.t2o-bar').dataset.orbit : null,
    barSub: (document.querySelector('.t2o-bar-sub') || {}).textContent || '',
    barWork: q('.t2o-bar .t2o-bar-avatar[data-work]').map((e) => e.dataset.work),
    panelOpen: !!(panel && panel.classList.contains('open')),
    tabs: panel ? q('.t2o-desk-tab', panel).map((b) => ({ slug: b.dataset.slug, status: b.dataset.status, selected: b.getAttribute('aria-selected') === 'true' })) : null,
    taskLine: (document.querySelector('[data-team-desk="work"] .t2o-desk-task') || {}).textContent || '',
    bodyText: (document.querySelector('.t2-stream') || document.body).innerText.slice(0, 8000),
  }
})()`

/** 桩引擎没有 /agent/runs?sessionId 路由 → 每次开会话都会弹「历史加载失败」toast(与 orbitside.check 同款噪音),截图前关掉。 */
async function dismissToasts(win) {
  for (let i = 0; i < 6; i += 1) {
    const btn = win.locator('.ntf-close').first()
    if (!(await btn.count().catch(() => 0))) break
    await btn.click({ timeout: 2_000 }).catch(() => {})
    await sleep(200)
  }
}

/** 二级面板带 `pop` 入场(opacity 0→1):不等它放完,截图里整块是半透明的。 */
async function settleAgentPane(win) {
  // allSettled:悬停换行时被取消的入场动画(finished 以 AbortError 拒绝)不算错
  await win.evaluate(`Promise.allSettled(Array.from(document.querySelectorAll('.cm-sub, .composer-menu')).flatMap((e) => e.getAnimations()).map((a) => a.finished))`)
}

async function openTeamSession(win) {
  await win.waitForSelector('.t2sw, .t2s-side', { timeout: 30_000 })
  await sleep(1500)
  for (let i = 0; i < 20; i++) {
    const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: '团队模式会话' }).first()
    if (await row.count().catch(() => 0)) { await row.click().catch(() => {}); break }
    await sleep(500)
  }
  await win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${SESSION_ID}"]`, { timeout: 20_000 })
  await win.waitForSelector('.t2c-ta', { timeout: 20_000 })
  await sleep(800)
}

async function run(app, win, stub) {
  win.setDefaultTimeout(20_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 960))
  await win.waitForSelector('#root', { timeout: 30_000 })
  await win.waitForTimeout(2500)
  for (const label of ['跳过引导', 'Skip']) {
    const b = win.locator(`text=${label}`).first()
    if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
  }
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  // 钉住启动 Space = Tangu(缺省是主页 Space,没有侧栏);清掉 Chat/Work 偏好(与 orbitside.check 同款)。
  await win.evaluate(`localStorage.setItem('forsion_default_space', 'tangu'); localStorage.removeItem('forsion_tangu_session_mode')`)
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('#root', { timeout: 30_000 })
  await openTeamSession(win)
  const shots = { team: path.join(os.tmpdir(), `forsion-teamdesk-team-${process.pid}.png`), member: path.join(os.tmpdir(), `forsion-teamdesk-member-${process.pid}.png`), rollback: path.join(os.tmpdir(), `forsion-teamdesk-rollback-${process.pid}.png`), light: path.join(os.tmpdir(), `forsion-teamdesk-light-${process.pid}.png`), dark: path.join(os.tmpdir(), `forsion-teamdesk-dark-${process.pid}.png`) }

  // ── 1 成员状态进入 Pin Summary,Agent Desk 保留 ─────────────────────
  await win.waitForSelector('[data-team-desk="status"]', { timeout: 15_000 }).catch(() => {})
  let st = await win.evaluate(PROBE)
  check('1 团队成员列表在 Pin Summary 中,Agent Desk 卡保留', st.hasTeamCard && st.statusInSummary && st.plainDeskCards === 1, JSON.stringify({ hasTeamCard: st.hasTeamCard, plain: st.plainDeskCards }))
  if (!st.hasTeamCard) { console.error('PROBE ' + JSON.stringify({ ...st, bodyText: st.bodyText.slice(0, 200) })); throw new StopEarly('Pin Summary 成员列表未渲染') }
  check('1a 卡片在场(会话有消息 → 不 gone)且成员行 = 2、都是空闲', st.cardVisible && !st.cardGone && Array.isArray(st.rows) && st.rows.length === 2 && st.rows.every((r) => r.status === 'idle'), JSON.stringify(st.rows))
  check('1b 顶部团队状态条已移除', st.barOrbit === null, JSON.stringify({ barOrbit: st.barOrbit }))

  // ── 2/3 起一次 run:两位成员同时起 → xyra 等审批 ───────────────────────
  stub.script(RUN_SCRIPT)
  await win.locator('.t2c-ta').fill('开始')
  await win.locator('.t2c-ta').press('Enter')
  await win.waitForSelector('[data-team-work="waiting"]', { timeout: 15_000 }).catch(() => {})
  st = await win.evaluate(PROBE)
  const xy = (st.rows || []).find((r) => r.slug === 'xyra') || {}
  const ob = (st.rows || []).find((r) => r.slug === 'orbit-one') || {}
  check('2 仅需要审批的成员在主聊天露出卡片,其他运行占位不显示', st.workBubbles.length === 1 && st.workBubbles.includes('waiting'), JSON.stringify(st.workBubbles))
  check('2a Team Desk 行状态跟着走:xyra=waiting(此前 team_activity 的工具名已进动态)、orbit-one=working', xy.status === 'waiting' && ob.status === 'working', JSON.stringify(st.rows))

  check('3 转发的审批落在主聊天(审批卡 1 张),不必点开 Team Desk', st.approvalCards === 1, JSON.stringify({ approvalCards: st.approvalCards }))
  if (st.approvalCards === 1) {
    await win.locator('.approval-card .btn.primary').first().click()
    await sleep(400)
    const ap = stub.seen.approvals[0]
    check('3a 点「批准」→ POST 到子 run(/agent/runs/child-x-1/approvals/ap1),不是团队 run', !!ap && ap.approvalId === 'ap1' && ap.runId === 'child-x-1' && ap.action === 'approve', JSON.stringify(stub.seen.approvals))
  } else {
    check('3a 点「批准」→ POST 到子 run', false, '没有审批卡可点')
  }

  await win.waitForFunction(() => !!document.querySelector('#tocmsg-mid-o-1 .t2-content'))
  const earlyLength = await win.locator('#tocmsg-mid-o-1 .t2-content').innerText().then((s) => s.length)
  check('3b 新团队发言有逐字展示的中间帧', earlyLength > 0 && earlyLength < LONG_REPORT.length - 40, String(earlyLength))
  await sleep(1000)
  const gap = await win.locator('.t2-stream').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  check('3c 另一成员仍在运行时,长发言动画结束后自动吸底', gap < 8, String(gap))
  await win.locator('.t2-stream').hover()
  await win.mouse.wheel(0, -650)
  await sleep(150)
  const readingTop = await win.locator('.t2-stream').evaluate((el) => el.scrollTop)
  // ── 4 发言到达 → 正文落进气泡;收场 → 成员回到完成态、不再有 streaming 气泡 ─
  await win.getByText('接口完成', { exact: false }).first().waitFor({ timeout: 20_000 }).catch(() => {})
  await sleep(600)
  st = await win.evaluate(PROBE)
  check('4 group_speaker end 带 text → 两位成员的发言正文都在主聊天里(不靠 token 流)', /测试写好了/.test(st.bodyText) && /接口完成/.test(st.bodyText), st.bodyText.slice(0, 300).replace(/\n/g, ' '))
  const retainedTop = await win.locator('.t2-stream').evaluate((el) => el.scrollTop)
  check('3d 向上阅读时,后续消息不抢滚动位置', Math.abs(retainedTop - readingTop) < 8, `${readingTop} → ${retainedTop}`)
  await win.locator('.t2-jump').click()
  await sleep(350)
  check('4a 收场后没有 streaming 占位(data-team-work 0、思考中 0),没有重复气泡', st.workBubbles.length === 0 && st.thinking === 0, JSON.stringify({ workBubbles: st.workBubbles, thinking: st.thinking }))
  check('4b group_ended → Team Desk 行回到非忙碌态、状态条头像不再高亮', Array.isArray(st.rows) && st.rows.every((r) => r.status !== 'working' && r.status !== 'waiting') && st.barWork.length === 0, JSON.stringify({ rows: st.rows, barWork: st.barWork }))
  check('4c 收场系统行出现「全员表示已完成」', /全员表示已完成/.test(st.bodyText), '')
  check('4d 发言末尾的 DONE 剥成「已完成」小标记(两条),正文里不再裸露 DONE', st.doneMarks === 2 && st.rawDone === 0, JSON.stringify({ doneMarks: st.doneMarks, rawDone: st.rawDone }))

  check('4e 公开发言按到达顺序排列', st.bodyText.indexOf('测试写好了') < st.bodyText.indexOf('接口完成'), '')
  check('4f Historian 摘要附着于底部,不要求回答询问', st.summaryCards === 1 && !/需要主持人总结/.test(st.bodyText), '')
  await win.locator('[data-team-summary] summary').click()
  check('4g 摘要可展开阅读', await win.locator('[data-team-summary]').innerText().then((s) => s.includes('一起验收')), '')
  await dismissToasts(win)
  for (const slug of ['xyra', 'orbit-one']) {
    await win.locator(`[data-team-desk="status"] button[data-slug="${slug}"]`).click()
    await win.locator('.child-chat-panel [data-chat-surface="child-chat"]').waitFor()
    check(`5 点击 ${slug} 打开成员工作记录`, await win.locator(`[data-team-desk="status"] button[data-slug="${slug}"]`).getAttribute('aria-pressed') === 'true' && await win.locator('.child-chat-panel [data-chat-surface="child-chat"]').count() === 1, '')
    await win.locator('.child-chat-panel .agent-desk-head button').click()
  }
  // ── 5a-5f 成员子聊天的审批药丸 = 团队会话此刻的档(引擎审批闸只听团队会话,agentLoop.approvalModeSessionId)──
  // 团队主区先切到「完全放行」;成员会话自己的存值停在桩给的 auto-edit —— 修复前子聊天药丸显示的就是这个过期值(09-21 反馈)。
  const mainPill = '.mode-pill-btn:not(.child-chat-panel .mode-pill-btn)'
  const mainMenu = '.composer-menu--mode:not(.child-chat-panel .composer-menu--mode)'
  // 成员面板窄:输入卡按 compact 走,菜单 portal 到 body(不在 .child-chat-panel 里),两处都认
  const childMenu = ':is(.child-chat-panel .composer-menu--mode, .composer-menu--mode.composer-menu--portal)'
  // B2:四档在「审批 ›」二级面板里 —— 先点开那一行(悬停 / 点击都展开),再找档。药丸上不再写档名,读 data-approval-mini。
  const approvalItem = (menu, id) => win.locator(`${menu} .cm-sub[data-pane="approval"] [data-approval-opt="${id}"]`)
  const openApproval = async (menu) => {
    await win.locator(`${menu} [data-approval-row]`).click()
    await win.waitForSelector(`${menu} .cm-sub[data-pane="approval"]`, { state: 'visible', timeout: 3_000 }).catch(() => {})
  }
  const pickApproval = async (menu, id) => { await openApproval(menu); await approvalItem(menu, id).click() }
  const miniOf = (pill) => win.locator(`${pill} [data-approval-mini]`).first().getAttribute('data-approval-mini').catch(() => null)
  await win.locator(mainPill).click()
  await pickApproval(mainMenu, 'full-auto')
  await sleep(300)
  check('5a 团队主区切到完全放行 → PUT 团队会话', stub.seen.configs.at(-1)?.sessionId === SESSION_ID && stub.seen.configs.at(-1)?.config?.approvalMode === 'full-auto', JSON.stringify(stub.seen.configs.at(-1)))
  await win.locator('[data-team-desk="status"] button[data-slug="xyra"]').click()
  const childPill = win.locator('.child-chat-panel .mode-pill-btn')
  // 窄面板里收起的药丸只剩图标(文字 display:none,innerText 为空),读 textContent
  const childLabel = () => childPill.locator('[data-approval-mini]').getAttribute('data-approval-mini').catch(() => null)
  await childPill.waitFor()
  await sleep(500)
  check('5b 成员子聊天药丸的审批小图标是团队档「完全放行」,不是成员会话自己的 auto-edit', (await childLabel()) === 'full-auto', await childLabel())
  await childPill.click()
  await sleep(400) // 等胶囊展开 + 菜单弹出动画走完再读、再截图
  await openApproval(childMenu)
  const childMenuText = await win.locator(childMenu).innerText()
  check('5c 子聊天「审批 ›」二级面板顶上写明对全队生效、勾在团队档上,且不给「任务」行',
    childMenuText.includes('团队审批档 · 改动对全队生效') && /\bactive\b/.test(await approvalItem(childMenu, 'full-auto').getAttribute('class') || '') && await win.locator(`${childMenu} [data-normal-work]`).count() === 0,
    childMenuText.replace(/\n/g, ' / '))
  await dismissToasts(win)
  await win.locator('.child-chat-panel').screenshot({ path: shots.member })
  // 按键合并写:发给团队会话的只能是 { approvalMode } —— 成员的 cwd(故意与团队不同)/ execMode 串进来 = 把成员配置写进了团队会话;
  // 整对象 PUT 则会把本地缓存里别的键的旧值一起写回去。
  const putsBefore = stub.seen.configs.length
  await approvalItem(childMenu, 'readonly').click()
  await sleep(300)
  const puts = stub.seen.configs.slice(putsBefore)
  check('5d 子聊天里改档 → 只 PATCH 团队会话一次,请求体恰好是 { approvalMode: readonly }',
    puts.length === 1 && puts[0].sessionId === SESSION_ID && puts[0].method === 'PATCH' && JSON.stringify(puts[0].config) === JSON.stringify({ approvalMode: 'readonly' }),
    JSON.stringify(puts))
  await win.locator(mainPill).click()
  await openApproval(mainMenu)
  const teamNow = /\bactive\b/.test(await approvalItem(mainMenu, 'readonly').getAttribute('class') || '')
  const teamMeta = await win.locator(`${mainMenu} [data-approval-row] .menu-meta`).textContent().catch(() => '')
  await win.locator(mainPill).click()
  await win.waitForSelector(mainMenu, { state: 'detached' }).catch(() => {})
  check('5e 改完子聊天与团队主区同为「询问我批准」(子聊天小图标、主区「审批」行档名与勾)', (await childLabel()) === 'readonly' && teamNow && teamMeta === '询问我批准', `${await childLabel()} / team active=${teamNow} meta=${teamMeta}`)
  await win.locator('.child-chat-panel .agent-desk-head button').click()
  // 5f 负对照:成员会话的分支带着抄来的 teamMember,但不是成员(引擎按父链接不认)—— 药丸跟它自己的「完全放行」,改档只写它自己。
  await win.locator('.t2s-srow, .t2o-row').filter({ hasText: '成员会话分支' }).first().click()
  await win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${BRANCH_ID}"] .mode-pill-btn`)
  await sleep(500)
  const branchLabel = await miniOf(mainPill)
  await win.locator(mainPill).click()
  await sleep(400)
  await openApproval(mainMenu)
  const branchMenuText = await win.locator(mainMenu).innerText()
  const branchPutsBefore = stub.seen.configs.length
  await approvalItem(mainMenu, 'auto-edit').click()
  await sleep(300)
  const branchPuts = stub.seen.configs.slice(branchPutsBefore)
  check('5f 分支会话(抄来的 teamMember)不当成员:药丸是它自己的档、默认标题、改档只写它自己',
    branchLabel === 'full-auto' && !branchMenuText.includes('团队审批档') && branchPuts.length === 1 && branchPuts[0].sessionId === BRANCH_ID && branchPuts[0].config.approvalMode === 'auto-edit',
    JSON.stringify({ branchLabel, branchPuts: branchPuts.map((p) => [p.sessionId, p.config.approvalMode]) }))
  await openTeamSession(win)
  // 5g 审批档 PUT 失败 → 药丸退回存上的档并报错。引擎按存值审批:没存上还显示新档 = 以为收紧了,工具照样免审批跑。
  // 先成功放宽到「完全放行」,再在 PUT 必失败时收紧到「询问我批准」—— 危险的那个方向。
  await win.locator('[data-team-desk="status"] button[data-slug="xyra"]').click()
  await childPill.waitFor()
  await sleep(400)
  await childPill.click()
  await pickApproval(childMenu, 'full-auto')
  await sleep(300)
  faults.configPut = true
  await childPill.click()
  await pickApproval(childMenu, 'readonly')
  await sleep(800)
  const failToast = (await win.locator('.ntf-text').allInnerTexts().catch(() => [])).join(' | ')
  check('5g 审批档 PUT 失败 → 药丸退回存上的「完全放行」并报错,不停在没生效的「询问我批准」',
    faults.hits > 0 && (await childLabel()) === 'full-auto' && failToast.includes('审批档没能保存'),
    `hits=${faults.hits} label=${await childLabel()} toast=${failToast}`)
  await win.screenshot({ path: shots.rollback })
  faults.configPut = false
  await dismissToasts(win)
  await win.locator('.child-chat-panel .agent-desk-head button').click()
  // 5h 团队模式下没有计划模式(10-05 用户定:成员各跑各的,不吃会话上的计划模式):主区模式菜单里那一项置灰、原因直接写在项上
  //    (触屏没有悬停说明),点了也不写配置。「开计划模式只 PATCH 自己那一个键」改由 stores/sessionConfigWrite.test.ts 钉。
  const planBefore = stub.seen.configs.length
  await win.locator(mainPill).click()
  await win.waitForSelector(mainMenu, { state: 'visible' })
  const planItem = win.locator(`${mainMenu} [data-menu-item="plan-mode"]`)
  const planLocked = await planItem.count() === 1 && await planItem.isDisabled()
    && ((await planItem.textContent()) || '').includes('计划模式 · 团队模式下不可用')
  if (planLocked) await planItem.click({ force: true, timeout: 2000 }).catch(() => {})
  await sleep(400) // 等胶囊展开 + 菜单弹出动画走完再截图
  shots.planLocked = path.join(os.tmpdir(), `forsion-teamdesk-planlocked-${process.pid}.png`)
  await win.screenshot({ path: shots.planLocked })
  const planWrites = stub.seen.configs.slice(planBefore)
  check('5h 团队模式下「计划模式」置灰并写明原因,点了不写配置', planLocked && planWrites.length === 0,
    JSON.stringify({ items: await win.locator(`${mainMenu} .menu-item`).allInnerTexts().catch(() => []), planWrites }))
  // 置灰项不会自己关菜单:还开着就收起来,下一步再开(按实际状态收,别盲点药丸把开合点反)
  if (await win.locator(mainMenu).count()) await win.locator(mainPill).click()
  await win.waitForSelector(mainMenu, { state: 'detached' }).catch(() => {})
  // 5i 老引擎没有 PATCH(404)→ 回落整对象 PUT,改档照样生效、不回滚不报错(云端经 npm 包单独部署,版本会错开)
  stub.state.noConfigPatch = true
  const legacyBefore = stub.seen.configs.length
  await win.locator(mainPill).click()
  await pickApproval(mainMenu, 'auto-edit')
  await sleep(600)
  const legacy = stub.seen.configs.slice(legacyBefore)
  const legacyToast = (await win.locator('.ntf-text').allInnerTexts().catch(() => [])).join(' | ')
  await win.locator(mainPill).click()
  await openApproval(mainMenu)
  const legacyActive = /\bactive\b/.test(await approvalItem(mainMenu, 'auto-edit').getAttribute('class') || '')
  await win.locator(mainPill).click()
  await win.waitForSelector(mainMenu, { state: 'detached' }).catch(() => {})
  check('5i 老引擎(PATCH 404)→ 回落整对象 PUT(带着团队配置与新档),药丸停在新档、不报错',
    legacy.length === 2 && legacy[0].method === 'PATCH' && legacy[1].method === 'PUT' && legacy[1].sessionId === SESSION_ID
      && legacy[1].config.approvalMode === 'auto-edit' && legacy[1].config.groupChat === true && Array.isArray(legacy[1].config.groupAgents)
      && legacyActive && !legacyToast.includes('审批档'),
    JSON.stringify({ legacy: legacy.map((c) => [c.method, c.config]), legacyActive, legacyToast }))
  stub.state.noConfigPatch = false
  // ── 5j/5k 私聊:会话没存档时引擎按 Agent 定义的档跑(tangu-agent test/agentDefaultApproval),药丸照同一条链显示 ──
  // 修复前:药丸兜底「替我批准」「中」,引擎按该 Agent 的只读逐次弹审批(09-22 反馈)。
  // 一级行不再带原生 title(1a625a18 U-19 改用 hoverTip),按行内名字找;td-solo 不在会话列表夹具里,只有这一行入口
  await win.locator('.t2o-row', { hasText: 'Solo RO' }).click()
  await win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${SOLO_ID}"] .mode-pill-btn`)
  await sleep(600)
  const soloLabel = () => miniOf(mainPill)
  const soloModel = await win.locator('.model-pill-btn:not(.child-chat-panel .model-pill-btn)').textContent()
  // 思考档位名中文界面也写英文(09-27 用户拍板):「深」→ High、「中」→ Medium
  check('5j 私聊会话没存档 → 药丸显示 Agent 缺省:审批小图标 readonly、思考 High', (await soloLabel()) === 'readonly' && soloModel.includes('High'), JSON.stringify({ label: await soloLabel(), model: soloModel }))
  await win.locator('.t2c-ta').fill('/status')
  await win.locator('.t2c-ta').press('Enter')
  await sleep(500)
  const soloStatus = (await win.locator('.t2-stream').innerText()).split('\n').filter((l) => /approval=|think=/.test(l)).join(' | ')
  check('5j2 /status 与药丸同一条链,并标来源:approval=readonly (agent)、think=high', soloStatus.includes('approval=readonly (agent)') && soloStatus.includes('think=high'), soloStatus)
  const soloBefore = stub.seen.configs.length
  await win.locator(mainPill).click()
  await pickApproval(mainMenu, 'auto-edit')
  await sleep(400)
  const soloWrites = stub.seen.configs.slice(soloBefore)
  check('5k 私聊里点「替我批准」→ 只 PATCH 该会话 { approvalMode: auto-edit },药丸跟上(会话档压过 Agent 缺省)',
    soloWrites.length === 1 && soloWrites[0].sessionId === SOLO_ID && soloWrites[0].method === 'PATCH' && JSON.stringify(soloWrites[0].config) === JSON.stringify({ approvalMode: 'auto-edit' })
      && (await soloLabel()) === 'auto-edit',
    JSON.stringify({ soloWrites, label: await soloLabel() }))
  await openTeamSession(win)
  const teamModel = await win.locator('.model-pill-btn:not(.child-chat-panel .model-pill-btn)').textContent()
  check('5l 团队主会话没存思考档:不套钉住的 Agent(xyra 设了 High)的缺省 —— 成员各用自己的思考档', teamModel.includes('Medium') && !teamModel.includes('High'), teamModel)
  // 12-05 史官退场:聊天右栏不再有 Historian 状态行(后台补记的提醒照旧,设置在 设置 › 记忆)
  check('6 右栏没有 Historian 状态行', await win.locator('[data-historian-status]').count() === 0 && await win.locator('.t2-tsum [data-historian-work]').count() === 0, '')
  await win.screenshot({ path: shots.team })
  await win.locator('.add-pill-btn').click()
  await win.locator('[data-add-agent]').click()
  // 浮层标题与状态条同叫「团队模式」,按文字数会数到两处 → 用浮层自己的钩子;旧版「群聊 / 投票」文案不许再出现。
  const setupText = await win.locator('[data-team-setup]').innerText().catch(() => '')
  check('6a 加号菜单可打开添加 Agent(团队模式成员浮层,无旧群聊 / 投票文案)', await win.locator('[data-team-setup]').count() === 1 && setupText.includes('团队模式') && !/群聊|投票/.test(setupText), setupText.slice(0, 120))
  await win.locator('button[title="关闭"]').last().click()
  // 6b 点「任务」只关计划和团队,不再顺手把审批档拨回 auto-edit(B2):先切到只读再点
  await win.locator('.mode-pill-btn').click()
  await pickApproval('.composer-menu--mode', 'readonly')
  await sleep(300)
  await win.locator('.mode-pill-btn').click()
  await win.locator('[data-normal-work]').click()
  await sleep(300)
  const normal = stub.seen.configs.at(-1)?.config
  const miniAfterTask = await miniOf('.mode-pill-btn')
  check('6b 「任务」关闭团队和计划,审批档不变(请求体不带 approvalMode,小图标仍是 readonly)', normal?.groupChat === false && normal?.planMode === false && !('approvalMode' in (normal || {})) && miniAfterTask === 'readonly', JSON.stringify({ normal, miniAfterTask }))
  check('6c 「任务」后团队成员表退出(也没有 Historian 状态行)', await win.locator('[data-historian-status]').count() === 0 && await win.locator('[data-team-desk="status"]').count() === 0, '')

  // ── 6d–6g 模式菜单:可切换的 Agent 收进「任务 ›」二级面板(一级不再平铺);团队入口用新名;一级没有小标题 ──
  const modeMenu = () => win.evaluate(`(() => {
    const menu = document.querySelector('.composer-menu--mode')
    if (!menu) return null
    const box = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom } }
    const sub = menu.querySelector('.cm-sub[data-pane="agents"]')
    const asub = menu.querySelector('.cm-sub[data-pane="approval"]')
    return {
      pill: (document.querySelector('.mode-pill-btn .t2c-pill-label') || {}).textContent ?? null,
      approval: asub ? { cls: asub.className, box: box(asub), items: Array.from(asub.querySelectorAll('[data-approval-opt]')).map((b) => ({ id: b.dataset.approvalOpt, role: b.getAttribute('role'), checked: b.getAttribute('aria-checked'), desc: (b.querySelector('.mode-approval-desc') || {}).textContent || '' })), rules: asub.querySelectorAll('[data-approval-rules]').length, row: box(menu.querySelector('[data-approval-row]')) } : null,
      top: Array.from(menu.querySelectorAll('.menu-item')).filter((b) => !b.closest('.cm-sub') && !b.matches('[data-agent-switch]')).map((b) => b.textContent.trim()),
      sections: Array.from(menu.querySelectorAll('.menu-section')).filter((e) => !e.closest('.cm-sub')).map((e) => e.textContent.trim()),
      trigger: (menu.querySelector('[data-agent-switch]') || {}).textContent ?? null,
      // 行首是 Agent 头像(首字圆片或图片),不再是 Bot;文字只读 .grow,首字不混进名字
      sub: sub ? { items: Array.from(sub.querySelectorAll('.menu-item')).map((b) => b.querySelector('.grow')?.textContent.trim()), avatars: sub.querySelectorAll('.menu-item > .agent-pill-initial, .menu-item > img.agent-pill-avatar').length, imgs: sub.querySelectorAll('.menu-item > img.agent-pill-avatar').length, rowH: Array.from(sub.querySelectorAll('.menu-item')).map((b) => Math.round(b.getBoundingClientRect().height)), box: box(sub) } : null,
      menu: box(menu),
    }
  })()`)
  await dismissToasts(win)
  await win.locator('.mode-pill-btn').click()
  await win.waitForSelector('.composer-menu--mode', { state: 'visible' })
  let mm = await modeMenu()
  check('6d 药丸写「任务」;模式菜单一级没有小标题、不平铺 Agent,「任务」带 › 入口,行序 任务 / 团队… / 计划模式 / 不开子会话 / 审批(团队算模式,和任务同组)',
    !!mm && mm.pill === '任务' && mm.trigger !== null && !mm.top.some((x) => /Xyra|Orbit One|群聊/.test(x)) && mm.sections.length === 0
      && mm.top.slice(0, 4).join('|') === '任务|团队…|计划模式|不开子会话' && /^审批/.test(mm.top[4] || ''), JSON.stringify(mm))
  await win.locator('[data-normal-work]').hover()
  await win.waitForSelector('.cm-sub[data-pane="agents"]', { state: 'visible', timeout: 3_000 }).catch(() => {})
  mm = await modeMenu()
  const beside = !!mm?.sub && (mm.sub.box.l >= mm.menu.r - 1 || mm.sub.box.r <= mm.menu.l + 1 || mm.sub.box.b <= mm.menu.t + 1)
  check('6e 悬停「任务」展开二级 Agent 面板(夹具里全部三位 Agent,行首是头像),面板贴在一级菜单外侧不压菜单', mm?.sub?.items.join('|') === 'Xyra|Orbit One|Solo RO' && mm.sub.avatars === 3 && mm.sub.imgs === 1 && beside, JSON.stringify(mm?.sub))
  shots.menu = path.join(os.tmpdir(), `forsion-teamdesk-modemenu-${process.pid}.png`)
  await settleAgentPane(win)
  await win.screenshot({ path: shots.menu })
  await win.locator('.composer-menu--mode [data-menu-item="plan-mode"]').hover()
  await sleep(200)
  check('6f 指针移到别的行(计划模式)二级 Agent 面板收起', await win.locator('.cm-sub[data-pane="agents"]').count() === 0, '')
  // 6h 指针移到「审批」:二级审批面板展开,落在一级菜单右侧(宽窗),四档 menuitemradio、名字下面一行说明、勾在当前档;Agent 面板不同时在
  await win.locator('.composer-menu--mode [data-approval-row]').hover()
  await win.waitForSelector('.cm-sub[data-pane="approval"]', { state: 'visible', timeout: 3_000 }).catch(() => {})
  await settleAgentPane(win)
  mm = await modeMenu()
  const ap = mm?.approval
  check('6h 悬停「审批」展开二级审批面板:在菜单右侧、贴着「审批」行不越过菜单下沿,四档带说明、勾在当前档(readonly),没选自定义就没有「编辑规则…」',
    !!ap && /\bright\b/.test(ap.cls) && ap.box.l >= mm.menu.r - 1 && ap.box.b <= mm.menu.b + 1 && ap.box.t <= ap.row.t + 1 && !mm.sub
      && ap.items.map((x) => x.id).join('|') === 'readonly|auto-edit|full-auto|custom' && ap.items.every((x) => x.role === 'menuitemradio' && x.desc.length > 0)
      && ap.items.find((x) => x.checked === 'true')?.id === 'readonly' && ap.rules === 0,
    JSON.stringify({ ap, menu: mm?.menu }))
  shots.approvalPane = path.join(os.tmpdir(), `forsion-teamdesk-approvalpane-${process.pid}.png`)
  await win.screenshot({ path: shots.approvalPane })
  // 6i 键盘:「审批」行上 → 进二级(焦点落到当前档),← 回到「审批」行、面板收起
  await win.locator('.composer-menu--mode [data-approval-row]').focus()
  await win.keyboard.press('ArrowRight')
  await sleep(150)
  const inPane = await win.evaluate(`(() => { const a = document.activeElement; return a && a.closest('.cm-sub[data-pane="approval"]') ? a.dataset.approvalOpt : null })()`)
  await win.keyboard.press('ArrowLeft')
  await sleep(150)
  const backToRow = await win.evaluate(`document.activeElement?.hasAttribute('data-approval-row') || false`)
  const paneAfterLeft = await win.locator('.cm-sub[data-pane="approval"]').count()
  check('6i 键盘 → 进审批二级(焦点在当前档 readonly),← 回到「审批」行且面板收起', inPane === 'readonly' && backToRow && paneAfterLeft === 0, JSON.stringify({ inPane, backToRow, paneAfterLeft }))
  // 6m 宽菜单里浮出的面板也能上下走:→ 进、↓ 到下一档、↑↑ 回第一档不绕到底、← 回;只挪焦点不改档
  const activeOpt = () => win.evaluate(`document.activeElement?.closest('.cm-sub[data-pane="approval"]') ? document.activeElement.dataset.approvalOpt || (document.activeElement.hasAttribute('data-approval-rules') ? 'rules' : '?') : null`)
  const kbWrites = stub.seen.configs.length
  await win.locator('.composer-menu--mode [data-approval-row]').focus()
  await win.keyboard.press('ArrowRight'); await sleep(150)
  const kb0 = await activeOpt()
  await win.keyboard.press('ArrowDown'); await sleep(80)
  const kb1 = await activeOpt()
  await win.keyboard.press('ArrowUp'); await win.keyboard.press('ArrowUp'); await sleep(80)
  const kb2 = await activeOpt()
  await win.keyboard.press('ArrowLeft'); await sleep(150)
  const kbBack = await win.evaluate(`document.activeElement?.hasAttribute('data-approval-row') || false`)
  check('6m 浮出的审批面板:→ 进(readonly)、↓ 到 auto-edit、↑↑ 停在第一档、← 回「审批」行;方向键不写档',
    kb0 === 'readonly' && kb1 === 'auto-edit' && kb2 === 'readonly' && kbBack && stub.seen.configs.length === kbWrites, JSON.stringify({ kb0, kb1, kb2, kbBack }))
  // 6n 焦点在面板里时指针移到别的行:面板收起,焦点交回「审批」行(不落到 body),也不被聚焦再打开
  await win.keyboard.press('ArrowRight'); await sleep(150)
  const focusIn = await activeOpt()
  await win.locator('.composer-menu--mode [data-menu-item="plan-mode"]').hover()
  await sleep(250)
  const afterLeave = await win.evaluate(`({ row: document.activeElement?.hasAttribute('data-approval-row') || false, body: document.activeElement === document.body, panes: document.querySelectorAll('.composer-menu--mode .cm-sub').length })`)
  check('6n 焦点在审批面板里、指针移到「计划模式」:面板收起,焦点回「审批」行不落 body', !!focusIn && afterLeave.row && !afterLeave.body && afterLeave.panes === 0, JSON.stringify({ focusIn, afterLeave }))
  // 6o 两块二级互斥:指针从「任务」一口气扫到「审批」(中间不等),再扫回来 —— 任何时候只挂一块 .cm-sub
  const center = async (sel) => { const b = await win.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  const panes = () => win.evaluate(`Array.from(document.querySelectorAll('.composer-menu--mode .cm-sub')).map((e) => e.dataset.pane)`)
  const pTask = await center('.composer-menu--mode [data-normal-work]')
  const pAppr = await center('.composer-menu--mode [data-approval-row]')
  await win.mouse.move(pTask.x, pTask.y)
  await win.mouse.move(pAppr.x, pAppr.y)
  await sleep(300)
  const sweepDown = await panes()
  await win.mouse.move(pTask.x, pTask.y)
  await sleep(300)
  const sweepUp = await panes()
  check('6o 从「任务」快速扫到「审批」只剩审批面板,扫回去只剩 Agent 面板(两块不同时挂)', sweepDown.join('|') === 'approval' && sweepUp.join('|') === 'agents', JSON.stringify({ sweepDown, sweepUp }))
  // 6j 开关行:拨「计划模式」菜单不关、开关状态跟着变、只写 planMode;再拨回去
  const planBeforeToggle = stub.seen.configs.length
  const planRow = win.locator('.composer-menu--mode [data-menu-item="plan-mode"]')
  const planChecked0 = await planRow.getAttribute('aria-checked')
  await planRow.click()
  await sleep(300)
  const planChecked1 = await planRow.getAttribute('aria-checked').catch(() => null)
  const switchOn1 = await win.locator('.composer-menu--mode [data-menu-item="plan-mode"] .switch.on').count().catch(() => -1)
  const menuStill = await win.locator('.composer-menu--mode').count()
  const planWrite = stub.seen.configs.slice(planBeforeToggle).at(-1)?.config
  const pillPlan = await win.locator('.mode-pill-btn .t2c-pill-label').textContent().catch(() => '')
  await planRow.click()
  await sleep(300)
  check('6j 拨「计划模式」开关:菜单还开着、开关变成开、只写 planMode;药丸写「任务 · 计划」',
    planChecked0 === 'false' && planChecked1 === 'true' && switchOn1 === 1 && menuStill === 1 && planWrite?.planMode === true && !('approvalMode' in (planWrite || {})) && pillPlan === '任务 · 计划',
    JSON.stringify({ planChecked0, planChecked1, switchOn1, menuStill, planWrite, pillPlan }))
  // 6k 完全放行:药丸整颗 data-danger,小图标换成警示盾牌;6l 选了自定义才有「编辑规则…」
  await pickApproval('.composer-menu--mode', 'full-auto')
  await sleep(300)
  const dangerPill = await win.evaluate(`(() => { const b = document.querySelector('.mode-pill-btn'); const m = b?.querySelector('[data-approval-mini]'); return { danger: b?.hasAttribute('data-danger'), mini: m?.getAttribute('data-approval-mini'), alert: !!m?.classList.contains('lucide-shield-alert'), label: b?.querySelector('.t2c-pill-label')?.textContent, title: b?.title } })()`)
  check('6k 完全放行:药丸 data-danger、小图标换成警示盾牌、字仍是「任务」、提示写档名', dangerPill.danger && dangerPill.mini === 'full-auto' && dangerPill.alert && dangerPill.label === '任务' && dangerPill.title === '任务 · 完全放行', JSON.stringify(dangerPill))
  await win.locator('.mode-pill-btn').click()
  await openApproval('.composer-menu--mode')
  const rulesBefore = await win.locator('.cm-sub[data-pane="approval"] [data-approval-rules]').count()
  await approvalItem('.composer-menu--mode', 'custom').click()
  await sleep(300)
  await win.locator('.mode-pill-btn').click()
  await openApproval('.composer-menu--mode')
  const rulesAfter = await win.locator('.cm-sub[data-pane="approval"] [data-approval-rules]').count()
  check('6l 选了自定义才有「编辑规则…」', rulesBefore === 0 && rulesAfter === 1, JSON.stringify({ rulesBefore, rulesAfter }))
  await approvalItem('.composer-menu--mode', 'auto-edit').click()
  await sleep(300)
  await dismissToasts(win)
  await win.locator('.mode-pill-btn').click()
  await win.waitForSelector('.composer-menu--mode', { state: 'visible' })
  await win.locator('[data-agent-switch]').click()
  await win.locator('.cm-sub[data-pane="agents"] .menu-item', { hasText: 'Orbit One' }).click()
  await sleep(300)
  // 会话配置写是按键合并的 PATCH(5d/5h):换 Agent 只发自己的键 —— 「不动团队 / 审批档」= 请求体里没有这两项,不是整对象回写旧值。
  const switched = stub.seen.configs.at(-1)?.config
  check('6g 二级面板选人 = 只换 Agent(不动团队 / 审批档),菜单随之关闭', switched?.agentSlug === 'orbit-one' && switched?.groupChat !== true && !('approvalMode' in (switched || {})) && await win.locator('.composer-menu--mode').count() === 0, JSON.stringify(switched))
  await dismissToasts(win)
  await win.mouse.move(640, 900)
  await sleep(300)
  await win.screenshot({ path: shots.light })

  // ── 6 暗色截图(重载后由 /background 复原成员表:桩回空 → 全员空闲,看的是配色) ─
  await sleep(500)
  await win.evaluate(`localStorage.setItem('forsion_theme_pref', 'dark')`)
  await win.reload({ waitUntil: 'domcontentloaded' })
  await openTeamSession(win).catch(() => {})
  await win.waitForSelector('[data-team-desk="status"]', { timeout: 15_000 }).catch(() => {})
  await sleep(800)
  await dismissToasts(win)
  await sleep(300)
  await win.screenshot({ path: shots.dark })

  // ── 7 暗色 + 窄窗口下的二级 Agent 面板:材质看截图;右侧放不下时改到左侧 / 叠在菜单上方,整块不越出 Chat View ──
  const openAgentPane = async () => {
    await win.locator('.mode-pill-btn').click()
    await win.locator('[data-normal-work]').hover()
    await win.waitForSelector('.cm-sub[data-pane="agents"]', { state: 'visible', timeout: 5_000 })
    await settleAgentPane(win)
  }
  // 桩不持久化 PUT:重载后会话按夹具回到团队模式(团队模式下本就没有换人面板),先点「任务」切回。
  await win.locator('.mode-pill-btn').click()
  await win.locator('[data-normal-work]').click()
  await sleep(300)
  await dismissToasts(win)
  await openAgentPane()
  shots.menuDark = path.join(os.tmpdir(), `forsion-teamdesk-modemenu-dark-${process.pid}.png`)
  await win.screenshot({ path: shots.menuDark })
  await win.keyboard.press('Escape')
  // 窄 Chat View(= 侧栏 / 分栏里的对话,满高):主窗口 minWidth 880 缩不出来;改 View 内联宽会把 dockview 标签条压到胶囊上;
  // 页面缩放 ×2 又会同时压矮(421px 高时叠放面板越出窗口顶 —— 与模型菜单 .cm-sub.stacked 同一局限,不在此钉)。
  // 所以照用户的手法:把左侧栏的分隔条往右拖,只收窄 View。分两档:
  //   7 / 7b 输入卡略宽于 480(还不是 compact,二级仍浮出):右侧放不下 → 左 / 叠放;
  //   7a / 7c 输入卡 ≤480(compact:菜单 portal、二级内联在菜单里,药丸收成图标)。
  // 把分隔条往右拖 delta px(收窄 View);返回拖后的输入卡内容宽(compact 判定量的就是它,useComposerLayout)
  const cardContent = () => win.evaluate(`(() => { const c = document.querySelector('.t2-chat-view .t2c-card'); const cs = getComputedStyle(c); return c.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) })()`)
  const dragBy = async (delta) => {
    const sash = await win.evaluate(`(() => {
      const view = document.querySelector('.t2-chat-view').getBoundingClientRect()
      const hit = Array.from(document.querySelectorAll('.dv-sash')).map((e) => e.getBoundingClientRect())
        .find((r) => r.height > r.width && r.height > 200 && Math.abs(r.left + r.width / 2 - view.left) < 12)
      return hit ? { x: hit.left + hit.width / 2, y: hit.top + hit.height / 2 } : null
    })()`)
    if (!sash) return null
    await win.mouse.move(sash.x, sash.y)
    await win.mouse.down()
    await win.mouse.move(sash.x + delta, sash.y, { steps: 12 })
    await win.mouse.up()
    await sleep(500)
    return sash
  }
  /** 收窄到输入卡内容宽落在 [lo, hi](卡有 max-width,View 宽时卡不跟着变,逐次逼近) */
  const dragViewTo = async (lo, hi) => {
    let w = await cardContent()
    for (let i = 0; i < 6 && (w < lo || w > hi); i++) {
      const viewW = await win.evaluate(`document.querySelector('.t2-chat-view').getBoundingClientRect().width`)
      const delta = w > hi ? Math.max(w - (lo + hi) / 2, w > 700 ? viewW - 600 : 0) : -((lo + hi) / 2 - w)
      if (!(await dragBy(Math.round(delta)))) return null
      w = await cardContent()
    }
    return w
  }
  const paneGeo = (pane) => win.evaluate(`(() => {
    const box = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom } }
    const sub = document.querySelector('.cm-sub[data-pane="${pane}"]')
    if (!sub) return null
    const menu = document.querySelector('.composer-menu--mode')
    return { sub: box(sub), cls: sub.className, view: box(document.querySelector('.t2-chat-view')), menu: box(menu), card: box(document.querySelector('.t2-chat-view .t2c-card')), compact: menu.classList.contains('composer-menu--compact') }
  })()`)
  // 浮出的二级:留在输入卡(落位的边界)和 View 内、不压一级菜单;右侧放得下就在右侧,放不下才左 / 叠放(nestedPanelPlacement)
  const floatsClear = (g) => !!g && !/cm-sub--inline/.test(g.cls)
    && g.sub.l >= g.card.l - 1 && g.sub.r <= g.card.r + 1 && g.sub.t >= g.view.t - 1
    && (g.sub.b <= g.menu.t + 1 || g.sub.l >= g.menu.r - 1 || g.sub.r <= g.menu.l + 1)
    && (/\bright\b/.test(g.cls) ? g.menu.r + 230 <= g.card.r + 1 : g.menu.r + 230 > g.card.r)
  // 输入卡内容宽 481–486:刚过 compact 线(480)、二级还浮出的最窄处。实测(12-18)这时菜单右侧仍放得下 224 的二级
  // (菜单右缘到卡右缘 ≈ 247),再窄就进 compact(二级内联在菜单里,7c):主聊天输入卡里浮出的二级走不到左 / 叠放,
  // 这里钉的是「最窄处仍按 nestedPanelPlacement 落位、不越出输入卡、不压菜单」。
  const sash = await dragViewTo(481, 486)
  const at = await win.evaluate(`({ view: Math.round(document.querySelector('.t2-chat-view').getBoundingClientRect().width), card: Math.round(document.querySelector('.t2-chat-view .t2c-card').getBoundingClientRect().width), compact: !!document.querySelector('.t2-chat-view .t2c-row[data-compact]') })`)
  await openAgentPane().catch(() => {})
  const narrow = await paneGeo('agents')
  check('7 最窄的非 compact 输入卡(内容宽刚过 480):二级 Agent 面板按 nestedPanelPlacement 落位,留在输入卡内且不压一级菜单', sash != null && sash >= 481 && sash <= 486 && !narrow?.compact && floatsClear(narrow), JSON.stringify({ sash, at, ...narrow }))
  shots.menuNarrow = path.join(os.tmpdir(), `forsion-teamdesk-modemenu-narrow-${process.pid}.png`)
  await win.screenshot({ path: shots.menuNarrow })
  // 7b 同一宽度下的二级审批面板:同一套落位(左 / 叠放)
  await win.locator('.composer-menu--mode [data-approval-row]').hover()
  await win.waitForSelector('.cm-sub[data-pane="approval"]', { state: 'visible', timeout: 5_000 }).catch(() => {})
  await settleAgentPane(win)
  const narrowA = await paneGeo('approval')
  check('7b 同宽度下二级审批面板同一套落位,留在输入卡内且不压一级菜单', sash != null && sash >= 481 && sash <= 486 && !narrowA?.compact && floatsClear(narrowA), JSON.stringify(narrowA))
  shots.approvalNarrow = path.join(os.tmpdir(), `forsion-teamdesk-approval-narrow-${process.pid}.png`)
  await win.screenshot({ path: shots.approvalNarrow })
  await win.locator('.mode-pill-btn').click()
  await win.waitForSelector('.composer-menu--mode', { state: 'detached' }).catch(() => {})
  // 7a 更窄(compact):药丸收成两颗图标(模式图标 + 审批小图标),字先收
  // 左侧栏有最大宽,View 收不到 380 以下(实测停在 ≈454);要钉的是进了 compact(≤480),所以目标区间取 340–479
  const sashC = await dragViewTo(340, 470)
  const narrowPill = await win.evaluate(`(() => {
    const b = document.querySelector('.mode-pill-btn')
    const vis = (e) => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none'
    return { label: vis(b.querySelector('.t2c-pill-label')), mini: vis(b.querySelector('[data-approval-mini]')), icon: vis(b.querySelector(':scope > svg')), w: Math.round(b.getBoundingClientRect().width), compact: !!b.closest('.t2c-row[data-compact]') }
  })()`)
  check('7a 窄 View(compact):模式药丸只剩模式图标和审批小图标两颗,字收掉', sashC != null && sashC >= 340 && sashC <= 479 && narrowPill.compact && !narrowPill.label && narrowPill.mini && narrowPill.icon, JSON.stringify({ sashC, ...narrowPill }))
  shots.pillNarrow = path.join(os.tmpdir(), `forsion-teamdesk-pill-narrow-${process.pid}.png`)
  await win.screenshot({ path: shots.pillNarrow })
  // 7c compact 下「审批」点开 = 面板内联在菜单里,顶上「返回」,Esc 回到「审批」行
  await win.locator('.mode-pill-btn').click()
  await win.locator('.composer-menu--mode [data-approval-row]').click()
  await win.waitForSelector('.cm-sub--inline[data-pane="approval"]', { state: 'visible', timeout: 3_000 }).catch(() => {})
  const inl = await paneGeo('approval')
  const inlineInMenu = !!inl && inl.compact && /cm-sub--inline/.test(inl.cls) && inl.sub.t >= inl.menu.t - 1 && inl.sub.b <= inl.menu.b + 1
  shots.approvalCompact = path.join(os.tmpdir(), `forsion-teamdesk-approval-compact-${process.pid}.png`)
  await win.screenshot({ path: shots.approvalCompact })
  await win.locator('.cm-sub--inline[data-pane="approval"] [data-approval-opt]').first().focus().catch(() => {})
  await win.keyboard.press('Escape')
  await sleep(200)
  const escBack = await win.evaluate(`({ row: document.activeElement?.hasAttribute('data-approval-row') || false, pane: document.querySelectorAll('.cm-sub[data-pane="approval"]').length, menu: document.querySelectorAll('.composer-menu--mode').length })`)
  check('7c compact:点「审批」面板内联在菜单里;Esc 回到「审批」行、菜单还在', sashC != null && sashC >= 340 && sashC <= 479 && inlineInMenu && escBack.row && escBack.pane === 0 && escBack.menu === 1, JSON.stringify({ inl, escBack }))
  return shots
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-teamdesk-'))
  const userData = path.join(home, 'userData')
  const vault = path.join(home, 'vault')
  const projectDir = path.join(home, 'Orbit Project')
  // 成员的 cwd 故意与团队不同:子聊天改档若把成员的 cwd / execMode 一并转进团队会话,5d 才看得出来
  const memberDir = path.join(home, 'Member Scope')
  for (const dir of [userData, `${userData}-dev`, vault, projectDir, memberDir]) fs.mkdirSync(dir, { recursive: true })
  const stub = await startStubEngine({ agents: AGENTS, sessions: sessionFixtures(projectDir), messages: MESSAGES, override: ({ path: route, method }) => {
    if (faults.configPut && (method === 'PUT' || method === 'PATCH') && /^\/agent\/sessions\/[^/]+\/config$/.test(route)) { faults.hits += 1; return { __code: 500, body: { detail: 'stub: config write failed' } } }
    if (route === '/agent/runs' && method === 'GET') return { runs: [] }
    if (route === `/agent/sessions/${SOLO_ID}/config` && method === 'GET') return { agent_config: SOLO_SESSION.agent_config } // 桩缺省回 auto-edit,会盖掉「没存档」
    if (route.endsWith('/detail')) { const id = route.split('/')[3]; return { session: { ...sessionFixtures(projectDir)[0], id, agent_config: { agentSlug: id === 'ws-x' ? 'xyra' : 'orbit-one', execMode: 'host', cwd: memberDir, teamMember: { teamSessionId: SESSION_ID } } } } }
  }, handle: ({ path: route, url }) => {
    if (route === '/agent/special/config') return { config: { historian: { enabled: true }, muse: { enabled: false } } }
    if (route === '/agent/special/historian/activity') return { running: false, activity: [{ id: 'hist-action', detail: '已保存该会话的工作约定', session_ref: SESSION_ID }], records: url.searchParams.get('detail') === '1' ? [{ id: 'hist-record', content: '团队接口与测试的分工已记录。' }] : [] }
    if (route === '/agent/runs' && url.searchParams.has('sessionId')) return { runs: [] }
    if (route === '/agent/solo/agent/solo-ro/open') return { session: SOLO_SESSION, created: false }
    if (route === '/agent/agents/orbit-one/avatar') return { __buffer: AVATAR_PNG, contentType: 'image/png' }
  } })
  for (const dir of [userData, `${userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }), 'utf8')
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }), 'utf8')
  }
  let app
  let shots = null
  try {
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
  } catch (e) {
    console.error('隔离 Electron 启动失败;保留现有应用实例。')
    try { stub.close() } catch { /* ignore */ }
    throw e
  }
  try {
    const win = await app.firstWindow()
    win.on('pageerror', (e) => console.error('[renderer pageerror]', String(e && e.stack || e).slice(0, 600)))
    win.on('console', (m) => { if (m.type() === 'error') console.error('[renderer console.error]', m.text().slice(0, 600)) })
    shots = await run(app, win, stub)
  } catch (e) {
    if (e instanceof StopEarly) console.error(`STOP  ${e.message}`)
    else { console.error(e); check('runner 未捕获异常', false, String((e && e.message) || e)) }
  } finally {
    await app.close().catch(() => {})
    try { stub.close() } catch { /* ignore */ }
    try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (shots) console.log('SHOTS ' + JSON.stringify(shots))
  process.exit(failed.length ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
