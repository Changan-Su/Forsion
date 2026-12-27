// 空对话里站在输入卡上沿堆雪人的 Xyra(views/chat2/XyraSnowman)在真 Electron 里的位置与出没。
//   ① 多档窗宽 × 中英文 × 100% / 110% 缩放 × 有没有开场那一行:地面行贴着卡片上沿;小人画得到的地方(整轮动画的并集)
//      不压标题、副标题、项目胶囊、开场那一行,也不出对话列
//   ② 动画在走;不接指针、不进无障碍树;菜单弹层盖在它上面
//   ③ 输入框有字:堆完后陪站,不从头再来;清空后接着走
//   ④ 发送:跟标题一起淡出;没发出去且对话仍空着就淡回
//   ⑤ 减少动态效果:停在静止帧
//   ⑥ 对话里有消息:不出现;换成别的 Agent、群聊:空对话里照样在
//   ⑦ 窗口不在前台:停在当前帧,回来从那一帧接着走(一分钟没操作也停,在单测和 probe:footprint counts 里看)
// 台架窗口不拿焦点,前台由主进程发消息模拟(front):真实切换窗口时系统发不发、发给谁,这里验不到。
// 用法:npm run check:xyrasnowman(先 npx electron-vite build);SNOW_SHOTS=<目录> 时拍各场景的整窗截图
const fs = require('fs'), os = require('os'), path = require('path')
const U = require('./lib/uiux-electron.cjs')
const { sleep } = U
const SHOTS = process.env.SNOW_SHOTS
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })

let pass = 0, fail = 0
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `  | ${JSON.stringify(detail)}`}`) }

// 整轮动画画到过的格子,按行记左右端:碰撞按它判,不靠碰巧拍到的那一帧。单格飘雪不算
function inkRows() {
  const out = path.join(os.tmpdir(), `xyra-clock-${process.pid}.cjs`)
  require('esbuild').buildSync({ entryPoints: [path.join(U.ROOT, 'frontend/src/views/chat2/xyraSnowmanClock.ts')], bundle: true, format: 'cjs', platform: 'node', outfile: out, logLevel: 'error' })
  const { ART, paint } = require(out)
  fs.rmSync(out, { force: true })
  const seen = new Uint8Array(ART.W * ART.H), buf = new Uint8ClampedArray(ART.W * ART.H * 4)
  for (let frame = 0; frame < 384; frame++) { paint(buf, { frame, snow: 0 }, false); for (let i = 0; i < seen.length; i++) if (buf[i * 4 + 3]) seen[i]++ }
  const rows = []
  for (let y = 0; y < ART.H; y++) {
    const xs = [...Array(ART.W).keys()].filter((x) => seen[y * ART.W + x])
    if (xs.length > 1) rows.push([y, xs[0], xs[xs.length - 1] + 1])
  }
  return rows
}

const { hashes, HASH } = frameHashes()
/** 没有草稿时每一帧画面的指纹,下标 = 帧号。 */
function frameHashes() {
  const out = path.join(os.tmpdir(), `xyra-frames-${process.pid}.cjs`)
  require('esbuild').buildSync({ entryPoints: [path.join(U.ROOT, 'frontend/src/views/chat2/xyraSnowmanClock.ts')], bundle: true, format: 'cjs', platform: 'node', outfile: out, logLevel: 'error' })
  const { ART, paint } = require(out)
  fs.rmSync(out, { force: true })
  const HASH = `(d)=>{let h=2166136261;for(let i=0;i<d.length;i++)h=Math.imul(h^d[i],16777619);return h>>>0}`, hash = eval(HASH), buf = new Uint8ClampedArray(ART.W * ART.H * 4)
  return { HASH, hashes: Array.from({ length: ART.TL }, (_, f) => { paint(buf, { frame: f, snow: f }, false); return hash(buf) }) }
}
/** 记下眼前这块画布之后每次被画上的内容;log() 交回记录,并核对还是不是同一块、还在不在屏上。 */
const watchPuts = (win) => win.evaluate((HASH) => {
  const cv = [...document.querySelectorAll('.t2-xyra-snowman')].find((e) => e.offsetParent), hash = (0, eval)(HASH), P = CanvasRenderingContext2D.prototype
  window.__puts = { cv, log: [] }
  if (!P.__put) { P.__put = P.putImageData; P.putImageData = function (img, ...a) { if (this.canvas === window.__puts?.cv) window.__puts.log.push(hash(img.data)); return P.__put.call(this, img, ...a) } }
}, HASH)
const puts = (win) => win.evaluate(() => { const now = [...document.querySelectorAll('.t2-xyra-snowman')].filter((e) => e.offsetParent), p = window.__puts; return { same: !!p.cv && now.length === 1 && now[0] === p.cv, log: p.log.splice(0) } })

const measure = (win, rows) => win.evaluate((rows) => {
  const cv = [...document.querySelectorAll('.t2-xyra-snowman')].find((e) => e.offsetParent)
  if (!cv) return null
  const col = cv.closest('.t2-chat-col'), card = cv.closest('.t2c-card')
  const c = cv.getBoundingClientRect(), k = c.width / cv.width, cr = card.getBoundingClientRect(), co = col.getBoundingClientRect()
  const lines = (el) => { const r = document.createRange(); r.selectNodeContents(el); return [...r.getClientRects()].filter((b) => b.width > 1) }
  const things = []
  for (const [name, sel, text] of [['标题', '.t2-empty-title', 1], ['副标题', '.t2-empty-sub', 1], ['项目栏', '.newchat-projectbar .project-pill, .newchat-projectbar [data-self-opening], .newchat-projectbar button'], ['建议', '.t2-starter']])
    for (const el of col.querySelectorAll(sel)) if (el.offsetParent) for (const b of text ? lines(el) : [el.getBoundingClientRect()]) things.push([name, b])
  const hits = {}
  let gapX = 1e9
  for (const [name, b] of things) for (const [y, l, r] of rows) {
    const t = c.top + y * k
    if (t + k <= b.top || t >= b.bottom) continue
    const L = c.left + l * k, R = c.left + r * k
    gapX = Math.min(gapX, Math.max(L - b.right, b.left - R))
    if (L < b.right && R > b.left) hits[name] = Math.round(Math.max(hits[name] || 0, Math.min(R, b.right) - Math.max(L, b.left)))
  }
  const pills = [...col.querySelectorAll('.newchat-projectbar .project-pill')].filter((e) => e.offsetParent).map((e) => Math.round(e.getBoundingClientRect().width))
  // 胶囊里的字压到自己的图标、开场那一行折成几行
  const inside = [...col.querySelectorAll('.newchat-projectbar .capsule-pill')].filter((e) => e.offsetParent).every((e) => {
    const [ic, name, chev] = [...e.children].map((x) => x.getBoundingClientRect())
    return !chev || (name.left >= ic.right - 0.5 && name.right <= chev.left + 0.5)
  })
  const text = col.querySelector('.self-opening-text')
  const openLines = text ? new Set(lines(text).map((b) => Math.round(b.top))).size : 0
  return {
    inside, openLines, k: +k.toFixed(2), card: Math.round(card.clientWidth), col: Math.round(col.clientWidth), ground: +(c.top + 68 * k - cr.top).toFixed(2), hits, gapX: Math.round(gapX), pills,
    pad: parseFloat(getComputedStyle(col.querySelector('.newchat-projectbar-inner') || col).paddingRight), opening: !!col.querySelector('[data-self-opening]'), inCol: c.left + 18 * k >= co.left && c.left + 105 * k <= co.right && c.top + rows[0][0] * k >= co.top,
  }
}, rows)
const pixels = (win) => win.evaluate(() => {
  const cv = [...document.querySelectorAll('.t2-xyra-snowman')].find((e) => e.offsetParent)
  if (!cv) return null
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data
  let h = 2166136261
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619)
  return h >>> 0
})
const shown = (win) => win.evaluate(() => [...document.querySelectorAll('.t2-xyra-snowman')].filter((e) => e.offsetParent).length)
const opacity = (win) => win.evaluate(() => { const e = [...document.querySelectorAll('.t2-xyra-snowman')].find((x) => x.offsetParent); return e ? +getComputedStyle(e).opacity : null })

;(async () => {
  const rows = inkRows()
  let defaultSlug = 'xyra'
  let failHistory = false, historyFailed = 0
  const { app, win, stub, close } = await U.launch({
    tag: 'xyrasnowman',
    messages: [{ id: 'm1', role: 'user', content: '早', timestamp: 1 }, { id: 'm2', role: 'model', content: '早。', timestamp: 2 }],
    stubOverride: async ({ path: p, method }) => {
      if (method !== 'GET') return undefined
      if (p === '/agent/sessions/fx-group/messages') return { messages: [] }
      if (failHistory && p === '/agent/sessions/fx-p2/messages') { historyFailed++; return { __code: 500, body: { detail: 'history unavailable' } } }
      if (p === '/agent/agents-meta') return { defaultSlug, order: [] }
      if (p === '/agent/special/config') return { config: { muse: { enabled: false }, historian: { enabled: false } } }
      if (p.endsWith('/memory')) return { version: 'v1', content: 'x', tombstones: [], updatedAt: 1, entries: [{ id: 'm-bg', content: 'Prefers short answers.', source: { kind: 'dream' }, evidenceIds: [], createdAt: Date.UTC(2026, 8, 20), updatedAt: Date.UTC(2026, 8, 20) }] }
      if (/^\/agent\/agents\/[^/]+\/harness$/.test(p)) return { entries: [], journal: [], candidates: [], candidateItems: [] }
      return undefined
    },
  })
  const size = async (w, h) => { await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h]); await sleep(500) }
  const zoom = async (f) => { await app.evaluate(({ BrowserWindow }, f) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(f), f); await sleep(400) }
  const shot = async (n) => { if (SHOTS) await U.captureWindow(app, path.join(SHOTS, `${n}.png`)) }
  const newChat = async () => { await win.getByRole('button', { name: /^(新会话|新对话|New session|New chat)$/i }).first().click(); await sleep(900) }
  const front = (on) => app.evaluate(({ BrowserWindow }, on) => { const w = BrowserWindow.getAllWindows()[0]; w.isFocused = () => on; w.webContents.send(on ? 'window:focused' : 'window:blurred') }, on)
  const draft = () => win.locator('.composer-anchor .t2c-ta').first()
  const reload = async (set) => {
    await win.evaluate((s) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v) }, set)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await sleep(2000)
    await newChat()
  }
  try {
    await front(true)
    await U.boot(app, win, { space: 'tangu', width: 1400, height: 900 })
    // ①
    for (const lang of ['zh', 'en']) {
      await reload({ tangu_locale: lang, 'forsion.selfSeen': JSON.stringify({ xyra: Date.UTC(2026, 8, 1) }) })
      for (const z of [1, 1.1]) {
        await zoom(z)
        for (const w of [1720, 1400, 1240, 1160, 1100, 1040, 960, 860]) {
          await size(w, 900)
          const m = await measure(win, rows)
          const tag = `${lang} ${Math.round(z * 100)}% 窗宽 ${w}`
          console.log(`      ${tag}  ${JSON.stringify(m)}`)
          check(`① ${tag}:贴着卡片上沿,不压文字,不出列`, !!m && Math.abs(m.ground) <= 1.5 && !Object.keys(m.hits).length && m.inCol && m.inside && m.openLines <= 2, m)
          check(`① ${tag}:小人固定一格 1px,那一栏让出 136px`, !!m && m.k === 1 && m.pad === 136, m)
          if (w === 1400 || w === 860 || w === 1160) await shot(`${lang}-${Math.round(z * 100)}-${w}`)
        }
      }
      await zoom(1)
    }
    // 对话列比窗口能缩到的还窄(分屏):夹住视图
    await size(1720, 900)
    for (const cw of [700, 620, 560, 460, 380]) {
      await win.evaluate((cw) => { const v = [...document.querySelectorAll('.t2-chat-view')].find((e) => e.offsetParent); v.style.maxWidth = `${cw}px` }, cw)
      await sleep(400)
      const m = await measure(win, rows)
      console.log(`      en 对话列 ${cw}  ${JSON.stringify(m)}`)
      check(`① en 对话列 ${cw}:大小不变,不压文字`, !!m && m.k === 1 && m.col <= cw && m.col > cw - 40 && Math.abs(m.ground) <= 1.5 && !Object.keys(m.hits).length && m.inside && m.openLines <= 2, m)
      await shot(`en-col-${cw}`)
    }
    await reload({ tangu_locale: 'zh' })
    await size(1400, 640)
    { const m = await measure(win, rows); console.log(`      zh 矮窗 640  ${JSON.stringify(m)}`); check('① zh 矮窗 640:不压文字', !!m && !Object.keys(m.hits).length, m); await shot('zh-short-640') }
    await size(1400, 900)
    await win.evaluate(() => { document.documentElement.dataset.mode = 'dark'; document.documentElement.classList.add('dark') })
    await sleep(500); await shot('zh-dark')
    await win.evaluate(() => { document.documentElement.dataset.mode = 'light'; document.documentElement.classList.remove('dark') })

    // ②
    const a = await pixels(win); await sleep(700)
    check('② 动画在走', a !== null && a !== await pixels(win))
    await watchPuts(win); await sleep(500)
    const live = await puts(win)
    check('⑦ 在前台:一直在画(记录器有读数)', live.same && live.log.length > 2, { same: live.same, n: live.log.length })
    await front(false); await sleep(300); await puts(win)
    const p1 = await pixels(win); await sleep(1500)
    const held7 = await puts(win), p2 = await pixels(win)
    check('⑦ 不在前台:同一块画布,停着时一次都不画', held7.same && held7.log.length === 0 && p1 !== null && p1 === p2, { same: held7.same, n: held7.log.length })
    await front(true); await sleep(700)
    const back = await puts(win)
    const at = hashes.findIndex((h, f) => f > 1 && h === p1 && back.log.slice(0, 3).every((x, i) => x === hashes[(f + 1 + i) % hashes.length]))
    check('⑦ 回到前台:从停下的那一帧往下走', back.same && back.log.length >= 3 && at > 1, { same: back.same, n: back.log.length, at })
    const inert = await win.evaluate(() => {
      const e = [...document.querySelectorAll('.t2-xyra-snowman')].find((x) => x.offsetParent), b = e.getBoundingClientRect()
      return e.getAttribute('aria-hidden') === 'true' && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) !== e
    })
    check('② 不接指针、不进无障碍树', inert)
    await win.locator('.newchat-projectbar .project-selector:not(.runloc) > .project-pill').first().click(); await sleep(500); await shot('zh-menu-project')
    const above = await win.evaluate(() => {
      const z = (e) => { for (let n = e; n && !n.classList.contains('t2-chat-col'); n = n.parentElement) { const v = +getComputedStyle(n).zIndex; if (v) return v } return 0 }
      const cv = [...document.querySelectorAll('.t2-xyra-snowman')].find((e) => e.offsetParent), menu = document.querySelector('.project-menu')
      // 菜单默认不碰到她:挪一份到她身上,看那一点最上面是谁
      const b = cv.getBoundingClientRect(), m = menu.getBoundingClientRect(), old = menu.style.translate
      menu.style.translate = `${b.left + b.width / 2 - m.left - m.width / 2}px ${b.top + b.height / 2 - m.top - m.height / 2}px`
      cv.style.pointerEvents = 'auto'
      const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
      cv.style.pointerEvents = ''; menu.style.translate = old
      return { ok: menu.contains(top), top: top && top.className, z: [z(cv), z(menu)] }
    })
    check('② 菜单盖在她上面', above.ok, above)
    await win.keyboard.press('Escape'); await sleep(300)

    // ③ 有字时最多走到陪站那一段:330 帧 ×80ms ≈ 26s,给足再比两次都落在陪站段(只剩呼吸级的小动)
    await draft().fill('写到一半的话')
    await sleep(29_000)
    await shot('zh-draft-hold')
    await win.mouse.move(640, 300); await win.mouse.move(660, 300) // fill 不算操作,补一次,别让一分钟的空闲时限落进这一段
    await sleep(6000)
    await shot('zh-draft-hold-6s')
    const nose = () => win.evaluate(() => { // 雪人还立着:雪人中心一列的不透明格数
      const cv = [...document.querySelectorAll('.t2-xyra-snowman')].find((e) => e.offsetParent), d = cv.getContext('2d').getImageData(84, 30, 1, 36).data
      let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n
    })
    const held = await nose()
    check('③ 有字:堆完陪站,雪人一直在', held >= 24, held)
    await draft().fill('')
    let low = 99
    for (let i = 0; i < 30 && low > 12; i++) { await sleep(500); low = Math.min(low, await nose()) }
    check('③ 清空后接着走到下一轮', low <= 12, low)

    // ④
    stub.state.failRuns = true
    await draft().fill('这句发不出去')
    await win.keyboard.press('Enter')
    let min = 1
    for (let i = 0; i < 20; i++) { const o = await opacity(win); if (o === null) { min = 0; break } min = Math.min(min, o); await sleep(20) }
    check('④ 发送:淡出', min < 0.6, min)
    await sleep(1500)
    // 会话已经建好，那句话留成失败气泡，不再是空对话
    const after = await win.evaluate(() => { const c = [...document.querySelectorAll('.t2-chat-col')].find((e) => e.offsetParent); return { empty: !!c.querySelector(':scope > .t2-empty'), kept: c.textContent.includes('这句发不出去') } })
    check('④ 没发出去:留成失败气泡,小人不回来', !after.empty && after.kept && await shown(win) === 0, after)
    await shot('zh-send-failed')
    stub.state.failRuns = false

    // ⑤
    await win.emulateMedia({ reducedMotion: 'reduce' })
    await newChat(); await sleep(400)
    const s1 = await pixels(win); await sleep(1200)
    check('⑤ 减少动态效果:停在静止帧', s1 !== null && s1 === await pixels(win))
    await shot('zh-reduced')
    await win.emulateMedia({ reducedMotion: 'no-preference' })

    // ⑥
    await win.getByText('Probe session one').first().click(); await sleep(1200)
    check('⑥ 有消息的对话里没有', await shown(win) === 0)
    await newChat()
    check('⑥ 回到新对话又在', await shown(win) === 1)
    // 列表里带着最后一句话、消息却读不回来:不是没聊过,不出场
    stub.state.sessions = stub.state.sessions.map((x) => x.id === 'fx-p2' ? { ...x, last_line: { text: '上回说到这里', at: Date.now() } } : x)
    failHistory = true
    await reload({})
    await win.getByText('Probe session two').first().click(); await sleep(1500)
    const unread = await win.evaluate(() => [...document.querySelectorAll('.t2-chat-col')].find((e) => e.offsetParent)?.querySelectorAll('.t2-row').length ?? -1)
    check('⑥ 历史读失败的旧对话:不当成空对话', historyFailed > 0 && await shown(win) === 0, { historyFailed, unread })
    await shot('zh-history-failed')
    failHistory = false
    defaultSlug = 'orbit-one'
    await reload({})
    const other = await win.evaluate(() => ({ empty: [...document.querySelectorAll('.t2-empty-title')].some((e) => e.offsetParent), perch: !!document.querySelector('.newchat-projectbar[data-perch]') }))
    const om = await measure(win, rows)
    check('⑥ 换成别的 Agent:空对话里照样在,项目栏让位,不压文字', await shown(win) === 1 && other.empty && other.perch && !!om && !Object.keys(om.hits).length, { ...other, m: om })
    await shot('zh-other-agent')
    // 建好还没聊过的群聊:没有项目栏,小人直接站在输入卡上
    stub.state.sessions = [{ ...stub.state.sessions.find((x) => x.id === 'fx-p2'), id: 'fx-group', title: 'Probe group', last_line: undefined, agent_config: { groupChat: true, groupAgents: ['xyra', 'orbit-one'] } }, ...stub.state.sessions]
    await reload({})
    await win.getByText('Probe group').first().click(); await sleep(1500)
    const gm = await measure(win, rows)
    check('⑥ 空的群聊里也在,贴着卡片,不压文字', await shown(win) === 1 && !!gm && Math.abs(gm.ground) <= 1.5 && !Object.keys(gm.hits).length, gm)
    await shot('zh-group')
  } catch (e) { fail++; console.error(e); await shot('error').catch(() => {}) } finally { await close() }
  console.log(`\n${pass} 过 / ${fail} 败`)
  process.exit(fail ? 1 : 0)
})()
