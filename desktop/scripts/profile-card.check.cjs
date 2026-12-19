/**
 * check:profilecard — Chat 头像资料卡(views/chat2/ProfileCard.tsx,方案 docs/ToBeImproved/聊天头像资料卡方案_2026-11-27 选 B)。
 * 真 Electron(out/)+ 桩引擎 + 隔离 home,110% 缩放(同用户 dev)。夹具:一条群聊(Xyra + Research),Xyra 带头像图,Research 只有首字母。
 *
 * 钉的是:
 *  1. 助手头像 / 名字条、你自己的头像 / 名字条都是入口(role=button,aria-expanded 跟着卡);
 *  2. 卡贴着头像开(助手在左往右开、你自己在右往左开,顶边对齐头像上 4px),内容摘自名册(名字、@id、五行、记忆条数现取);
 *  3. 「@ 它」把 `@Xyra ` 插进这个对话的输入框、卡收起;Esc / 点别处 / 再点同一个头像都收;
 *  4. 你自己的卡出「关于我」;关了「聊天头像」时名字条开卡、卡在名字条下面;
 *  5. 对话滚动时卡跟着头像走(不一滚就收);
 *  6. 「资料」开 agent-peek 浮动面板(主窗 Space / 标签不动,里面是完整资料),面板里「在 Agents 中打开」回主窗的整页资料、未保存草稿随人带过去,
 *     面板里「发消息」交主窗开私聊(--only=peek 单跑)。
 * 用法:npm run check:profilecard(先 npx electron-vite build;SHOT_DIR 指定截图目录)
 */
const path = require('path')
const U = require('./lib/uiux-electron.cjs')
const { sleep } = U

const SHOTS = U.shotDir('profilecard')
const base = { archived: false, model_id: 'm1', created_at: '2026-11-27 09:00:00', updated_at: '2026-11-27 11:40:00', projectless: true, project_path: null, project_name: null, summary: '' }
const group = { ...base, id: 'pc-group', title: 'Interview notes', agent_config: { groupChat: true, groupAgents: ['xyra', 'research'], execMode: 'host', agentSlug: 'xyra' } }
const agentRow = (slug, name, description, extra = {}) => ({ slug, name, description, tools: [], model: '', thinkingLevel: '', maxIterations: null, approvalMode: '', systemPrompt: '', soul: '', createdBy: 'user', libraryDir: `/tmp/pc-lib/${slug}/Library`, ...extra })
const agents = [
  agentRow('xyra', 'Xyra', 'Everyday assistant', { avatar: 'avatar.png', enabledSkillIds: ['local:writing', 'local:web', 'local:pdf'], thinkingLevel: 'medium', cloudSync: true }),
  agentRow('research', 'Research', 'Checks sources'),
]
const long = Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1}: a long enough line so the transcript can scroll a bit.`).join('\n\n')
const messages = [
  { id: 'u1', session_id: group.id, role: 'user', content: 'Sort this week\'s six interviews into three findings.', timestamp: 1 },
  { id: 'a1', session_id: group.id, role: 'model', agent_slug: 'xyra', content: `Sure. I will ask Research to group the quotes.\n\n${long}`, timestamp: 2 },
  { id: 'a2', session_id: group.id, role: 'model', agent_slug: 'research', content: 'Quotes are grouped into four themes.', timestamp: 3 },
]
// 1×1 的 PNG 当 Xyra 的头像(只要是张图)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

;(async () => {
  const rep = U.makeReporter()
  const { app, win, close } = await U.launch({
    tag: 'profilecard',
    fixtures: { agents, sessions: [group] },
    messages,
    stubOverride: ({ path: p }) => {
      // 面板里「发消息」→ 主窗开和 Xyra 的私聊
      if (p === '/agent/solo/agent/xyra/open') return { session: { ...base, id: 'pc-solo-xyra', title: 'Xyra', agent_config: { soloAgentSlug: 'xyra', agentSlug: 'xyra', execMode: 'host' } }, created: true }
      if (p === '/agent/agents/xyra/avatar') return { __buffer: PNG, contentType: 'image/png' }
      if (/^\/agent\/agents\/[^/]+\/avatar$/.test(p)) return { __code: 404, body: { error: 'none' } }
      // 协作说明(资料面板 › 协作):空的一份,peek 用例在这页里点「我」的资料
      const hm = /^\/agent\/agents\/([^/]+)\/human$/.exec(p)
      if (hm) return { scope: { kind: 'agent', slug: hm[1] }, path: `/tmp/pc-lib/${hm[1]}/HUMAN.md`, content: '', version: 'v1', exists: false, history: [], maxLength: 8000 }
      // 「我」资料页(human/ 文件夹):peek 用例从面板跳过去
      // 「我」页上画像的整理 / 搬家 / 溢出等子路由:桩引擎没有,回 404(各卡按「没开」收起);不回会拿到空对象,卡读 items 直接崩
      if (/^\/agent\/human\/[^/?]+\/./.test(p)) return { __code: 404, body: { error: 'none' } }
      const hf = /^\/agent\/human\/([^/?]+)$/.exec(p)
      if (hf) return { scope: { kind: 'human', file: decodeURIComponent(hf[1]) }, path: `/tmp/pc-lib/human/${decodeURIComponent(hf[1])}`, content: '', version: 'v1', exists: false, history: [], maxLength: 8000 }
      if (p === '/agent/agents/xyra/memory') return { version: 'v1', content: '', updatedAt: 1, tombstones: [], entries: [1, 2, 3].map((n) => ({ id: `m${n}`, content: `fact ${n}`, source: { kind: 'manual' }, evidenceIds: [], createdAt: n, updatedAt: n })) }
      return undefined
    },
  })
  const cardBox = () => win.evaluate(() => { const c = document.querySelector('.pc-card'); if (!c) return null; const r = c.getBoundingClientRect(); const cs = getComputedStyle(c); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, text: c.textContent, hidden: c.hasAttribute('data-anchor-hidden'), opacity: +cs.opacity, pe: cs.pointerEvents } })
  // 真看得见、点得到:DOM 里有卡不算数(头一版锚点被头像自己的 overflow 裁掉,卡一直透明、点穿到正文)
  const shown = (c) => !!c && !c.hidden && c.opacity > 0.9 && c.pe !== 'none'
  // 页面缩放走 webContents.setZoomFactor,Playwright 的 boundingBox 与 getBoundingClientRect 口径未必一致:位置一律在页内量
  const rectOf = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height } })
  const avatarOf = (name) => win.locator('.t2-asst').filter({ has: win.locator('.t2-name', { hasText: new RegExp(`^${name}`, 'i') }) }).first().locator('.t2-avatar')
  const waitGone = async () => { for (let i = 0; i < 30; i++) { if (!(await win.locator('.pc-card').count())) return true; await sleep(100) } return false }
  // 「资料」→ Floating Panel(agent-peek):主窗的 Space 和激活标签不动;面板里「在 Agents 中打开」→ 主窗落在 Xyra 的资料页、面板收起。
  // 单跑:npm run check:profilecard -- --only=peek
  const peekCase = async () => {
    const xa = avatarOf('Xyra')
    const mainState = () => win.evaluate(() => ({
      space: localStorage.getItem('forsion_tangu_active_space'),
      tabs: [...document.querySelectorAll('.dv-active-tab')].map((el) => el.textContent.trim()).join('|'),
      fullProfile: document.querySelectorAll('[data-agent-profile]:not(.compact)').length,
    }))
    const floatingWins = () => app.windows().filter((page) => page.url().includes('window=floating'))
    const panelGone = async () => {
      for (let i = 0; i < 40; i++) {
        const open = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.webContents.getURL().includes('window=floating')))
        if (!open) return true
        await sleep(150)
      }
      return false
    }
    // 点某人的头像 → 卡上「资料」(只跑这一项时对话刚载完还会贴底滚一次,把头像和跟着它的卡带出可见区:点前再滚回来)
    const clickProfile = async (av) => {
      await av.scrollIntoViewIfNeeded()
      await av.click(); await win.waitForSelector('.pc-card [data-act="profile"]')
      await sleep(700) // 液滴流完,卡才接得住点击
      await av.scrollIntoViewIfNeeded(); await sleep(500)
      await win.locator('.pc-card [data-act="profile"]').click()
    }
    const mainErrors = [] // 主窗报错(「我」没落下时打出来)
    win.on('console', (m) => { if (m.type() === 'error') mainErrors.push(m.text().slice(0, 800)) })
    win.on('pageerror', (e) => mainErrors.push(String(e && e.stack || e).slice(0, 800)))
    const before = await mainState()
    await clickProfile(xa)
    let panel
    for (let i = 0; i < 80 && !panel; i++) { panel = floatingWins()[0]; if (!panel) await sleep(150) }
    const shown = panel ? await panel.waitForSelector('[data-agent-peek="xyra"] [data-agent-profile="xyra"]:not(.compact)', { timeout: 20000 }).then(() => true, () => false) : false
    const acts = panel && shown ? await panel.evaluate(() => ({ msg: document.querySelectorAll('[data-agent-peek] header [data-act="message"]').length, full: document.querySelectorAll('[data-agent-peek] header [data-act="peek-open-full"]').length,
      names: document.querySelectorAll('[data-agent-peek] .agent-character-name').length, portraits: document.querySelectorAll('[data-agent-peek] .agent-portrait').length, roster: document.querySelectorAll('[data-agent-peek] .agents-roster').length })) : null
    rep.check('「资料」开出 agent-peek 浮动面板,里面是 Xyra 的完整资料(带「发消息」和「在 Agents 中打开」)', shown && acts && acts.msg === 1 && acts.full === 1 && acts.names === 1 && acts.portraits <= 1 && acts.roster === 0, `${panel ? panel.url().slice(0, 80) : '没有 floating 窗口'} ${JSON.stringify(acts)}`)
    await sleep(500)
    const after = await mainState()
    rep.check('开面板后主窗 Space、激活标签都没变,也没开整页资料', after.space === before.space && after.tabs === before.tabs && after.fullProfile === 0, JSON.stringify({ before, after }))
    if (panel) await panel.screenshot({ path: path.join(SHOTS, 'peek-panel.png') }).catch(() => {})
    // 主窗聊天 + 面板同屏:两扇窗各自 capturePage,按屏幕坐标拼成一张(不截真屏幕、不动鼠标);PEEK_SCREEN=<文件路径> 时才拼
    if (panel && process.env.PEEK_SCREEN) {
      const shots = await app.evaluate(async ({ BrowserWindow }) => Promise.all(BrowserWindow.getAllWindows().filter((w) => w.isVisible()).map(async (w) => ({
        floating: w.webContents.getURL().includes('window=floating'), b: w.getBounds(), png: (await w.capturePage()).toDataURL(),
      }))))
      const ordered = [...shots.filter((x) => !x.floating), ...shots.filter((x) => x.floating)]
      const url = await win.evaluate(async (list) => {
        const x0 = Math.min(...list.map((x) => x.b.x)), y0 = Math.min(...list.map((x) => x.b.y))
        const W = Math.max(...list.map((x) => x.b.x + x.b.width)) - x0, H = Math.max(...list.map((x) => x.b.y + x.b.height)) - y0
        const c = document.createElement('canvas'); c.width = W; c.height = H
        const g = c.getContext('2d'); g.fillStyle = '#777'; g.fillRect(0, 0, W, H)
        for (const x of list) { const img = new Image(); img.src = x.png; await img.decode(); g.drawImage(img, x.b.x - x0, x.b.y - y0, x.b.width, x.b.height) }
        return c.toDataURL('image/png')
      }, ordered)
      require('fs').writeFileSync(process.env.PEEK_SCREEN, Buffer.from(url.split(',')[1], 'base64'))
    }
    if (!panel) return

    // 先开着 A(Xyra)的面板再点 B(Research)的「资料」:还是这一扇窗,里面换成 B(看面板里的内容,不看窗口 key)
    await win.bringToFront().catch(() => {})
    await clickProfile(avatarOf('Research'))
    const swapped = await panel.waitForSelector('[data-agent-peek="research"] [data-agent-profile="research"]:not(.compact)', { timeout: 15000 }).then(() => true, () => false)
    const visibleFloating = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible() && w.webContents.getURL().includes('window=floating')).length)
    rep.check('开着 Xyra 的面板再点 Research 的「资料」:同一扇窗换成 Research', swapped && visibleFloating === 1 && (await panel.locator('[data-agent-peek="xyra"]').count()) === 0, `swapped=${swapped} floatingWindows=${visibleFloating}`)

    // 面板里改了简介没保存就点「在 Agents 中打开」→ 主窗落在 Research 的整页资料,草稿跟过去(同 Agents 页名册换人:不拦不丢),面板收起
    const DRAFT = 'Draft from the floating panel'
    await panel.locator('[data-agent-peek="research"] .agent-character-desc').fill(DRAFT)
    await panel.locator('[data-act="peek-open-full"]').click()
    const landed = await win.waitForSelector('[data-agent-profile="research"]:not(.compact)', { timeout: 8000 }).then(() => true, () => false)
    rep.check('面板里「在 Agents 中打开」→ 主窗落在 Research 的 agent-profile', landed)
    const carried = landed ? await win.evaluate(() => ({ desc: document.querySelector('[data-agent-profile="research"] .agent-character-desc')?.value, dirty: !!document.querySelector('[data-agent-profile="research"] .agent-profile-save.is-dirty') })) : null
    rep.check('面板里没保存的简介跟到主窗(底栏「未保存」)', !!carried && carried.desc === DRAFT && carried.dirty, JSON.stringify(carried))
    rep.check('跳完整页后面板收起', await panelGone())

    // 再开 Xyra 的面板,点面板里会跳走的入口
    await win.bringToFront().catch(() => {})
    await U.openTanguChats(win)
    await win.locator('.t2s-srow, .t2o-row').filter({ hasText: 'Interview notes' }).first().click()
    await win.waitForSelector('.t2-asst', { timeout: 15000 }); await sleep(800)
    await clickProfile(avatarOf('Xyra'))
    // 收起的面板可能是藏起来复用,也可能关掉重建:按内容找那扇窗
    let found
    for (let i = 0; i < 100 && !found; i++) {
      for (const page of floatingWins()) if (!page.isClosed() && await page.locator('[data-agent-peek="xyra"] [data-agent-profile="xyra"]:not(.compact)').count().catch(() => 0)) found = page
      if (!found) await sleep(150)
    }
    if (!found) throw new Error('重开 Xyra 的面板没出来')
    panel = found

    // 面板里会跳走的入口(协作说明 › 「我」的资料):主窗去了,面板收起;卫星窗没写共享的 active-space 键
    // 别的窗口写 localStorage 时本窗收到 storage 事件(自己写的不发):主窗记下谁动了 active-space 键 —— 记到的只可能是卫星窗
    await win.evaluate(() => {
      const w = window
      w.__peekForeignWrites = []
      window.addEventListener('storage', (e) => { if (e.key) w.__peekForeignWrites.push(e.key) })
    })
    await panel.locator('[data-agent-peek="xyra"] [role="tab"][id$="-human"]').click()
    await sleep(800)
    await panel.locator('[data-act="open-me"]').click({ timeout: 15000 })
    const meLanded = await win.waitForSelector('[data-human-profile]', { timeout: 15000 }).then(() => true, () => false)
    if (!meLanded) { await U.captureWindow(app, path.join(SHOTS, 'peek-me-miss.png')); console.log('主窗报错:', JSON.stringify(mainErrors.slice(-6))); console.log('主窗没落在「我」:', JSON.stringify(await win.evaluate(() => [...document.querySelectorAll('details, pre')].map((e) => e.textContent.slice(0, 600))))) }
    await sleep(500)
    const writes = await win.evaluate(() => window.__peekForeignWrites)
    rep.check('面板里点「我」的资料 → 主窗打开「我」,卫星窗没写 active-space 键', meLanded && !writes.includes('forsion_tangu_active_space'), JSON.stringify({ meLanded, writes }))
    rep.check('跳去「我」之后面板收起', await panelGone())

    // 面板头部「发消息」→ 主窗开和 Xyra 的私聊,面板收起
    await win.bringToFront().catch(() => {})
    await U.openTanguChats(win)
    await win.locator('.t2s-srow, .t2o-row').filter({ hasText: 'Interview notes' }).first().click()
    await win.waitForSelector('.t2-asst', { timeout: 15000 }); await sleep(800)
    await clickProfile(avatarOf('Xyra'))
    found = undefined
    for (let i = 0; i < 100 && !found; i++) {
      for (const page of floatingWins()) if (!page.isClosed() && await page.locator('[data-agent-peek="xyra"] [data-agent-profile="xyra"]:not(.compact)').count().catch(() => 0)) found = page
      if (!found) await sleep(150)
    }
    if (!found) throw new Error('第三次开 Xyra 的面板没出来')
    await found.locator('[data-agent-peek="xyra"] header [data-act="message"]').click()
    let solo = false
    for (let i = 0; i < 60 && !solo; i++) { solo = await win.evaluate(() => [...document.querySelectorAll('.t2-chat-view[data-session-id="pc-solo-xyra"]')].some((el) => el.getClientRects().length > 0)).catch(() => false); if (!solo) await sleep(150) }
    rep.check('面板里「发消息」→ 主窗开和 Xyra 的私聊', solo)
    rep.check('发消息之后面板收起', await panelGone())
  }
  const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7)
  try {
    await U.boot(app, win, { space: 'tangu', width: 1280, height: 820 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.1))
    await sleep(600)
    await win.locator('.t2s-srow, .t2o-row').filter({ hasText: 'Interview notes' }).first().click()
    await win.waitForSelector('.t2-asst', { timeout: 15000 })
    await sleep(1200)
    if (ONLY === 'peek') { await peekCase(); await close(); console.log('截图 →', SHOTS); process.exit(rep.summary() ? 1 : 0) }

    // 1. 入口
    const entries = await win.evaluate(() => ({
      asst: document.querySelectorAll('.t2-asst > .t2-avatar[data-profile][role="button"]').length,
      names: document.querySelectorAll('.t2-name-hit[data-profile]').length,
      user: document.querySelectorAll('.t2-user-avatar[data-profile]').length + document.querySelectorAll('.t2-username[data-profile]').length,
    }))
    rep.check('助手头像 / 名字条、你的头像 / 名字条都是入口', entries.asst === 2 && entries.names === 2 && entries.user === 2, JSON.stringify(entries))

    // 2. Xyra 的卡:位置 + 内容
    const xa = avatarOf('Xyra')
    await xa.scrollIntoViewIfNeeded()
    await xa.click()
    await win.waitForSelector('.pc-card', { timeout: 3000 })
    await sleep(700) // 液滴流完
    const av = await rectOf(xa)
    const c1 = await cardBox()
    rep.check('卡看得见、点得到', shown(c1), c1 && `hidden=${c1.hidden} opacity=${c1.opacity} pointer-events=${c1.pe}`)
    rep.check('卡在头像右边开', !!c1 && c1.left >= av.x + av.width && c1.left - (av.x + av.width) < 20, c1 && `card.left=${c1.left.toFixed(1)} avatar.right=${(av.x + av.width).toFixed(1)}`)
    rep.check('卡顶对齐头像上方一点', !!c1 && Math.abs(c1.top - (av.y - 4)) < 3, c1 && `card.top=${c1.top.toFixed(1)} avatar.top=${av.y.toFixed(1)}`)
    rep.check('头像 aria-expanded=true', (await xa.getAttribute('aria-expanded')) === 'true')
    const rows = await win.evaluate(() => [...document.querySelectorAll('.pc-card .pc-row')].map((r) => r.getAttribute('data-row')))
    rep.check('五行齐(简介 / 模型 / 技能 / 记忆 / 来源)', JSON.stringify(rows) === JSON.stringify(['about', 'model', 'skills', 'memory', 'source']), JSON.stringify(rows))
    rep.check('名字 + @id + 记忆条数(现取)', /Xyra/.test(c1.text) && /@xyra/.test(c1.text) && /3 条|Own · 3/.test(c1.text), c1.text.slice(0, 160))
    const acts = await win.evaluate(() => [...document.querySelectorAll('.pc-card .pc-acts button')].map((b) => b.getAttribute('data-act')))
    rep.check('动作:私聊 / @ 它 / 资料', JSON.stringify(acts) === JSON.stringify(['dm', 'at', 'profile']), JSON.stringify(acts))
    await win.screenshot({ path: path.join(SHOTS, 'agent-light.png') })

    // 5. 滚动跟随:往回滚一小段(头像往下挪、仍在可见区)→ 卡跟着挪、照样看得见;滚到头像出框 → 卡淡出但不收;滚回来 → 卡回来
    const top0 = await win.evaluate(() => document.querySelector('.t2-stream')?.scrollTop ?? 0)
    const dy = top0 >= 40 ? -40 : 40
    await win.evaluate((d) => { const s = document.querySelector('.t2-stream'); if (s) s.scrollTop += d }, dy)
    await sleep(400)
    const av2 = await rectOf(xa)
    const c2 = await cardBox()
    rep.check('对话滚动时卡跟着头像走、照样看得见', shown(c2) && Math.abs((c2.top - c1.top) - (av2.y - av.y)) < 3 && Math.abs(av2.y - av.y) > 20, c2 && `Δcard=${(c2.top - c1.top).toFixed(1)} Δavatar=${(av2.y - av.y).toFixed(1)} hidden=${c2.hidden}`)
    await win.evaluate(() => { const s = document.querySelector('.t2-stream'); if (s) s.scrollTop = s.scrollHeight })
    await sleep(400)
    const c2b = await cardBox()
    const avOut = await rectOf(xa)
    rep.check('头像滚出可见区:卡淡出、不收', !!c2b && c2b.hidden, c2b ? `hidden=${c2b.hidden} avatar.top=${avOut.y.toFixed(1)}` : '卡没了')
    await win.evaluate((t) => { const s = document.querySelector('.t2-stream'); if (s) s.scrollTop = t }, top0)
    await sleep(400)
    rep.check('滚回来卡又出现', shown(await cardBox()))

    // 3a. 再点同一个头像 = 收
    await xa.click()
    rep.check('再点同一个头像收起', await waitGone())

    // 3b. @ 它 → 输入框
    await xa.click()
    await win.waitForSelector('.pc-card [data-act="at"]', { timeout: 3000 })
    await win.locator('.pc-card [data-act="at"]').click()
    await sleep(500)
    const draft = await win.evaluate(() => document.querySelector('[data-mention-target] textarea')?.value || '')
    rep.check('「@ 它」把 @Xyra 插进输入框', /@Xyra /.test(draft), JSON.stringify(draft))
    rep.check('「@ 它」之后卡收起', await waitGone())

    // 3c. Research(只有首字母)+ Esc 收
    const ra = avatarOf('Research')
    await ra.click()
    await win.waitForSelector('.pc-card', { timeout: 3000 })
    await sleep(500)
    const c3 = await cardBox()
    rep.check('Research 的卡看得见', shown(c3))
    rep.check('Research 的卡', /Research/.test(c3.text) && /@research/.test(c3.text), c3.text.slice(0, 120))
    await win.keyboard.press('Escape')
    rep.check('Esc 收起', await waitGone())

    // 3d. 键盘:头像上按 Enter 开卡、焦点进卡;Esc 收卡、焦点回头像
    await ra.focus()
    await win.keyboard.press('Enter')
    await win.waitForSelector('.pc-card', { timeout: 3000 })
    await sleep(300)
    rep.check('键盘 Enter 开卡、焦点进卡', await win.evaluate(() => !!document.querySelector('.pc-card')?.contains(document.activeElement)))
    await win.keyboard.press('Escape')
    await waitGone()
    rep.check('Esc 收卡后焦点回到头像', await ra.evaluate((el) => document.activeElement === el))

    // 4a. 你自己的卡:往左开,有「关于我」
    const ua = win.locator('.t2-user-avatar').first()
    await ua.click()
    await win.waitForSelector('.pc-card', { timeout: 3000 })
    await sleep(600)
    const ub = await rectOf(ua)
    const c4 = await cardBox()
    rep.check('你自己的卡看得见', shown(c4))
    rep.check('你自己的卡在头像左边开', c4.right <= ub.x + 0.5 && ub.x - c4.right < 20, `card.right=${c4.right.toFixed(1)} avatar.left=${ub.x.toFixed(1)}`)
    rep.check('你自己的卡有「关于我」', (await win.locator('.pc-card [data-act="about-me"]').count()) === 1)
    await win.screenshot({ path: path.join(SHOTS, 'me-light.png') })
    // 点别处收
    // 点对话区左侧空白(顶上那条是窗口拖拽区,Electron 不把指针事件发给页面,点那里收不了卡 —— 和别的菜单一样)
    const sh = await rectOf(win.locator('.t2-stream'))
    await win.locator('.t2-stream').click({ position: { x: 12, y: Math.round(sh.height / 2) } })
    rep.check('点别处收起', await waitGone())

    // 「账号」:经 forsion:account-activate 事件交给左下角 AccountCard,开出现有账号面板(Tangu 不直引宿主的 accountChip)
    await ua.click()
    await win.waitForSelector('.pc-card [data-act="account"]', { timeout: 3000 })
    await win.locator('.pc-card [data-act="account"]').click()
    const accountOpened = await win.waitForSelector('.account-pop', { timeout: 4000 }).then(() => true, () => false)
    rep.check('「账号」打开现有账号面板', accountOpened && (await waitGone()))
    // 走查发现:锚在顶上的头像时账号菜单原来一律往上开、高度按上方空间算 → 被压成几十 px、各行叠在一起
    await sleep(500)
    const pop = await win.evaluate(() => { const p = document.querySelector('.account-pop'); if (!p) return null; const r = p.getBoundingClientRect(); const rows = [...p.querySelectorAll('button')].map((b) => b.getBoundingClientRect()); return { top: r.top, bottom: r.bottom, h: r.height, rowsOut: rows.filter((q) => q.height && (q.bottom > r.bottom + 1 || q.top < r.top - 1)).length } })
    const ub2 = await rectOf(ua)
    rep.check('账号菜单从头像往下开、没被压扁', !!pop && pop.top >= ub2.y + ub2.height - 1 && pop.rowsOut === 0 && pop.h > 80, JSON.stringify(pop))
    await win.keyboard.press('Escape')
    await sleep(500)

    // 深色一张
    await win.evaluate(() => { document.documentElement.setAttribute('data-mode', 'dark'); document.documentElement.classList.add('dark') })
    await xa.click(); await win.waitForSelector('.pc-card'); await sleep(700)
    await win.screenshot({ path: path.join(SHOTS, 'agent-dark.png') })
    await win.keyboard.press('Escape'); await waitGone()
    await win.evaluate(() => { document.documentElement.removeAttribute('data-mode'); document.documentElement.classList.remove('dark') })

    // 4b. 关了「聊天头像」:名字条开卡,卡在名字条下面
    await win.evaluate(() => { localStorage.setItem('forsion_chat_avatars', '0'); document.documentElement.dataset.chatAvatars = 'off' })
    await sleep(300)
    const nameHit = win.locator('.t2-asst .t2-name-hit').first()
    await nameHit.click()
    await win.waitForSelector('.pc-card', { timeout: 3000 })
    await sleep(600)
    const nb = await rectOf(nameHit)
    const c5 = await cardBox()
    rep.check('名字条开的卡看得见', shown(c5))
    rep.check('关头像时名字条开卡、卡在名字条下面', c5.top >= nb.y + nb.height && c5.top - (nb.y + nb.height) < 12 && Math.abs(c5.left - nb.x) < 3, `card=(${c5.left.toFixed(1)},${c5.top.toFixed(1)}) name.bottom=${(nb.y + nb.height).toFixed(1)} name.left=${nb.x.toFixed(1)}`)
    await win.screenshot({ path: path.join(SHOTS, 'avatars-off.png') })
    await win.keyboard.press('Escape'); await waitGone()
    await win.evaluate(() => { localStorage.removeItem('forsion_chat_avatars'); delete document.documentElement.dataset.chatAvatars })

    // 6. 手机:触屏窄屏 → 贴底抽屉(phoneSheet() 在卡挂载时判:matchMedia 触屏 + innerWidth < 600)。
    //    窗口有最小宽度,setContentSize 收不到 600 以下:用设备模拟给 390 宽(同方案出图 shoot.cjs),再只把触屏那条 media query 判真
    await app.evaluate(({ BrowserWindow }) => { const wc = BrowserWindow.getAllWindows()[0].webContents; wc.setZoomFactor(1); wc.enableDeviceEmulation({ screenPosition: 'mobile', screenSize: { width: 390, height: 780 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: { width: 390, height: 780 }, scale: 1 }) })
    await win.evaluate(() => {
      const orig = window.matchMedia.bind(window)
      window.__pcMM = orig
      window.matchMedia = (q) => (q.includes('pointer: coarse') ? { matches: true, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } } : orig(q))
    })
    await sleep(800)
    const phoneHit = (await xa.isVisible()) ? xa : win.locator('.t2-asst .t2-name-hit').first()
    await phoneHit.click()
    const sheetUp = await win.waitForSelector('.pc-sheet-scrim .pc-card--sheet', { timeout: 3000 }).then(() => true, () => false)
    await sleep(600)
    const sheet = await win.evaluate(() => {
      const c = document.querySelector('.pc-card--sheet'); if (!c) return null
      const r = c.getBoundingClientRect(), a = c.querySelector('.pc-acts')?.getBoundingClientRect()
      return { top: Math.round(r.top), bottom: r.bottom, h: innerHeight, left: r.left, right: r.right, w: innerWidth, innerW: innerWidth, clientH: c.clientHeight, scrollH: c.scrollHeight, actsBottom: a ? Math.round(a.bottom) : null, acts: c.querySelectorAll('.pc-acts button').length }
    })
    rep.check('手机宽度:贴底抽屉、左右铺满、底边贴窗口底', sheetUp && !!sheet && sheet.innerW < 600 && Math.abs(sheet.bottom - sheet.h) < 2 && sheet.left < 2 && Math.abs(sheet.right - sheet.w) < 2, JSON.stringify(sheet))
    rep.check('抽屉内容整张露出(动作行在抽屉里、不用滚)', !!sheet && sheet.scrollH <= sheet.clientH + 1 && sheet.actsBottom !== null && sheet.actsBottom <= sheet.bottom + 1 && sheet.acts === 3, sheet && `clientH=${sheet.clientH} scrollH=${sheet.scrollH} actsBottom=${sheet.actsBottom} acts=${sheet.acts}`)
    // 设备模拟下 Playwright 的截图按它自己的视口裁,会把抽屉底部裁掉;从窗口直接抓
    await U.captureWindow(app, path.join(SHOTS, 'phone-sheet.png'))
    await win.locator('.pc-sheet-scrim').click({ position: { x: 20, y: 20 } })
    rep.check('点抽屉外的遮罩收起', await waitGone())
    await win.evaluate(() => { window.matchMedia = window.__pcMM; delete window.__pcMM })
    await app.evaluate(({ BrowserWindow }) => { const wc = BrowserWindow.getAllWindows()[0].webContents; wc.disableDeviceEmulation(); wc.setZoomFactor(1.1) })
    await sleep(800)

    // 6b. 走查发现:名字条在窗口底部时,只夹不翻会把卡推上来盖住刚点的名字条 → 名字条那种放不下就翻到上面
    await win.evaluate(() => { const s = document.querySelector('.t2-stream'); if (s) s.scrollTop = s.scrollHeight })
    await sleep(500)
    const rName = win.locator('.t2-asst .t2-name-hit').nth(1)
    await rName.click()
    await win.waitForSelector('.pc-card', { timeout: 3000 })
    await sleep(500)
    const rn = await rectOf(rName)
    const c6 = await cardBox()
    rep.check('窗口底部的名字条:卡翻到上面、不盖住名字条', shown(c6) && c6.bottom <= rn.y + 1, c6 && `card.bottom=${c6.bottom.toFixed(1)} name.top=${rn.y.toFixed(1)}`)
    await win.keyboard.press('Escape'); await waitGone()

    // 7. 那条消息没了(重绘 / 删除)→ 卡收掉,不透明地挂着
    await ra.click()
    await win.waitForSelector('.pc-card', { timeout: 3000 })
    await sleep(400)
    await ra.evaluate((el) => el.closest('.t2-asst')?.remove())
    rep.check('那条消息没了,卡跟着收', await waitGone())

    await peekCase()
  } catch (e) {
    console.error(e)
    rep.check('脚本跑完', false, String(e && e.message || e))
  } finally {
    await close()
  }
  console.log('截图 →', SHOTS)
  process.exit(rep.summary() ? 1 : 0)
})()
