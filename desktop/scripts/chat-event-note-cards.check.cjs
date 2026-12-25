/**
 * 聊天里的日程 / 待办卡与笔记卡(views/chat2/AmadeusCards + amadeusCardPlan)—— 真 Electron × 桩引擎 × 隔离 home。
 * 会话历史里灌好 amadeus_create_event / edit_event / delete_event / write_note 的调用和回执(与引擎回执同形),
 * 临时笔记库里放一张日历表(Tasks.db)和一篇笔记;卡片全是产品代码按 toolEvents 画的。
 *
 *   E1 带时间的日程:一张卡,标题 / 「HH:MM–HH:MM」/ 日历名
 *   E2 全天;E3 无日期待办 =「待办 · 未排期」
 *   E4 一条回复建 7 条 = 一张卡,先露 5 行 +「还有 2 条」,点开 7 行
 *   E5 建了又删 = 删除线 +「已删除」,这一行不能点
 *   E6 失败 / 没回执 id / 挂起 / 被打断 / 回执 id 对不上的调用:逐个保留工具行,且都不出卡
 *   E7 只改了勾选的行(这条消息里没建过):按日历 + id 去日历里补上标题、日期,色点 = 这本日历的色(#6d8fd6)
 *   E8 笔记卡:笔记名、文件夹、去掉 frontmatter / 标记后的开头几行;同一路径写两次只一张
 *   E9 「在日历中查看」→ 活动 Space 是日历
 *   E9b 定位(给了 CALENDAR_PLUGIN_DIR = 接打开目标的日历插件构建时):日历跳到那天、那条(Tasks.db::ev1)被选中;
 *       没给就用随包的日历插件,只记 NOTE(随包旧版不接目标 = 只切 Space,这也是宿主对旧插件的退路)
 *   E10 点笔记卡 → 活动编辑器的路径就是这篇(库里另有一篇同名同正文的放在别的文件夹)
 *   E10b 认不出写进哪座库的会话(会话配置里没有固定在当前库):笔记卡照画,不画打开
 *   E11 重载窗口后再进会话:每条消息的每张卡(按卡片身份)和行数与重载前一致
 *   E14 流式:一条回复里先建 7 条,展开后第 8 条到来,卡片仍是展开的、只有一张
 *   E12 窄窗(手机宽 390):卡片不横向溢出
 *   拍图:每种卡浅色 / 深色各一张 + 总览 overview.png
 *
 * 用法(先在本检出 npm run build):
 *   node ../../../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="日程笔记卡" --eta=4 -- node scripts/chat-event-note-cards.check.cjs
 *   SHOT_DIR=<目录> 指定出图位置(缺省 shotDir('event-note-cards'))
 */
const fs = require('fs'), path = require('path')
const CAL_PLUGIN = process.env.CALENDAR_PLUGIN_DIR && path.resolve(process.env.CALENDAR_PLUGIN_DIR)
const { launch, boot, enterSpace, shotDir, makeReporter, sleep } = require('./lib/uiux-electron.cjs')

const SID = 'event-note-demo'
const T = 1797580800000
const SID2 = 'event-note-unpinned'
const SESSION = { id: SID, title: '日程和笔记', summary: '', model_id: 'm1', archived: false, agent_config: null, projectless: true, created_at: '2026-12-18 09:00:00', updated_at: '2026-12-18 09:20:00' }
const SESSION2 = { ...SESSION, id: SID2, title: '没固定库的会话', updated_at: '2026-12-18 09:10:00' }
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
  tool_results: calls.map((c) => ({ tool_call_id: c.call.id, name: c.call.function.name, content: c.result, isError: !!c.isError, ...(c.res || {}) })),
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
    { call: call('amadeus_create_event', { title: 'No id event', start: '2026-12-20' }), result: `Created event "No id event" (2026-12-20) in "${CAL}".` },
    { call: call('amadeus_create_event', { title: 'Parked event', start: '2026-12-20' }), result: `Created event "Parked event" (2026-12-20) in "${CAL}". id=evP`, res: { parked: true } },
    { call: call('amadeus_create_event', { title: 'Cut event', start: '2026-12-20' }), result: '', res: { inflight: { state: 'started', sideEffect: 'write' } } },
    { call: call('amadeus_delete_event', { calendar: CAL, eventId: 'one' }), result: `Deleted event other from "${CAL}".` },
  ]),
  msg('a7', 7, '勾上了。', [{ call: call('amadeus_edit_event', { calendar: CAL, eventId: 'one', done: true }), result: `Updated event one in "${CAL}".` }]),
  // 老消息没有 ui_content_offset → 不分段,走卡片的兜底渲染;名字特意写长,窄窗里要省略不撑破
  msg('a8', 8, '长名字的也好了。', [create(LONG, '2026-12-24T09:00', '2026-12-24T09:30', 'ev8'), { call: call('amadeus_write_note', { path: LONG_NOTE, content: 'Short body line.' }), result: `Saved note ${LONG_NOTE}.` }].map((c) => { delete c.call.ui_content_offset; return c })),
]

async function main() {
  const out = shotDir('event-note-cards')
  const r = makeReporter()
  let vaultDir = null
  const ctx = await launch({
    tag: 'event-note-cards', fixtures: { agents: [], sessions: [SESSION, SESSION2] },
    beforeLaunch: ({ vault, projectDir, home }) => {
      vaultDir = vault
      if (CAL_PLUGIN) {
        // 接打开目标的日历插件构建:装进临时家目录,版本号抬高,随包那份(更旧)不会把它换掉(同 home-widgets.check)
        const dest = path.join(home, 'plugins', 'forsion-calendar')
        for (const f of ['manifest.json', 'main.js', 'spaces', 'widgets']) fs.cpSync(path.join(CAL_PLUGIN, f), path.join(dest, f), { recursive: true })
        const m = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8'))
        fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify({ ...m, version: '99.0.0' }, null, 2))
      }
      // SID:引擎存的会话配置里固定在这座库(跑过的 run 记下的笔记库根);SID2:本机项目会话,配置里没有笔记库根 ——
      // 打开历史时界面会把当前库并进本地配置,卡片不能拿那份当身份
      SESSION.agent_config = { execMode: 'host', approvalMode: 'auto-edit', extraRoots: [vault], amadeusExtraRoots: [vault] }
      Object.assign(SESSION2, { projectless: false, project_path: projectDir, agent_config: { execMode: 'host', approvalMode: 'auto-edit', cwd: projectDir } })
      // 同名同正文的另一篇:E10 要靠活动编辑器的路径分辨,不能靠全窗口找正文
      fs.mkdirSync(path.join(vault, 'Archive'), { recursive: true })
      fs.writeFileSync(path.join(vault, 'Archive', 'Weekly plan.md'), NOTE_BODY)
      fs.writeFileSync(path.join(vault, 'Tasks.db'), JSON.stringify({ version: 1, name: CAL, columns, rows: [
        { id: 'one', cells: { name: 'Review the budget sheet', date: '2026-12-22T10:00/2026-12-22T11:00', done: true } },
        { id: 'ev1', cells: { name: 'Design review', date: '2026-12-21T14:00/2026-12-21T15:00' } },
      ] }))
      fs.mkdirSync(path.join(vault, 'Projects'), { recursive: true })
      fs.writeFileSync(path.join(vault, NOTE), NOTE_BODY)
    },
    stubOverride: ({ path: p, method }) => {
      if (p.endsWith('/agent/human/CALENDAR.db')) return { __code: 404, body: {} }
      // SID 固定在这座库(和发消息时并进的笔记库根同形);SID2 没有,认不出写进哪座库
      if (method === 'GET' && p === `/agent/sessions/${SID}/config`) return { agent_config: { execMode: 'host', approvalMode: 'auto-edit', extraRoots: [vaultDir], amadeusExtraRoots: [vaultDir] } }
      if (method === 'GET' && p === `/agent/sessions/${SID2}/config`) return { agent_config: SESSION2.agent_config }
      return method === 'GET' && /^\/agent\/sessions\/[^/]+\/messages$/.test(p) ? { messages: HIST } : undefined
    },
  })
  const { win, app } = ctx
  const shots = []
  try {
    await boot(app, win, { space: 'tangu', width: 1440, height: 920 }); await enterSpace(win, 'tangu')
    const open = async (sid = SID) => {
      const row = win.locator(`.t2s-srow[data-sel-id="${sid}"]`).first(); await row.waitFor({ timeout: 20000 }); await row.click()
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
    // E6 逐个:展开 a6 的工具组,每个失败 / 无 id / 挂起 / 被打断 / id 对不上的调用都还有一行,且这条消息里没有日程卡
    await center(card('a6', '.tool-group'))
    for (let i = 0; i < 4; i++) {
      const closed = win.locator('#tocmsg-a6 .tool-group-head[aria-expanded="false"]')
      if (!await closed.count()) break
      await closed.first().click(); await sleep(250)
    }
    const e6 = await win.evaluate(() => ({
      eventCards: document.querySelectorAll('#tocmsg-a6 [data-event-card]').length,
      noteCards: [...document.querySelectorAll('#tocmsg-a6 [data-note-card]')].map((x) => x.getAttribute('data-note-card')),
      rows: [...document.querySelectorAll('#tocmsg-a6 .tool-row')].map((x) => ({ text: (x.querySelector('.tool-row-copy')?.textContent || '').trim().slice(0, 80), inflight: x.getAttribute('data-inflight') })),
    }))
    const rowHas = (re) => e6.rows.some((x) => re.test(x.text))
    r.check('E6a 失败的写笔记不出卡,工具行在', e6.noteCards.length === 1 && rowHas(/Other/), JSON.stringify(e6.noteCards))
    r.check('E6b 失败 / 无回执 id / 挂起 / 被打断 / 回执 id 对不上的日程调用:一个都不出卡', e6.eventCards === 0, String(e6.eventCards))
    r.check('E6c 每个调用一行(3 写笔记 + 4 建日程 + 1 删日程 = 8 行),被打断的那行标了 inflight', e6.rows.length === 8 && e6.rows.filter((x) => x.inflight).length === 1, JSON.stringify(e6.rows))
    await sleep(800)
    const e7 = await win.evaluate(() => {
      const row = document.querySelector('#tocmsg-a7 [data-event-row="one"]')
      const dot = row?.querySelector('.amc-cal .amc-dot')
      return row && { text: row.textContent, checked: !!row.querySelector('.amc-check.on'), dot: dot ? getComputedStyle(dot).backgroundColor : null }
    })
    // Tasks.db 是这座库里唯一的日历,没配过色 = 调色板第一色 #6d8fd6
    r.check('E7 只改勾选的行:按日历 + id 补上标题 / 时间,色点 = rgb(109, 143, 214),显示已勾', !!e7 && e7.text.includes('Review the budget sheet') && e7.text.includes('10:00–11:00') && e7.checked && e7.dot === 'rgb(109, 143, 214)', JSON.stringify(e7))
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
    const e9 = await win.evaluate(() => ({ stored: localStorage.getItem('forsion_tangu_active_space'), ribbon: !!document.querySelector('.rb [data-space-id="calendar"][aria-current="page"]') }))
    r.check('E9 「在日历中查看」→ 活动 Space 是日历', calOk && e9.stored === 'calendar' && e9.ribbon, JSON.stringify(e9))
    if (CAL_PLUGIN) {
      // Design review = 2026-12-21 14:00,日历要跳到那天并选中 Tasks.db::ev1(数据异步到,等一会儿)
      let e9b = null
      for (let i = 0; i < 40; i++) {
        e9b = await win.evaluate(() => {
          // 看得见 = 落在日历视口里(横向 / 纵向滚到别处的不算)
          const box = document.querySelector('.amx-cal')?.getBoundingClientRect()
          const sel = [...document.querySelectorAll('.amx-cal [data-key].selected')].map((e) => {
            const r = e.getBoundingClientRect()
            const rect = (b) => b && [b.left, b.top, b.right, b.bottom].map(Math.round)
            return { key: e.getAttribute('data-key'), text: e.textContent, vis: !!box && r.height > 0 && r.left >= box.left - 1 && r.right <= box.right + 1 && r.top < box.bottom && r.bottom > box.top, at: rect(r), box: rect(box) }
          })
          return { sel }
        })
        if (e9b.sel.length && e9b.sel[0].vis) break // 横向跳日子是平滑滚动:等它落定
        await sleep(250)
      }
      r.check('E9b 定位:跳到那天、选中 Design review(Tasks.db::ev1),在视图里看得见', e9b.sel.length === 1 && /(^|\/)Tasks\.db::ev1$/.test(e9b.sel[0].key) && e9b.sel[0].text.includes('Design review') && e9b.sel[0].vis, JSON.stringify(e9b))
    } else {
      const range = await win.evaluate(() => document.querySelector('.amx-cal')?.textContent?.slice(0, 120))
      r.note('E9 定位', `没给 CALENDAR_PLUGIN_DIR:随包日历插件不接打开目标,只切 Space。视图开头:${JSON.stringify(range)}`)
    }
    const f9 = path.join(out, 'open-calendar.png'); await win.screenshot({ path: f9 }); shots.push(f9)

    // E10 点笔记卡
    await enterSpace(win, 'tangu'); await sleep(800)
    await open()
    await card('a6', '[data-note-open]').click()
    const visiblePaths = () => win.evaluate(() => [...document.querySelectorAll('[data-unified-path]')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 }).map((e) => e.getAttribute('data-unified-path')))
    const noteOk = await win.waitForFunction((p) => [...document.querySelectorAll('[data-unified-path]')].some((e) => e.getAttribute('data-unified-path') === p && e.getBoundingClientRect().width > 0), NOTE, { timeout: 20000 }).then(() => true, () => false)
    const shown = await visiblePaths()
    r.check('E10 点笔记卡 → 活动编辑器的路径 = Projects/Weekly plan.md(不是同名同正文的 Archive 那篇)', noteOk && shown.length > 0 && shown.every((p) => p === NOTE), JSON.stringify(shown))
    const f10 = path.join(out, 'open-note.png'); await win.screenshot({ path: f10 }); shots.push(f10)

    // E10b 没固定在当前库的会话:笔记卡照画,不画打开
    await enterSpace(win, 'tangu'); await sleep(800)
    await open(SID2)
    // 否定断言前先等:打开按钮若会出现,配置落地后几百毫秒内就该出现
    const e10bLate = await win.waitForSelector('[data-note-open]', { timeout: 3000 }).then(() => true, () => false)
    const e10b = await win.evaluate(() => ({ notes: document.querySelectorAll('#tocmsg-a6 [data-note-card]').length, open: document.querySelectorAll('[data-note-open]').length }))
    r.check('E10b 认不出写进哪座库的会话:笔记卡在,没有打开', !e10bLate && e10b.notes === 1 && e10b.open === 0, JSON.stringify(e10b))

    // E11 重载:按消息 + 卡片身份 + 行数对比
    await open()
    const cardsByMsg = () => win.evaluate(() => Object.fromEntries([...document.querySelectorAll('[id^="tocmsg-"]')].map((m) => [m.id,
      [...m.querySelectorAll('[data-card-key]')].map((c) => `${c.getAttribute('data-card-key')}#${c.getAttribute('data-event-card') ?? 'note'}`)]).filter(([, v]) => v.length)))
    const beforeReload = await cardsByMsg()
    await win.reload(); await win.waitForSelector('.dv-groupview', { timeout: 30000 }); await enterSpace(win, 'tangu'); await sleep(800)
    await open()
    const afterReload = await cardsByMsg()
    const keysOf = (o) => Object.values(o).flat()
    r.check('E11 重载后每条消息的卡(身份 + 行数)与重载前一致,无重复', JSON.stringify(afterReload) === JSON.stringify(beforeReload) && Object.keys(beforeReload).length === 8 && new Set(keysOf(afterReload)).size === keysOf(afterReload).length, JSON.stringify({ beforeReload, afterReload }))

    // E14 流式:先 7 条,展开后第 8 条到来仍展开、只一张卡
    const live = (i, delay = 0) => [
      { type: 'tool_call', delay, payload: { id: `live${i}`, name: 'amadeus_create_event', arguments: JSON.stringify({ title: `Live item ${i}`, start: `2026-12-2${i % 5}T1${i}:00` }) } },
      { type: 'tool_result', payload: { id: `live${i}`, result: `Created event "Live item ${i}" (2026-12-2${i % 5}T1${i}:00) in "${CAL}". id=lv${i}`, elapsedMs: 2 } },
    ]
    ctx.stub.script([
      { type: 'token', payload: { delta: '我来建。\n\n' } },
      ...[1, 2, 3, 4, 5, 6, 7].flatMap((i) => live(i)),
      ...live(8, 5000),
      { type: 'token', delay: 4000, payload: { delta: '\n\nLIVE_DONE' } },
    ])
    const ta = win.locator('.t2c-ta').first()
    await ta.fill('再建几条'); await ta.press('Enter')
    const liveCard = win.locator('.t2-asst[data-streaming] [data-event-card]')
    const seven = await win.waitForFunction(() => document.querySelector('.t2-asst[data-streaming] [data-event-card]')?.getAttribute('data-event-card') === '7', null, { timeout: 15000 }).then(() => true, () => false)
    await win.locator('.t2-asst[data-streaming] [data-event-fold]').first().click()
    const opened = await liveCard.first().locator('[data-event-row]').count()
    const eight = await win.waitForFunction(() => document.querySelector('.t2-asst[data-streaming] [data-event-card]')?.getAttribute('data-event-card') === '8', null, { timeout: 15000 }).then(() => true, () => false)
    const e14 = await win.evaluate(() => { const m = document.querySelector('.t2-asst[data-streaming]'); return m && { cards: m.querySelectorAll('[data-event-card]').length, rows: m.querySelectorAll('[data-event-card] [data-event-row]').length, fold: m.querySelector('[data-event-fold]')?.textContent } })
    r.check('E14 流式:展开后新调用到来仍展开(8 行全露、按钮是「收起」),只有一张卡', seven && opened === 7 && eight && !!e14 && e14.cards === 1 && e14.rows === 8 && e14.fold === '收起', JSON.stringify({ seven, opened, eight, e14 }))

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
