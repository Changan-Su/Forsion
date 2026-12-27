/**
 * Agent 私聊「像聊天」第一步界面(方案 docs/ToBeImproved/私聊聊天化方案_2026-12-18 · A,12-18 用户选定)的真 Electron 台架。
 * 桩引擎扮一台「和小满聊过报销 / 组会,开出三个话题(一个做完、一个等你回复、一个在做),文献助手还没聊过」的电脑。
 * 断言:
 *  D1 对话列顶上是联系人条:头像、名字、状态小字(有话题在等你 → 等你回复);右端「话题 4」带等待点;没有「⋯」
 *  D2 助手消息画成左侧气泡:名字条不画,连续几条只第一条有头像;你那边气泡不动、显示头像、不画名字
 *  D3 时间行:第一行带「今天」,隔 5 分钟以上才有下一行,同一天的只写时刻
 *  D4 过程收着:没有过程行,回答下面「用了 4 分钟 · 看过程」;点了展开这一条的过程行
 *  D5 子会话块画成任务卡(没有「从这里分出」卡头),行前一个状态点
 *  D6 输入栏一行:没有模式药丸,有模型药丸;占位「发消息给 小满」;替我批准时没有盾牌
 *  D7 点联系人条头像 → 资料卡:多「审批 · 替我批准」「从头开始」两行,没有「私聊」那颗
 *  D8 卡里把审批改成完全放行 → 引擎收到这条私聊的 approvalMode=full-auto;输入栏模型药丸左边出红盾牌,点它开资料卡
 *  D9 点「话题 4」→ 列表四行,等你回复的排最前;点一行 → 对话滚到那一段(开出它的那条回答闪一下)
 *  D10 右栏「概览」里的话题卡(data-card=topics)在、卡头数字 4;没有「委托与自主任务」
 *  D18 任务送回结果的那一行叫「后台任务」,不叫子会话
 *  D11 左栏小满那行:名字下面最后一句话(引擎 last_line),右边时间
 *  D12 「从头开始」先问一句,确认 → 引擎收到 POST /agent/solo/agent/xiaoman/rotate
 *  D13 没聊过的文献助手:头像、名字、简介、固定招呼「你好，我是文献助手。」;没有卜算子建议;联系人条右端没有「话题」
 *  D19 后台任务交来的文件卡(网页卡 / 普通文件卡 / 图片)下面一行「没检查：…」:一条消息只一行、纯文本、换行不截断、不能点;没带的不画
 * 截图(亮 / 暗)自己看并和方案页 a.html / index.html 的 A 图并排对。量的是 out/ 产物:改了源码先 `npx electron-vite build`。
 *   node ../.claude/hooks/devlock.cjs run --vehicle=e2e --what="私聊聊天化台架" --eta=3 -- node scripts/dm-chatlike.e2e.cjs
 *   SHOT_DIR=… 截图目录;DARK=1 拍深色;LANG_EN=1 拍英文
 */
const path = require('path')
const fs = require('fs')
const { launch, boot, enterSpace, makeReporter, shotDir } = require('./lib/uiux-electron.cjs')

const DM = '7d0d7c11-7a2b-4c1e-9d10-0000000000a1'
const DM2 = '7d0d7c11-7a2b-4c1e-9d10-0000000000a2'
const LIT = '7d0d7c11-7a2b-4c1e-9d10-0000000000b1'
const C1 = '7d0d7c11-7a2b-4c1e-9d10-0000000000c1'
const C2 = '7d0d7c11-7a2b-4c1e-9d10-0000000000c2'
const C3 = '7d0d7c11-7a2b-4c1e-9d10-0000000000c3'
const LIB = '/tmp/forsion-dmchat-lib'
const WEB = '7d0d7c11-7a2b-4c1e-9d10-0000000000d1'
const LONG_NOTE = '没有核对 **第 3 页** 的合计，也没有把 <b>附件</b> 里的 12 张发票逐张打开看过；导出的表格只读回了前 200 行，后面的行数和金额没有和原始记录比对'
const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19)
const ago = (m) => iso(Date.now() - m * 60_000)
const solo = (id, slug, mins, extra = {}) => ({
  id, title: slug, summary: '', model_id: 'm1', archived: false, emoji: null, project_path: null, project_name: null, projectless: true,
  agent_config: { soloAgentSlug: slug, agentSlug: slug, execMode: 'host', cwd: LIB, preset: null, ...extra },
  created_at: ago(mins + 600), updated_at: ago(mins),
})
const child = (id, title, mins, extra = {}) => ({
  id, title, summary: '', model_id: 'm1', archived: false, emoji: null, project_path: null, project_name: null, projectless: true,
  parent_session_id: DM, agent_config: { agentSlug: 'xiaoman', execMode: 'host', cwd: LIB }, created_at: ago(mins + 30), updated_at: ago(mins), ...extra,
})
const AGENTS = [
  { slug: 'xiaoman', name: '小满', description: '私人助理', createdBy: 'user', libraryDir: LIB, approvalMode: '' },
  { slug: 'wenxian', name: '文献助手', description: '帮你读论文、记笔记', createdBy: 'user', libraryDir: LIB },
  { slug: 'wangye', name: '网页助手', description: '做网页和文档', createdBy: 'user', libraryDir: LIB },
]
// 今天(至少比现在早 30 分钟)的几段话:14:02 报销 → 14:05 组会 → 14:09 报销做完
const T0 = Math.max(new Date().setHours(0, 30, 0, 0), Date.now() - 40 * 60_000)
const M = (min) => T0 + min * 60_000
// 自动话题:「整理上周报销」和开出去的任务同名(列表和时间行里不重复),「组会」只是聊到,没有任务
const TAGS = [['u1', '整理上周报销'], ['a1', '整理上周报销'], ['u2', '组会'], ['a2', '组会'], ['a3', '组会'], ['u3', '组会'], ['a4', '组会']]
const MSGS = [
  { id: 'u1', role: 'user', timestamp: M(0), content: '帮我把上周的报销整理成表，周五前要交' },
  { id: 'a1', role: 'model', agent_slug: 'xiaoman', timestamp: M(0) + 20_000, content: '好，我去翻上周的票据。大概几分钟，弄完叫你。',
    tool_calls: [{ id: 'tc1', function: { name: 'start_session', arguments: '{"title":"整理上周报销"}' } }],
    tool_results: [{ tool_call_id: 'tc1', content: `Started session (id ${C1})`, startedAt: M(0) + 5_000, elapsedMs: 4 * 60_000 }] },
  { id: 'u2', role: 'user', timestamp: M(8), content: '对了明天组会要带什么' },
  { id: 'a2', role: 'model', agent_slug: 'xiaoman', timestamp: M(8) + 20_000, content: '误差分析那两页图。\n\n还有上周没讲完的第 3 节。' },
  { id: 'a3', role: 'model', agent_slug: 'xiaoman', timestamp: M(8) + 25_000, content: '要不要我把图先导出来？' },
  { id: 'u3', role: 'user', timestamp: M(9), content: '要' },
  { id: 'a4', role: 'model', agent_slug: 'xiaoman', timestamp: M(9) + 30_000, content: '导好了，放在组会文件夹。' },
  { id: 'u4', role: 'user', timestamp: M(14), content: '顺便把读书笔记也整理一下' },
  { id: 'a6', role: 'model', agent_slug: 'xiaoman', timestamp: M(14) + 20_000, content: '好，我在后台弄，有要你定的再问你。' },
  { id: 'r1', role: 'user', timestamp: M(20) - 10_000, content: `<child_sessions_update>\n<child id="${C1}" title="整理上周报销" status="finished">\n14 笔\n</child>\n</child_sessions_update>` },
  { id: 'a5', role: 'model', agent_slug: 'xiaoman', timestamp: M(20), content: '报销理好了：14 笔，一共 ¥3,280。有 2 张发票抬头不对，我标黄了。' },
]

// 三种卡各一条(display_files 带 note),最后一条不带
const CARD_MSGS = [
  { id: 'w0', role: 'user', timestamp: M(0), content: '做一个倒计时网页，再把清单整理成文档' },
  { id: 'w1', role: 'model', agent_slug: 'wangye', timestamp: M(1), content: '倒计时网页做好了。', display_files: [{ name: 'countdown.html', mime: 'text/html', path: `${LIB}/countdown.html`, note: '没有在浏览器里打开看过' }] },
  { id: 'w2', role: 'model', agent_slug: 'wangye', timestamp: M(2), content: '清单和汇总表也好了。', display_files: [{ name: '清单.md', mime: 'text/markdown', path: `${LIB}/清单.md`, note: LONG_NOTE }, { name: '汇总.csv', mime: 'text/csv', path: `${LIB}/汇总.csv`, note: LONG_NOTE }] },
  { id: 'w3', role: 'model', agent_slug: 'wangye', timestamp: M(3), content: '封面图在这。', display_files: [{ name: 'cover.svg', mime: 'image/svg+xml', path: `${LIB}/cover.svg`, note: '没有确认打印出来的颜色' }] },
  { id: 'w4', role: 'model', agent_slug: 'wangye', timestamp: M(4), content: '说明改好了。', display_files: [{ name: '说明.md', mime: 'text/markdown', path: `${LIB}/说明.md` }] },
]

async function main() {
  const r = makeReporter()
  fs.mkdirSync(LIB, { recursive: true })
  for (const [name, body] of [['countdown.html', '<!doctype html><meta charset="utf-8"><title>倒计时</title><body style="font:600 64px system-ui;display:grid;place-items:center;height:90vh;background:#f4efe6">02:59</body>'],
    ['清单.md', '- 一'], ['汇总.csv', 'a,b'], ['说明.md', '说明'], ['cover.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#7a9e87"/></svg>']]) fs.writeFileSync(path.join(LIB, name), body)
  const dir = shotDir('dm-chatlike')
  const seen = { approval: [], rotate: 0, rename: [], abort: [] }
  let approval = ''
  const ctx = await launch({
    tag: 'dm-chatlike',
    fixtures: { agents: AGENTS, sessions: [] },
    stubOverride: async ({ path: p, method, url, body }) => {
      if (p === '/agent/sessions' && method === 'GET') return { sessions: [
        { ...solo(DM, 'xiaoman', 1, approval ? { approvalMode: approval } : {}), archived: seen.rotate > 0, last_line: { role: 'assistant', text: '报销理好了：14 笔，一共 ¥3,280。', at: M(20) } },
        ...(seen.rotate ? [solo(DM2, 'xiaoman', 0)] : []),
        solo(LIT, 'wenxian', 300),
        solo(WEB, 'wangye', 200),
        child(C1, '整理上周报销', 20, { created_at: iso(M(0) + 5_000) }),
        child(C2, '读书笔记整理', 6, { created_at: iso(M(14) + 5_000), awaiting_user: true }),
        child(C3, '准备组会材料', 3, { created_at: iso(M(8) + 10_000), ...(seen.abort.length ? {} : { busy: true }) }),
      // 引擎在 rotate 里把话题改挂到新私聊;桩不跟着换,停下后的整表刷新会把新私聊的话题清空
      ].map((x) => (seen.rotate && x.parent_session_id === DM ? { ...x, parent_session_id: DM2 } : x)) }
      if (p === '/agent/sessions/attention') return { sessions: [] }
      let m = /^\/agent\/sessions\/([^/]+)\/config$/.exec(p)
      if (m && method === 'GET') return { agent_config: m[1] === DM ? solo(DM, 'xiaoman', 0, approval ? { approvalMode: approval } : {}).agent_config : m[1] === LIT ? solo(LIT, 'wenxian', 0).agent_config : m[1] === WEB ? solo(WEB, 'wangye', 0).agent_config : {} }
      if (m && (method === 'PUT' || method === 'PATCH' || method === 'POST')) {
        const b = await body()
        const mode = b?.approvalMode ?? b?.agent_config?.approvalMode
        if (m[1] === DM && mode) { seen.approval.push(mode); approval = mode }
        return { ok: true, agent_config: solo(DM, 'xiaoman', 0, approval ? { approvalMode: approval } : {}).agent_config }
      }
      m = /^\/agent\/sessions\/([^/]+)\/messages$/.exec(p)
      if (m && method === 'GET') return { messages: m[1] === DM ? MSGS : m[1] === WEB ? CARD_MSGS : [] }
      m = /^\/agent\/sessions\/([^/]+)\/dm-topics$/.exec(p)
      if (m && method === 'GET') return { topics: m[1] === DM ? TAGS.map(([id, topic]) => ({ messageId: id, topic, manual: false, at: MSGS.find((x) => x.id === id).timestamp })) : [] }
      if (p === `/agent/sessions/${DM}/dm-topics/rename` && method === 'POST') { seen.rename.push(await body()); return { ok: true, changed: 5 } }
      if (p === '/agent/runs') return { runs: url.searchParams.get('session_id') === C3 && !seen.abort.length ? [{ id: 'run-c3', status: 'running', assistant_message_id: 'c3-a1' }] : [] }
      m = /^\/agent\/runs\/([^/]+)\/abort$/.exec(p)
      if (m && method === 'POST') { seen.abort.push(m[1]); return { settled: true, status: 'aborted' } }
      if (p === '/agent/solo/agent/xiaoman/open') return { session: solo(DM, 'xiaoman', 1), created: false }
      if (p === '/agent/solo/agent/wenxian/open') return { session: solo(LIT, 'wenxian', 300), created: false }
      if (p === '/agent/solo/agent/wangye/open') return { session: solo(WEB, 'wangye', 200), created: false }
      if (p === '/agent/solo/agent/xiaoman/rotate' && method === 'POST') { seen.rotate++; return { session: solo(DM2, 'xiaoman', 0), memory: 'queued' } }
      if (p === '/agent/special/config') return { config: { historian: { enabled: false }, muse: { enabled: true, mode: 'ask' } } }
      return undefined
    },
  })
  const { win } = ctx
  try {
    await boot(ctx.app, win, { space: 'tangu', width: 1512, height: 950 })
    await win.evaluate((en) => { if (en) localStorage.setItem('tangu_locale', 'en') }, !!process.env.LANG_EN)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await enterSpace(win, 'tangu')
    if (process.env.DARK) await win.evaluate(() => { const e = document.documentElement; e.dataset.mode = 'dark'; e.classList.add('dark') })
    const orbit = (name) => win.locator('.t2o-row', { has: win.locator('.t2o-name', { hasText: new RegExp(`^${name}$`) }) }).first()
    await orbit('小满').waitFor({ timeout: 20_000 })

    // ── D11 左栏行 ──
    const row = await win.evaluate(() => {
      const el = [...document.querySelectorAll('.t2o-row')].find((e) => e.querySelector('.t2o-name')?.textContent === '小满')
      return { preview: el?.querySelector('.t2o-preview')?.textContent || '', time: el?.querySelector('.t2o-time')?.textContent || '', dm: !!el?.classList.contains('t2o-row--dm') }
    })
    r.check('D11 左栏私聊行:名字下面最后一句话,右边时间', row.dm && /报销理好了/.test(row.preview) && /\d{1,2}:\d{2}/.test(row.time), JSON.stringify(row))

    // ── D16 后台任务不漏进会话列表:「全部」筛选下也只有私聊那一行,任务的状态写在这一行上 ──
    await win.locator('[data-filter="all"]').first().click()
    await win.waitForTimeout(500)
    const list = await win.evaluate(() => {
      const names = [...document.querySelectorAll('.t2o-row .t2o-name')].map((e) => e.textContent)
      const el = [...document.querySelectorAll('.t2o-row')].find((e) => e.querySelector('.t2o-name')?.textContent === '小满')
      return { names, dm: el?.textContent || '' }
    })
    r.check('D16 「全部」下没有后台任务的行,小满那行标「等你」', !list.names.some((n) => /整理上周报销|读书笔记整理|准备组会材料/.test(n || '')) && /等你|Waiting|Needs you/.test(list.dm), JSON.stringify(list))
    await win.screenshot({ path: path.join(dir, `list-all${process.env.DARK ? '-dark' : ''}.png`) })

    await orbit('小满').click()
    await win.waitForSelector('.t2-dm-bar[data-dm-bar="xiaoman"]', { timeout: 15_000 })
    await win.waitForSelector('#tocmsg-a5', { timeout: 15_000 })
    await win.waitForTimeout(1200)

    // ── D1 联系人条 ──
    const bar = await win.evaluate(() => {
      const b = document.querySelector('.t2-dm-bar')
      return {
        name: b?.querySelector('.t2-dm-bar-name')?.textContent, status: b?.querySelector('.t2-dm-bar-status')?.textContent,
        topics: b?.querySelector('.t2-dm-bar-topics')?.textContent, dot: !!b?.querySelector('.t2-dm-bar-topics .t2-dm-wait-dot'),
        more: !!b?.querySelector('.lucide-ellipsis, .lucide-more-horizontal'),
      }
    })
    r.check('D1 联系人条:名字、状态「等你回复」、「话题 4」带等待点、没有「⋯」', bar.name === '小满' && /等你回复|Waiting/.test(bar.status || '') && /4/.test(bar.topics || '') && bar.dot && !bar.more, JSON.stringify(bar))

    // ── D2 / D3 / D4 / D5 ──
    const chat = await win.evaluate(() => {
      const a = (id) => document.getElementById(`tocmsg-${id}`)
      const vis = (el) => !!el && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0
      const times = [...document.querySelectorAll('.t2-dm-time')].map((e) => e.textContent)
      const work = a('a1')?.querySelector('.t2-dm-work')?.textContent || ''
      return {
        dm: ['a1', 'a2', 'a3', 'a4', 'a5'].every((id) => a(id)?.hasAttribute('data-dm')),
        nameHidden: !vis(a('a1')?.querySelector('.t2-name')),
        a2Avatar: vis(a('a2')?.querySelector('.t2-avatar')), a3Avatar: vis(a('a3')?.querySelector('.t2-avatar')),
        bubbleBg: getComputedStyle(a('a2')?.querySelector('.t2-content') || document.body).backgroundColor,
        userAvatar: vis(document.querySelector('.t2-userwrap .t2-user-avatar')),
        userName: vis(document.querySelector('.t2-userwrap .t2-username')),
        times, toolVisible: vis(a('a1')?.querySelector('.tool-group')), work,
        task: !!a('a1')?.querySelector('.t2-childs [data-child-session]'), taskHead: vis(a('a1')?.querySelector('.t2-childs-head')),
      }
    })
    r.check('D2 左侧气泡:名字条不画,连续两条只第一条有头像;你那边不画名字', chat.dm && chat.nameHidden && chat.a2Avatar && !chat.a3Avatar && chat.bubbleBg !== 'rgba(0, 0, 0, 0)' && chat.userAvatar && !chat.userName, JSON.stringify(chat))
    const hero = await win.evaluate(() => { const h = document.querySelector('.t2-stream [data-dm-hero]'); const first = document.querySelector('.t2-stream .t2-userwrap, .t2-stream .t2-asst'); return { hero: !!h, name: h?.textContent || '', above: !!h && !!first && h.getBoundingClientRect().top < first.getBoundingClientRect().top } })
    r.check('D2b 聊过以后头像、名字、简介留在线的最上面', hero.hero && /小满/.test(hero.name) && /私人助理/.test(hero.name) && hero.above, JSON.stringify(hero))
    r.check('D3 时间行:第一行带「今天」,隔 5 分钟以上才有一行', chat.times.length === 4 && /今天|Today/.test(chat.times[0]) && !/今天|Today/.test(chat.times[1] || ''), JSON.stringify(chat.times))
    r.check('D4a 过程收着,回答下面「用了 4 分钟 · 看过程」', !chat.toolVisible && /用了 4 分钟|Took 4 min/.test(chat.work) && /看过程|Show work/.test(chat.work), chat.work)
    r.check('D5 子会话块画成任务卡(没有卡头)', chat.task && !chat.taskHead, JSON.stringify({ task: chat.task, head: chat.taskHead }))
    const upd = await win.evaluate(() => document.querySelector('.t2-child-update')?.textContent || '')
    r.check('D18 任务送回结果的那一行叫「后台任务」,不叫子会话', /后台任务|Background task/.test(upd) && /整理上周报销/.test(upd) && !/子会话|child session/i.test(upd), upd)
    await win.screenshot({ path: path.join(dir, `dm${process.env.DARK ? '-dark' : ''}.png`) })
    await win.locator('#tocmsg-a1 .t2-dm-work button').click()
    const opened = await win.evaluate(() => { const g = document.querySelector('#tocmsg-a1 .tool-group'); return !!g && g.getBoundingClientRect().height > 0 })
    r.check('D4b 点「看过程」展开这一条的过程行', opened, String(opened))
    await win.locator('#tocmsg-a1 .t2-dm-work button').click()

    // ── D6 输入栏 ──
    const comp = await win.evaluate(() => {
      const c = document.querySelector('.t2-chat-view[data-dm] .t2c-card')
      return { dm: c?.hasAttribute('data-dm'), mode: !!c?.querySelector('.mode-pill-wrap'), model: !!c?.querySelector('.model-pill, [data-model-pill], .t2c-model'), ph: c?.querySelector('textarea')?.getAttribute('placeholder'), shield: !!c?.querySelector('[data-dm-shield]') }
    })
    r.check('D6 输入栏:没有模式药丸,有模型药丸,占位「发消息给 小满」,没有盾牌', comp.dm && !comp.mode && /小满/.test(comp.ph || '') && !comp.shield, JSON.stringify(comp))

    // ── D7 资料卡 ──
    await win.locator('.t2-dm-bar-avatar').click()
    await win.waitForSelector('.pc-card .pc-dm', { timeout: 8000 })
    const card = await win.evaluate(() => {
      const c = document.querySelector('.pc-card')
      return { approval: c?.querySelector('[data-dm-row="approval"] .pc-dm-val')?.textContent, over: !!c?.querySelector('[data-dm-row="start-over"]'), dmAct: !!c?.querySelector('[data-act="dm"]') }
    })
    r.check('D7 资料卡:审批 · 替我批准、从头开始,没有「私聊」那颗', /替我批准|Auto-approve|approve/i.test(card.approval || '') && card.over && !card.dmAct, JSON.stringify(card))
    await win.waitForTimeout(500) // 等卡的进场动画走完再量、再拍
    const fit = await win.evaluate(() => {
      const c = document.querySelector('.pc-card')?.getBoundingClientRect()
      const last = document.querySelector('.pc-card [data-dm-row="start-over"]')?.getBoundingClientRect()
      return c && last ? { card: Math.round(c.bottom), row: Math.round(last.bottom) } : null
    })
    r.check('D7b 资料卡把「从头开始」整行包在卡里(不被裁)', !!fit && fit.card >= fit.row, JSON.stringify(fit))
    await win.screenshot({ path: path.join(dir, `card${process.env.DARK ? '-dark' : ''}.png`) })

    // ── D8 改成完全放行 ──
    await win.locator('.pc-card [data-dm-row="approval"]').click()
    await win.locator('.pc-card [data-approval-opt="full-auto"]').click()
    await win.waitForTimeout(800)
    const shield = await win.evaluate(() => ({ shield: !!document.querySelector('.t2-chat-view[data-dm] [data-dm-shield]'), val: document.querySelector('.pc-card [data-dm-row="approval"] .pc-dm-val')?.className || '' }))
    r.check('D8a 引擎收到这条私聊 approvalMode=full-auto;输入栏出红盾牌', seen.approval.includes('full-auto') && shield.shield, JSON.stringify({ seen: seen.approval, ...shield }))
    await win.keyboard.press('Escape')
    await win.waitForTimeout(400)
    const pill = await win.locator('.t2-chat-view[data-dm] .t2c-card').boundingBox()
    if (pill) await win.screenshot({ path: path.join(dir, `shield${process.env.DARK ? '-dark' : ''}.png`), clip: { x: pill.x - 12, y: pill.y - 12, width: pill.width + 24, height: pill.height + 24 } })
    await win.locator('[data-dm-shield]').click()
    const fromShield = await win.waitForSelector('.pc-card .pc-dm', { timeout: 5000 }).then(() => true, () => false)
    r.check('D8b 点盾牌开资料卡', fromShield, String(fromShield))
    await win.keyboard.press('Escape')
    await win.waitForTimeout(400)

    // ── D14 / D15 自动话题(第二步)──
    await win.waitForFunction(() => document.querySelectorAll('.t2-dm-time-topic').length >= 2, null, { timeout: 8000 }).catch(() => {})
    const tagged = await win.evaluate(() => ({
      rows: [...document.querySelectorAll('.t2-dm-time')].map((e) => ({ text: e.textContent, topic: e.getAttribute('data-dm-topic') })),
      a2: document.querySelectorAll('#tocmsg-a2 .t2-content').length,
    }))
    r.check('D14 换话题的时间行写上话题名;空行分开的两段是两个气泡', tagged.rows[0]?.topic === '整理上周报销' && tagged.rows[1]?.topic === '组会' && !tagged.rows[2]?.topic && tagged.a2 === 2, JSON.stringify(tagged))
    await win.screenshot({ path: path.join(dir, `topics-timeline${process.env.DARK ? '-dark' : ''}.png`) })
    await win.locator('.t2-dm-time[data-dm-topic="组会"] .t2-dm-time-topic:not([data-dm-task])').click()
    await win.waitForSelector('.t2-dm-topic-edit input', { timeout: 4000 })
    await win.waitForTimeout(400) // 浮层有入场动效:等它出完再拍
    const editPop = await win.evaluate(() => { const e = document.querySelector(".t2-dm-topic-edit"); if (!e) return null; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 10); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), op: cs.opacity, vis: cs.visibility, pos: cs.position, z: cs.zIndex, onTop: !!hit && e.contains(hit), vw: innerWidth, vh: innerHeight } })
    r.check('D15a 改名浮层在窗口里、看得见、在最上层', !!editPop && editPop.w > 100 && editPop.h > 60 && editPop.x >= 0 && editPop.y >= 0 && editPop.x + editPop.w <= editPop.vw && editPop.y + editPop.h <= editPop.vh && Number(editPop.op) > 0.9 && editPop.vis === "visible" && editPop.onTop, JSON.stringify(editPop))
    await win.screenshot({ path: path.join(dir, `topic-edit${process.env.DARK ? '-dark' : ''}.png`) })
    await win.locator('.t2-dm-topic-edit input').first().fill('组会准备')
    await win.locator('.t2-dm-topic-edit form button[type="submit"]').first().click()
    await win.waitForTimeout(600)
    const closed = await win.evaluate(() => !document.querySelector('.t2-dm-topic-edit'))
    r.check('D15 点话题名改名 → 引擎收到 rename,浮层关上', seen.rename.length === 1 && seen.rename[0].from === '组会' && seen.rename[0].to === '组会准备' && closed, JSON.stringify({ rename: seen.rename, closed }))

    // ── D9 话题列表 ──
    await win.locator('.t2-dm-bar-topics').click()
    await win.waitForSelector('.t2-dm-topics-pop .t2-dm-topic', { timeout: 5000 })
    await win.waitForTimeout(400) // 浮层有入场动效:等它出完再拍
    const pop = await win.evaluate(() => [...document.querySelectorAll('.t2-dm-topics-pop .t2-dm-topic')].map((e) => ({ id: e.getAttribute('data-topic'), st: e.getAttribute('data-status'), text: e.textContent })))
    r.check('D9a 「话题 4」点开四行,等你回复的排最前', pop.length === 4 && pop[0].id === '7d0d7c11-7a2b-4c1e-9d10-0000000000c2' && /等你回复|Waiting/.test(pop[0].text), JSON.stringify(pop))
    await win.screenshot({ path: path.join(dir, `topics-pop${process.env.DARK ? '-dark' : ''}.png`) })
    await win.evaluate(() => document.querySelector('.t2-stream')?.scrollTo({ top: 99999 }))
    await win.locator('.t2-dm-topics-pop .t2-dm-topic[data-topic="7d0d7c11-7a2b-4c1e-9d10-0000000000c1"]').click()
    const jumped = await win.waitForFunction((id) => document.querySelector(`.t2-stream [data-dm-task="${id}"]`)?.closest('.t2-dm-time')?.classList.contains('t2-jump-flash'), C1, { timeout: 4000 }).then(() => true, () => false)
    r.check('D9b 点「整理上周报销」→ 对话跳到它开始的那条时间行', jumped, String(jumped))

    // ── D10 概览话题卡 ──
    const rail = await win.evaluate(() => {
      const c = document.querySelector('[data-card="topics"]')
      return { card: !!c, count: c?.querySelector('.t2-tsum-count')?.textContent || '', rows: c ? c.querySelectorAll('.t2-dm-topic').length : 0, delegated: /委托与自主任务|Delegated and autonomous/.test(document.body.textContent || '') }
    })
    r.check('D10 概览里有话题卡,卡头 4;没有「委托与自主任务」', rail.card && rail.count === '4' && rail.rows === 4 && !rail.delegated, JSON.stringify(rail))
    await win.screenshot({ path: path.join(dir, `dm-rail${process.env.DARK ? '-dark' : ''}.png`) })

    // ── D17 状态小字点开后台任务,能跳到它开始的位置、能直接停 ──
    const taskRows = () => win.evaluate(() => [...document.querySelectorAll('.t2-dm-tasks-pop .t2-dm-task')].map((e) => ({ id: e.getAttribute('data-dm-task').slice(-2), st: e.getAttribute('data-status'), stop: !!e.querySelector('.t2-dm-task-stop') })))
    const openTasks = async () => { await win.locator('button.t2-dm-bar-status').click(); await win.waitForSelector('.t2-dm-tasks-pop .t2-dm-task', { timeout: 5000 }); await win.waitForTimeout(400) }
    await openTasks()
    const tasks = await taskRows()
    r.check('D17a 只列等你的和在做的,在做的才有「停下」', JSON.stringify(tasks) === JSON.stringify([{ id: 'c2', st: 'wait', stop: false }, { id: 'c3', st: 'run', stop: true }]), JSON.stringify(tasks))
    await win.screenshot({ path: path.join(dir, `tasks-pop${process.env.DARK ? '-dark' : ''}.png`) })
    await win.locator(`.t2-dm-task[data-dm-task="${C3}"] .t2-dm-task-main`).click()
    const atRow = await win.waitForFunction((id) => !!document.querySelector(`.t2-stream .t2-dm-time.t2-jump-flash [data-dm-task="${id}"]`), C3, { timeout: 4000 }).then(() => true, () => false)
    r.check('D17b 点任务名 → 聊天跳到它开始的那条时间行', atRow, String(atRow))
    await openTasks()
    await win.locator(`.t2-dm-task[data-dm-task="${C3}"] .t2-dm-task-stop`).click()
    const gone = await win.waitForFunction((id) => !document.querySelector(`.t2-dm-task[data-dm-task="${id}"]`), C3, { timeout: 8000 }).then(() => true, () => false)
    r.check('D17c 「停下」→ 引擎收到这一轮的中止,任务从浮层里消失', gone && JSON.stringify(seen.abort) === '["run-c3"]', JSON.stringify({ gone, abort: seen.abort }))
    await win.keyboard.press('Escape')

    // ── D12 从头开始 ──
    await win.locator('.t2-dm-bar-avatar').click()
    await win.locator('.pc-card [data-dm-row="start-over"]').click()
    const asked = await win.waitForSelector('text=/归档这条对话并总结进记忆？|Archive this chat and save a summary to memory\\?/', { timeout: 5000 }).then(() => true, () => false)
    await win.getByRole('button', { name: /^(从头开始|Start over)$/ }).last().click().catch(() => {})
    await win.waitForTimeout(1200)
    r.check('D12 从头开始先问一句,确认后引擎收到 rotate', asked && seen.rotate === 1, JSON.stringify({ asked, rotate: seen.rotate }))
    // 引擎把话题挂到了新私聊上:新的那条立刻也是「话题 3」(不等整表刷新)
    await win.waitForFunction((id) => document.querySelector(`.t2-chat-view[data-session-id="${id}"]`) && /3/.test(document.querySelector('.t2-dm-bar-topics')?.textContent || ''), DM2, { timeout: 5000 }).catch(() => {})
    const after = await win.evaluate((id) => ({ view: !!document.querySelector(`.t2-chat-view[data-session-id="${id}"]`), topics: document.querySelector('.t2-dm-bar-topics')?.textContent || '' }), DM2)
    r.check('D12b 从头开始后新私聊上话题还在', after.view && /3/.test(after.topics), JSON.stringify(after))

    // ── D13 没聊过的 Agent ──
    await orbit('文献助手').click()
    await win.waitForSelector('.t2-dm-empty[data-dm-empty="wenxian"]', { timeout: 10_000 })
    await win.waitForTimeout(800)
    const empty = await win.evaluate(() => ({
      greet: document.querySelector('.t2-dm-empty [data-dm-greeting] .t2-content')?.textContent, about: document.querySelector('.t2-dm-empty-about')?.textContent,
      starters: !!document.querySelector('.muse-starters, [data-muse-starters]'), topics: !!document.querySelector('.t2-dm-bar-topics'),
      mode: !!document.querySelector('.t2-chat-view[data-dm] .mode-pill-wrap'),
    }))
    r.check('D13 空状态:简介、固定招呼;没有卜算子建议、没有「话题」、没有模式药丸', /你好，我是文献助手。|Hi, I’m 文献助手\./.test(empty.greet || '') && /论文/.test(empty.about || '') && !empty.starters && !empty.topics && !empty.mode, JSON.stringify(empty))
    await win.screenshot({ path: path.join(dir, `empty${process.env.DARK ? '-dark' : ''}.png`) })

    // ── D19 文件卡下面的「没检查」 ──
    await orbit('网页助手').click()
    await win.waitForSelector('#tocmsg-w1 .wc', { timeout: 20_000 })
    await win.waitForSelector('#tocmsg-w3 .inline-file-img, #tocmsg-w3 .inline-file-card', { timeout: 10_000 })
    await win.waitForTimeout(1500)
    const readNotes = () => win.evaluate(() => Object.fromEntries(['w1', 'w2', 'w3', 'w4'].map((id) => {
      const m = document.getElementById(`tocmsg-${id}`)
      const all = [...(m?.querySelectorAll('[data-file-note]') || [])]
      const n = all[0]
      const card = m?.querySelector('.wc, .inline-file-card, .inline-file-img')
      const cs = n && getComputedStyle(n)
      return [id, { count: all.length, text: n?.textContent || '', kids: n?.childElementCount ?? 0, card: !!card, below: !!n && !!card && n.getBoundingClientRect().top >= card.getBoundingClientRect().bottom - 1,
        cut: !!n && n.scrollWidth > n.clientWidth + 1, border: cs?.borderTopWidth || '', cursor: cs?.cursor || '', lines: n ? Math.round(n.getBoundingClientRect().height / parseFloat(cs.lineHeight) || 1) : 0 }]
    })))
    const notes = await readNotes()
    r.check('D19 三种文件卡下面各一行「没检查」:在卡片下面、一条消息只一行、没带的不画', ['w1', 'w2', 'w3'].every((id) => notes[id].count === 1 && notes[id].card && notes[id].below && /^(没检查：|Not checked: )/.test(notes[id].text)) && notes.w4.card && notes.w4.count === 0, JSON.stringify(notes))
    r.check('D19b 纯文本、不截断、没有描边', notes.w2.text.endsWith(LONG_NOTE) && notes.w2.kids === 0 && ['w1', 'w2', 'w3'].every((id) => !notes[id].cut && notes[id].border === '0px' && notes[id].cursor !== 'pointer'), JSON.stringify(notes.w2))
    await win.locator('#tocmsg-w1').evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await win.waitForTimeout(400)
    await win.screenshot({ path: path.join(dir, `file-note-web${process.env.DARK ? '-dark' : ''}.png`) })
    await win.locator('#tocmsg-w2').evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await win.waitForTimeout(400)
    await win.screenshot({ path: path.join(dir, `file-note${process.env.DARK ? '-dark' : ''}.png`) })
    console.log(`截图:${dir}`)
  } finally {
    await ctx.close()
  }
  process.exitCode = r.summary() ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
