#!/usr/bin/env node
/**
 * Muse 卡里的收件箱条目「随用随走」(随用随走浮层排查第 5 项):点「打开」先在动态小窗的速览页原地读,不切收件箱 Space。
 *  P1 点信:小窗打开、停在这封信的速览页,还在 Tangu;卡上这条记一笔 item
 *  P2 「返回」回到动态列表,小窗还开着;Esc 收起小窗
 *  P3 「关闭」收起小窗
 *  P4 「展开」进动态整页并定位到这封信,小窗收起
 *  P5 ⌘ 点照旧整页(收件箱 Space 的阅读页),不开小窗
 *  P6 铃铛看不见(visibility:hidden)时退回整页,不开小窗
 * 量的是 out/ 产物:改了源码先 `npx electron-vite build`。
 *   node ../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="Muse 收件箱速览" --eta=2 -- node scripts/muse-inbox-peek.check.cjs
 *   SHOT_DIR=… 指定截图目录
 */
const path = require('path')
const { launch, boot, enterSpace, makeReporter, shotDir, activeSpace } = require('./lib/uiux-electron.cjs')

const MUSE = '5e0d7c11-7a2b-4c1e-9d10-0000000000b2'
const LIB = '/tmp/forsion-museinbox-lib'
const at = (m) => new Date(Date.now() - m * 60_000).toISOString().replace('T', ' ').slice(0, 19)
const sess = { id: MUSE, title: 'Muse', summary: '', model_id: 'm1', archived: false, emoji: null, project_path: null, project_name: null, projectless: true,
  agent_config: { soloAgentSlug: 'muse', agentSlug: 'muse', execMode: 'host', cwd: LIB, preset: null }, created_at: at(600), updated_at: at(1) }
const AGENTS = [{ slug: 'muse', name: 'Muse', description: 'Background agent', createdBy: 'system', libraryDir: LIB }]
const T0 = Date.now() - 50 * 60_000
const letter = (id, title, body) => ({ id, sender_kind: 'agent', sender_id: 'muse', title, body, created_at: at(30), archived_at: null, read_at: null })
const LETTERS = [
  letter('letter-1', '本周研究进展', '64 个切片已收敛，端点保留半权。'),
  letter('letter-2', '组会时间改到周四', '原定周三下午的组会挪到周四上午十点。'),
  letter('letter-3', '误差图已更新', '附录里放了 128 个切片的结果。'),
  letter('letter-4', '论文初稿批注', '第三节的推导请再核一遍。'),
  letter('letter-5', '下周请假安排', '周五下午请假半天。'),
]
const MSGS = [{ id: 'c-inbox', role: 'model', agent_slug: 'muse', origin: 'proactive:card', timestamp: T0, content: '这几封信还没看。\n\n```forsion-muse-card\n{"id":"inbox"}\n```' }]

async function main() {
  const r = makeReporter()
  const dir = shotDir('muse-inbox-peek')
  const card = { id: 'inbox', kind: 'inbox-list', key: 'inbox-list', status: 'pending', result: null, created_at: T0, decided_at: null,
    payload: { lead: '这几封信还没看。', items: LETTERS.map((l) => ({ id: l.id, title: l.title })) } }
  const decide = []
  const ctx = await launch({
    tag: 'muse-inbox-peek',
    fixtures: { agents: AGENTS, sessions: [] },
    stubOverride: async ({ path: p, method, url, body: readBody }) => {
      if (p === '/agent/sessions' && method === 'GET') return { sessions: [sess] }
      if (p === '/agent/sessions/attention') return { sessions: [] }
      if (p === `/agent/sessions/${MUSE}/config`) return { agent_config: sess.agent_config }
      if (p === `/agent/sessions/${MUSE}/messages` && method === 'GET') return { messages: MSGS }
      if (p === `/agent/sessions/${MUSE}/read`) return { ok: true }
      if (p === '/agent/runs') return { runs: [] }
      if (p === '/agent/solo/agent/muse/open') return { session: sess, created: false }
      if (p === '/agent/special/config') return { config: { historian: { enabled: false }, muse: { enabled: true, mode: 'ask', allowedFolders: [] } } }
      if (p === '/agent/special/muse/status') return { status: { enabled: true, running: false, lastCycleAt: T0, sessionId: null, feedbackUntil: 0 } }
      if (p === '/agent/special/muse/library') return { root: LIB, files: [] }
      if (p === '/agent/special/muse/todos') return { todos: [] }
      if (p === '/agent/special/approvals') return { approvals: [] }
      if (p === '/agent/special/muse/triggers') return { triggers: [] }
      if (p === '/agent/special/muse/cards') { const s = url.searchParams.get('status'); return { cards: [card].filter((c) => !s || c.status === s) } }
      if (p === '/agent/special/muse/cards/inbox') return { card }
      if (p === '/agent/special/muse/cards/inbox/decide' && method === 'POST') {
        const body = await readBody()
        decide.push(body)
        // 同引擎:领了 / 打开了一条,条目记一笔;都处理完才收卡
        if (body.action === 'item') card.payload = { ...card.payload, items: card.payload.items.map((i) => (i.id === body.messageId ? { ...i, handled: true } : i)) }
        return { ok: true, card }
      }
      if (p === '/agent/inbox') return { messages: url.searchParams.get('filter') === 'archived' ? [] : LETTERS }
      if (p === '/agent/inbox/unread-count') return { count: LETTERS.filter((l) => !l.read_at).length, latestId: 'letter-1' }
      const m = /^\/agent\/inbox\/(letter-\d)$/.exec(p)
      if (m && method === 'PATCH') { const l = LETTERS.find((x) => x.id === m[1]); if (l) l.read_at = at(0); return { ok: true } }
      if (m && method === 'GET') return { message: LETTERS.find((x) => x.id === m[1]) }
      return undefined
    },
  })
  const { win } = ctx
  const errors = []
  win.on('pageerror', (e) => errors.push(e.message))
  const shot = (name) => win.screenshot({ path: path.join(dir, name + '.png') })
  const row = (id) => win.locator(`[data-muse-card="inbox-list"] [data-inbox-item="${id}"] button`).first()
  const pop = win.locator('.act-pop')
  const peek = win.locator('.act-pop .act-peek')
  const peekTitle = () => peek.locator('header strong').innerText().catch(() => '')
  const lastDecide = () => decide[decide.length - 1] || {}
  try {
    await boot(ctx.app, win, { space: 'tangu', width: 1440, height: 900 })
    await enterSpace(win, 'tangu')
    const muse = win.locator('.t2o-row', { has: win.locator('.t2o-name', { hasText: /^Muse$/ }) }).first()
    await muse.waitFor({ timeout: 20_000 })
    await muse.click()
    await row('letter-1').waitFor({ timeout: 15_000 })
    await win.waitForTimeout(600)
    await shot('card')

    // P1
    await row('letter-1').click()
    await peek.waitFor({ timeout: 5000 }).catch(() => {})
    await win.waitForTimeout(500)
    await shot('peek')
    r.check('P1a 小窗打开,停在这封信的速览页', await peek.isVisible() && (await peekTitle()) === '本周研究进展', await peekTitle())
    r.check('P1b 还在 Tangu,没切收件箱 Space', (await activeSpace(win)) === 'tangu', String(await activeSpace(win)))
    r.check('P1c 卡上这条记一笔 item', lastDecide().action === 'item' && lastDecide().messageId === 'letter-1', JSON.stringify(lastDecide()))
    r.check('P1d 速览正文是这封信', /64 个切片已收敛/.test(await peek.locator('.act-peek-body').innerText().catch(() => '')))
    for (let i = 0; i < 30 && !LETTERS[0].read_at; i++) await win.waitForTimeout(100)
    r.check('P1e 速览显示出来 = 读过:这封信回写已读,别的信不动', !!LETTERS[0].read_at && LETTERS.slice(1).every((l) => !l.read_at))

    // P2
    await peek.locator('header button').first().click()
    await win.locator('.act-pop .act-list').waitFor({ timeout: 3000 }).catch(() => {})
    await shot('back')
    r.check('P2a 「返回」回到动态列表,小窗还开着', await win.locator('.act-pop .act-list').isVisible() && !(await peek.count()))
    await win.keyboard.press('Escape')
    await pop.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
    r.check('P2b Esc 收起小窗', !(await pop.count()))

    // P3
    await row('letter-2').click()
    await peek.waitFor({ timeout: 5000 }).catch(() => {})
    r.check('P3a 第二封也停在速览页', (await peekTitle()) === '组会时间改到周四', await peekTitle())
    await peek.locator('header button').last().click()
    await pop.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {})
    r.check('P3b 「关闭」收起小窗', !(await pop.count()))

    // P4
    await row('letter-3').click()
    await peek.waitFor({ timeout: 5000 }).catch(() => {})
    await peek.locator('[data-peek-expand]').click()
    await pop.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
    await win.locator('.act-main .act-reader', { hasText: '附录里放了 128 个切片的结果' }).first().waitFor({ timeout: 5000 }).catch(() => {})
    await win.waitForTimeout(400)
    await shot('expand')
    r.check('P4 「展开」进动态整页并定位到这封信,小窗收起', !(await pop.count())
      && await win.locator('.act-main .act-reader', { hasText: '附录里放了 128 个切片的结果' }).first().isVisible().catch(() => false))

    // P5:⌘ 点照旧整页。先收起「展开」开出来的动态预览卡
    await win.keyboard.press('Escape')
    await win.locator('.lcl-preview-mask').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
    await enterSpace(win, 'tangu')
    await muse.click().catch(() => {})
    await row('letter-4').waitFor({ timeout: 10_000 })
    await row('letter-4').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
    await win.waitForTimeout(1200)
    await shot('mod-click')
    const reader = await win.locator('.ibx-reader').first().innerText().catch(() => '')
    r.check('P5 ⌘ 点照旧整页:切到收件箱 Space 读这封信、不开小窗', (await activeSpace(win)) === 'inbox' && !(await pop.count()) && /第三节的推导/.test(reader), `${await activeSpace(win)} | ${reader.slice(0, 60)}`)

    // P6:铃铛看不见 → 如实退回整页
    await enterSpace(win, 'tangu')
    await muse.click().catch(() => {})
    await row('letter-5').waitFor({ timeout: 10_000 })
    await win.evaluate(() => { const b = document.querySelector('[data-activity]'); if (b) b.style.visibility = 'hidden' })
    await row('letter-5').click()
    await win.waitForTimeout(1200)
    const reader5 = await win.locator('.ibx-reader').first().innerText().catch(() => '')
    r.check('P6 铃铛看不见时退回整页,不开小窗', (await activeSpace(win)) === 'inbox' && !(await pop.count()) && /周五下午请假/.test(reader5), `${await activeSpace(win)} | ${reader5.slice(0, 60)}`)
    r.check('P7 没有页面错误', errors.length === 0, errors.join(' | '))
    console.log(`截图:${dir}`)
  } finally {
    await ctx.close()
  }
  process.exitCode = r.summary() ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
