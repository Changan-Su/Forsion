/**
 * 聊天里的日程 / 待办卡与笔记卡(views/chat2/AmadeusCards + amadeusCardPlan)—— 真 Electron × 桩引擎 × 隔离 home。
 * 会话历史里灌好 amadeus_create_event / edit_event / delete_event / write_note 的调用和回执(与引擎回执同形),
 * 临时笔记库里放一张日历表(Tasks.db)和一篇笔记;卡片全是产品代码按 toolEvents 画的。
 *
 *   E1 带时间的日程:一张卡,标题 / 「HH:MM–HH:MM」/ 日历名
 *   E2 全天;E3 无日期待办 =「待办 · 未排期」
 *   E4 一条回复建 7 条 = 一张卡,先露 5 行 +「还有 2 条」,点开 7 行
 *   E5 建了又删 = 删除线 +「已删除」,这一行不能点
 *   E6 失败 / 没回执 id 的调用不出卡(通用工具记录还在)
 *   E7 只改了勾选的行(这条消息里没建过):按 id 去日历里补上标题、日期和日历色
 *   E8 笔记卡:笔记名、文件夹、去掉 frontmatter / 标记后的开头几行;同一路径写两次只一张
 *   E9 「在日历中查看」→ 日历 Space 打开(定位到那天:日历插件没有外部跳转入口,只记 NOTE)
 *   E10 点笔记卡 → 笔记在编辑器里打开
 *   E11 重载窗口后再进会话:卡片还在(只靠历史的 toolEvents)
 *   E12 窄窗(手机宽 390):卡片不横向溢出
 *   拍图:每种卡浅色 / 深色各一张 + 总览 overview.png
 *
 * 用法(先在本检出 npm run build):
 *   node ../../../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="日程笔记卡" --eta=4 -- node scripts/chat-event-note-cards.check.cjs
 *   SHOT_DIR=<目录> 指定出图位置(缺省 shotDir('event-note-cards'))
 */
const fs = require('fs'), path = require('path')
const { launch, boot, enterSpace, shotDir, makeReporter, sleep } = require('./lib/uiux-electron.cjs')

const SID = 'event-note-demo'
const T = 1797580800000
const SESSION = { id: SID, title: '日程和笔记', summary: '', model_id: 'm1', archived: false, agent_config: null, projectless: true, created_at: '2026-12-18 09:00:00', updated_at: '2026-12-18 09:20:00' }
const CAL = '工作清单'
const columns = [{ id: 'name', name: '事项', type: 'text' }, { id: 'date', name: '日期', type: 'calendarDate' }, { id: 'done', name: '完成', type: 'checkbox' }]
const NOTE = 'Projects/Weekly plan.md'
const NOTE_BODY = '---\ntags: [plan]\n---\n<!-- a 1 -->\n# Weekly plan\n\n- [ ] **Kickoff** checklist for the [[Launch|launch]]\n> Keep the scope small\n\nOpen questions go at the end.\n'

const LONG = 'Quarterly planning workshop with the extended product and design group, including the follow-up retro'
const LONG_NOTE = 'Archive/Meetings/Quarterly planning workshop notes for the extended product and design group.md'
let n = 0
const call = (name, args) => ({ id: `c${++n}`, type: 'function', function: { name, arguments: JSON.stringify(args) }, ui_content_offset: 0 })
const msg = (id, i, text, calls) => ({
  id, role: 'model', timestamp: T + i * 60000, content: text,
  tool_calls: calls.map((c) => c.call),
  tool_results: calls.map((c) => ({ tool_call_id: c.call.id, name: c.call.function.name, content: c.result, isError: !!c.isError })),
})
const create = (title, start, end, rowId, extra = {}) => ({
  call: call('amadeus_create_event', { title, ...(start ? { start } : {}), ...(end ? { end } : {}), ...extra }),
  result: start
    ? `Created event "${title}" (${start}${end ? `/${end}` : ''}${extra.done ? ', done' : ''}) in "${CAL}". id=${rowId}`
    : `Created to-do "${title}" (no date) in "${CAL}"; it shows in the user's to-do list. id=${rowId}`,
})
const HIST = [
  { id: 'u1', role: 'user', timestamp: T, content: '帮我把下周的安排记一下。' },
  msg('a1', 1, '已加到日历。', [create('Design review', '2026-12-21T14:00', '2026-12-21T15:00', 'ev1')]),
  msg('a2', 2, '全天的也加好了。', [create('Team offsite', '2026-12-23', null, 'ev2')]),
  msg('a3', 3, '记成待办了，没排日期。', [create('Order new chairs', null, null, 'ev3')]),
  msg('a4', 4, '七件事都建好了。', Array.from({ length: 7 }, (_, i) => create(`Prep item ${i + 1}`, `2026-12-${22 + (i % 3)}T${String(9 + i).padStart(2, '0')}:00`, null, `ev4${i}`))),
  msg('a5', 5, '那条删掉了。', [create('Old sync', '2026-12-19T10:00', null, 'ev5'), { call: call('amadeus_delete_event', { calendar: CAL, eventId: 'ev5' }), result: `Deleted event ev5 from "${CAL}".` }]),
  msg('a6', 6, '笔记写好了。', [
    { call: call('amadeus_write_note', { path: 'Projects/Weekly plan', content: 'draft' }), result: `Saved note ${NOTE}.` },
    { call: call('amadeus_write_note', { path: NOTE, content: NOTE_BODY }), result: `Saved note ${NOTE}.` },
    { call: call('amadeus_write_note', { path: 'Other.md', content: 'x' }), result: 'Error: Read this note with amadeus_read_note before overwriting it.', isError: true },
    { call: call('amadeus_create_event', { title: 'Broken', start: 'tomorrow' }), result: 'Error: invalid start "tomorrow" (use YYYY-MM-DD or YYYY-MM-DDTHH:mm)', isError: true },
  ]),
  msg('a7', 7, '勾上了。', [{ call: call('amadeus_edit_event', { calendar: CAL, eventId: 'one', done: true }), result: `Updated event one in "${CAL}".` }]),
  // 老消息没有 ui_content_offset → 不分段,走卡片的兜底渲染;名字特意写长,窄窗里要省略不撑破
  msg('a8', 8, '长名字的也好了。', [create(LONG, '2026-12-24T09:00', '2026-12-24T09:30', 'ev8'), { call: call('amadeus_write_note', { path: LONG_NOTE, content: 'Short body line.' }), result: `Saved note ${LONG_NOTE}.` }].map((c) => { delete c.call.ui_content_offset; return c })),
]

async function main() {
  const out = shotDir('event-note-cards')
  const r = makeReporter()
  const ctx = await launch({
    tag: 'event-note-cards', fixtures: { agents: [], sessions: [SESSION] },
    beforeLaunch: ({ vault }) => {
      fs.writeFileSync(path.join(vault, 'Tasks.db'), JSON.stringify({ version: 1, name: CAL, columns, rows: [
        { id: 'one', cells: { name: 'Review the budget sheet', date: '2026-12-22T10:00/2026-12-22T11:00', done: true } },
        { id: 'ev1', cells: { name: 'Design review', date: '2026-12-21T14:00/2026-12-21T15:00' } },
      ] }))
      fs.mkdirSync(path.join(vault, 'Projects'), { recursive: true })
      fs.writeFileSync(path.join(vault, NOTE), NOTE_BODY)
    },
    stubOverride: ({ path: p, method }) => {
      if (p.endsWith('/agent/human/CALENDAR.db')) return { __code: 404, body: {} }
      return method === 'GET' && /^\/agent\/sessions\/[^/]+\/messages$/.test(p) ? { messages: HIST } : undefined
    },
  })
  const { win, app } = ctx
  const shots = []
  try {
    await boot(app, win, { space: 'tangu', width: 1440, height: 920 }); await enterSpace(win, 'tangu')
    const open = async () => {
      const row = win.locator(`.t2s-srow[data-sel-id="${SID}"]`).first(); await row.waitFor({ timeout: 20000 }); await row.click()
      await win.locator('#tocmsg-a8').waitFor({ timeout: 20000 })
      await win.evaluate(() => document.fonts.ready); await sleep(1200)
    }
    const look = (mode) => win.evaluate((mode) => { const el = document.documentElement; el.dataset.mode = mode; el.classList.toggle('dark', mode === 'dark') }, mode)
    const card = (mid, sel) => win.locator(`#tocmsg-${mid} ${sel}`).first()
    // 卡片滚到视口中间再读 / 拍:底部的输入框浮在消息上,贴边的卡会被它盖住;老消息在视口外不排版(innerText 为空)
    // 视口外的消息高度是估的,第一次滚过去后会重排:滚两次,等排版落定
    // 吸底跟随只认手势松开,程序滚动会被拽回底部:先用真滚轮往上翻一下,脱离吸底
    const unstick = async () => { await win.mouse.move(900, 400); await win.mouse.wheel(0, -1500); await sleep(500) }
    const center = async (loc) => { await unstick(); for (let i = 0; i < 2; i++) { await loc.evaluate((e) => e.scrollIntoView({ block: 'center' })).catch(() => {}); await sleep(500) } }
    const textOf = async (mid, sel) => {
      for (let i = 0; i < 4; i++) { await center(card(mid, sel)); const t = await card(mid, sel).innerText().catch(() => null); if (t) return t }
      return card(mid, sel).innerText().catch(() => null)
    }
    const shoot = async (name, loc) => { await center(loc); await win.mouse.move(2, 2); await sleep(300); const f = path.join(out, `${name}.png`); await loc.screenshot({ path: f }); shots.push(f) }
    await open()

    const e1 = await textOf('a1', '[data-event-card]')
    r.check('E1 带时间的日程:标题 / 14:00–15:00 / 日历名', !!e1 && e1.includes('Design review') && e1.includes('14:00–15:00') && e1.includes(CAL), JSON.stringify(e1))
    const e2 = await textOf('a2', '[data-event-card]')
    r.check('E2 全天', !!e2 && e2.includes('Team offsite') && e2.includes('全天'), JSON.stringify(e2))
    const e3 = await textOf('a3', '[data-event-card]')
    r.check('E3 无日期待办 =「待办 · 未排期」', !!e3 && e3.includes('Order new chairs') && e3.includes('待办 · 未排期') && await card('a3', '.amc-check').count() === 1, JSON.stringify(e3))
    const rows4 = () => win.locator('#tocmsg-a4 [data-event-card] [data-event-row]').count()
    const before = await rows4()
    const fold = await textOf('a4', '[data-event-fold]')
    r.check('E4 一条回复 7 条 = 一张卡,先 5 行 +「还有 2 条」', await win.locator('#tocmsg-a4 [data-event-card]').count() === 1 && before === 5 && fold === '还有 2 条', `rows=${before} fold=${fold}`)
    await shoot('multi-light-folded', card('a4', '[data-event-card]'))
    await card('a4', '[data-event-fold]').click(); await sleep(300)
    r.check('E4b 点开后 7 行', await rows4() === 7, String(await rows4()))
    const e5 = await win.evaluate(() => {
      const row = document.querySelector('#tocmsg-a5 [data-event-row="ev5"]')
      return row && { tag: row.tagName, deleted: row.getAttribute('data-event-deleted'), struck: !!row.querySelector('.amc-name.struck'), text: row.textContent, open: !!document.querySelector('#tocmsg-a5 [data-event-open]') }
    })
    r.check('E5 建了又删 = 删除线 +「已删除」,不能点、没有打开按钮', !!e5 && e5.tag === 'DIV' && e5.struck && e5.text.includes('Old sync') && e5.text.includes('已删除') && !e5.open, JSON.stringify(e5))
    const e6 = await win.evaluate(() => ({
      eventCards: document.querySelectorAll('#tocmsg-a6 [data-event-card]').length,
      noteCards: [...document.querySelectorAll('#tocmsg-a6 [data-note-card]')].map((x) => x.getAttribute('data-note-card')),
      toolText: [...document.querySelectorAll('#tocmsg-a6 .tool-group, #tocmsg-a6 [class*="tool-group"]')].map((x) => x.textContent).join(' ').slice(0, 300),
    }))
    r.check('E6 失败的写笔记 / 建日程不出卡,通用工具记录还在', e6.eventCards === 0 && e6.noteCards.length === 1 && e6.toolText.length > 0, JSON.stringify(e6))
    await sleep(800)
    const e7 = await win.evaluate(() => {
      const row = document.querySelector('#tocmsg-a7 [data-event-row="one"]')
      const dot = row?.querySelector('.amc-cal .amc-dot')
      return row && { text: row.textContent, checked: !!row.querySelector('.amc-check.on'), dot: dot ? getComputedStyle(dot).backgroundColor : null }
    })
    r.check('E7 只改勾选的行:按 id 从日历补上标题 / 时间 / 日历色,显示已勾', !!e7 && e7.text.includes('Review the budget sheet') && e7.text.includes('10:00–11:00') && e7.checked && !!e7.dot, JSON.stringify(e7))
    const e8 = await textOf('a6', '[data-note-card]')
    const e13 = await textOf('a8', '[data-event-card]')
    const e13n = await win.evaluate(() => ({ events: document.querySelectorAll('#tocmsg-a8 [data-event-card]').length, notes: document.querySelectorAll('#tocmsg-a8 [data-note-card]').length }))
    r.check('E13 没有分段偏移的老消息:兜底各出一张卡,不重复', e13n.events === 1 && e13n.notes === 1 && !!e13 && e13.includes('Quarterly planning'), JSON.stringify({ e13n, e13 }))
    r.check('E8 笔记卡:名字 / 文件夹 / 开头几行纯文字', !!e8 && e8.includes('Weekly plan') && e8.includes('Projects') && e8.includes('Kickoff checklist for the launch') && e8.includes('Keep the scope small') && e8.split('Weekly plan').length === 2 && !e8.includes('tags:') && !e8.includes('<!--'), JSON.stringify(e8))

    // 截图:浅色 / 深色
    for (const mode of ['light', 'dark']) {
      await look(mode); await sleep(400)
      await shoot(`timed-${mode}`, card('a1', '[data-event-card]'))
      await shoot(`allday-${mode}`, card('a2', '[data-event-card]'))
      await shoot(`undated-${mode}`, card('a3', '[data-event-card]'))
      await shoot(`multi-${mode}`, card('a4', '[data-event-card]'))
      await shoot(`deleted-${mode}`, card('a5', '[data-event-card]'))
      await shoot(`edited-${mode}`, card('a7', '[data-event-card]'))
      await shoot(`note-${mode}`, card('a6', '[data-note-card]'))
      await shoot(`message-${mode}`, win.locator('#tocmsg-a6').first())
    }
    await look('light')

    // E12 窄窗
    const minSize = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const m = w.getMinimumSize(); w.setMinimumSize(320, 480); w.setContentSize(390, 844); return m })
    await sleep(1500)
    // 判据:卡片不比它所在的消息列宽、卡里没有横向滚动(桌面外壳在 390 宽时自己会横向溢出,那不是卡的事,只记 NOTE)
    const e12 = await win.evaluate(() => [...document.querySelectorAll('[data-event-card], [data-note-card]')].filter((c) => c.getBoundingClientRect().width > 0)
      .map((c) => { const col = c.closest('[id^="tocmsg-"]').getBoundingClientRect(); const r = c.getBoundingClientRect(); return { over: c.scrollWidth - c.clientWidth, right: Math.round(r.right), colRight: Math.round(col.right), vw: window.innerWidth, docOver: document.documentElement.scrollWidth - window.innerWidth } }))
    r.check('E12 窄窗 390:卡片不超出消息列、卡内不横向滚动', e12.length > 0 && e12[0].vw <= 420 && e12.every((x) => x.over <= 1 && x.right <= x.colRight + 1), JSON.stringify(e12.slice(0, 4)))
    const e12b = await win.evaluate(() => [...document.querySelectorAll('#tocmsg-a8 .amc-name, #tocmsg-a8 .amc-note-name, #tocmsg-a8 [data-note-card] *')].filter((x) => x.children.length === 0 && /Quarterly planning/.test(x.textContent)).map((x) => ({ cls: x.className, sw: x.scrollWidth, cw: x.clientWidth, ov: getComputedStyle(x).textOverflow })))
    r.check('E12b 窄窗长名字省略号收住(日程名 + 笔记名)', e12b.length >= 2 && e12b.every((x) => x.cw > 0 && x.sw > x.cw && x.ov === 'ellipsis'), JSON.stringify(e12b))
    r.note('E12 外壳', `窗口内宽 ${e12[0]?.vw},消息列右缘 ${e12[0]?.colRight}(桌面外壳在这个宽度自身横向溢出)`)
    await center(card('a4', '[data-event-card]')); await win.mouse.move(2, 2); await sleep(300)
    { const f = path.join(out, 'narrow-light.png'); await win.screenshot({ path: f }); shots.push(f) }
    await app.evaluate(({ BrowserWindow }, m) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1440, 920); w.setMinimumSize(m[0], m[1]) }, minSize); await sleep(1200)

    // E9 在日历中查看
    await card('a1', '[data-event-open]').click()
    const calOk = await win.locator('.amx-cal').first().waitFor({ timeout: 20000 }).then(() => true, () => false)
    const active = await win.evaluate(() => document.querySelector('.rb-space[aria-pressed="true"], .rb-space.active, .rb-slot.active .rb-space')?.getAttribute('aria-label') ?? null)
    r.check('E9 「在日历中查看」→ 日历 Space 打开', calOk, `active=${active}`)
    const range = await win.evaluate(() => document.querySelector('.amx-cal')?.textContent?.slice(0, 120))
    r.note('E9 定位', `日历视图由日历插件画,宿主没有外部跳转入口:停在插件自己的日期。视图开头:${JSON.stringify(range)}`)
    const f9 = path.join(out, 'open-calendar.png'); await win.screenshot({ path: f9 }); shots.push(f9)

    // E10 点笔记卡
    await enterSpace(win, 'tangu'); await sleep(800)
    await open()
    await card('a6', '[data-note-open]').click()
    const noteOk = await win.locator('[contenteditable="true"]', { hasText: 'Keep the scope small' }).first().waitFor({ timeout: 20000 }).then(() => true, () => false)
    r.check('E10 点笔记卡 → 笔记在编辑器里打开', noteOk)
    const f10 = path.join(out, 'open-note.png'); await win.screenshot({ path: f10 }); shots.push(f10)

    // E11 重载
    await win.reload(); await win.waitForSelector('.dv-groupview', { timeout: 30000 }); await enterSpace(win, 'tangu'); await sleep(800)
    await open()
    const e11 = await win.evaluate(() => ({ events: document.querySelectorAll('[data-event-card]').length, notes: document.querySelectorAll('[data-note-card]').length }))
    r.check('E11 重载后卡片还在', e11.events === 7 && e11.notes === 2, JSON.stringify(e11))

    // 总览
    const html = `<html><body style="margin:0;padding:16px;background:#888;display:grid;grid-template-columns:repeat(2,560px);gap:12px;font:12px system-ui">${
      shots.filter((f) => /-(light|dark)\.png$/.test(f) && !/narrow/.test(f)).map((f) => `<figure style="margin:0"><img src="file://${f}" style="width:560px;display:block;background:#fff"><figcaption style="color:#fff">${path.basename(f)}</figcaption></figure>`).join('')}</body></html>`
    const ov = path.join(out, 'overview.html'); fs.writeFileSync(ov, html)
    await win.goto('file://' + ov); await sleep(800)
    await win.screenshot({ path: path.join(out, 'overview.png'), fullPage: true })
  } finally { await ctx.close() }
  console.log(`shots → ${out}`)
  process.exitCode = r.summary() ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
