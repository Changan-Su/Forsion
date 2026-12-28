/**
 * 思考档位 Ultra(对标 Codex Ultra:max + 主动并行派子代理)的真 Electron 台架:真组件 / store × 可编剧假引擎。
 * 钉的是单测够不着的接线与观感:
 *   U1 本机 work 会话:滑杆最后一格是 Ultra;U2 sandbox 会话:没有这一格(Ultra 入口只给 host 会话,云端 / chat 都是 sandbox)
 *   U3 拖到 Ultra 先弹确认框(09-27 用户要求:说清 token 代价、推荐「完全放行」、「以后不再显示」):
 *      U3e Esc 取消 → 一个 PATCH 都没发、模型菜单还开着;U3f 再拖、勾「同时切到完全放行」确认 → PATCH 审批档 full-auto 与
 *      { thinkingLevel:'max', ultra:true },菜单原地切进 Ultra(皮 + 冲击波放一次)
 *   U4 关掉菜单再开:冲击波不再放(只在「刚切进来」那一下);U4b 切进来 0.1s 内就关菜单(动画没放完)再开也不重播
 *   U5 发一句 → run 的 agent_config 带 ultra:true + max + full-auto(引擎就靠这几个键)
 *   U6 显式改回「深」→ PATCH 把 ultra 删掉(null),药丸回普通皮
 *   U7 斜杠菜单点 `/think ultra` 同样先弹确认(U10 焦点留在确认框里,不被下一帧的输入框回焦抢走);
 *      勾「以后不再显示」确认 → 切回 Ultra;U8 之后再开不弹、直接生效
 *   U9 审批档已是「完全放行」时确认框不再推荐 / 不给那个勾选项(借 U7 那一轮验)
 *   U11–U13 Ultra 下上下文窗口拉满(进度环分母 / 上限行立刻跟着变,切回 Max 复原)
 *   U14 胶囊流星只在 agent 运行时出现:开跑渐快、结束渐慢,停稳后暂停
 * 截图落 ULTRA_SHOT_DIR(缺省 /tmp/ultra-effort-shots):药丸 + 展开的滑杆,自己看。
 *
 * 需先 npm run build。用法:npm run check:ultra
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
const SHOTS = process.env.ULTRA_SHOT_DIR || path.join(os.tmpdir(), 'ultra-effort-shots')
const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

const session = (id, title, extra) => ({
  id, title, summary: '', model_id: 'm1', archived: false, emoji: null, agent_config: null,
  created_at: '2026-09-27 09:00:00', updated_at: `2026-09-27 09:0${id === 'local' ? 5 : 1}:00`, ...extra,
})

async function openSession(win, title) {
  const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: title }).first()
  try {
    await row.waitFor({ timeout: 15_000 })
  } catch (e) {
    // 找不到行时留证据:截图 + 当前可见的行文本(会话列表按项目分组 / 侧栏筛选都可能把它藏起来)
    await win.screenshot({ path: path.join(SHOTS, `debug-${title}.png`) }).catch(() => {})
    const rows = await win.locator('.t2s-srow, .t2o-row').allTextContents().catch(() => [])
    console.error(`找不到会话行「${title}」,可见行:${JSON.stringify(rows.slice(0, 20))}`)
    throw e
  }
  await row.click()
  await win.waitForTimeout(1200)
}
async function openPill(win) {
  const btn = win.locator('.t2c-row .model-pill-btn').first()
  if (!(await btn.getAttribute('aria-expanded').catch(() => null) === 'true')) await btn.click()
  await win.waitForTimeout(500)
}
async function closePill(win) {
  await win.keyboard.press('Escape')
  await win.waitForTimeout(400)
}
const lastPatch = (stub, sid) => [...stub.seen.configs].reverse().find((c) => c.sessionId === sid && c.method === 'PATCH')?.config

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) {
    console.error('缺 out/main/main.js —— 先跑 npm run build')
    process.exit(1)
  }
  fs.mkdirSync(SHOTS, { recursive: true })
  const stub = await startStubEngine({
    sessions: [
      session('local', '本机会话', { project_path: '/tmp/demo', project_name: 'demo' }),
      // 隔离实例没登录,云端会话不进侧栏;用「列在本机项目下、存值却是 sandbox」的会话钉同一条门控(isHost)。
      session('sandbox', '沙箱会话', { project_path: '/tmp/sandboxdemo', project_name: 'sandboxdemo' }),
    ],
    sessionConfigs: { sandbox: { execMode: 'sandbox' } },
    // 1M 模型、缺省封在 272k(同真引擎 /agent/models 的形状):U11–U13 看 Ultra 下窗口拉满
    models: [{ id: 'm1', name: 'Stub 模型', provider: 'stub', contextWindow: 272_000, contextWindowSource: 'family', maxContextWindow: 1_000_000, thinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'] }],
    modelsMeta: { contextWindowCap: 272_000, modelOverridesWritable: true, ultraUncapped: true },
  })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-ultra-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
  })

  try {
    const win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 30_000 })
    await win.waitForTimeout(2500)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await win.waitForTimeout(1200)
    // 启动落在主页 Space(输入框目标是云端项目,本来就没有 Ultra 格)—— 切到 Tangu Space 才有会话列表。
    await win.locator('[data-ribbon-id="space:tangu"], [data-id="space:tangu"]').first().click()
    await win.waitForTimeout(1500)

    // ── U2(先跑负对照):sandbox 会话没有 Ultra 格
    await openSession(win, '沙箱会话')
    await openPill(win)
    const sandboxMax = await win.locator('.cm-effort-input').first().getAttribute('max').catch(() => null)
    check('U2 sandbox 会话:滑杆只有五档(max=4),没有 Ultra 格', sandboxMax === '4', `max=${sandboxMax}`)
    await closePill(win)

    // ── U1 / U3:本机会话拖到 Ultra
    await openSession(win, '本机会话')
    await openPill(win)
    const input = win.locator('.cm-effort-input').first()
    const localMax = await input.getAttribute('max').catch(() => null)
    check('U1 本机 work 会话:滑杆第 6 格是 Ultra(max=5)', localMax === '5', `max=${localMax}`)
    const dialog = win.locator('[data-ultra-confirm] .dialog')
    const patchesBefore = stub.seen.configs.filter((c) => c.sessionId === 'local').length
    await input.focus()
    await win.keyboard.press('End')
    await win.waitForTimeout(300)
    const askShown = await dialog.count().catch(() => 0)
    const offer = await win.locator('[data-ultra-full-access]').count().catch(() => 0)
    await win.screenshot({ path: path.join(SHOTS, 'ultra-confirm.png') })
    await win.keyboard.press('Escape')
    await win.waitForTimeout(300)
    const afterEsc = {
      dialog: await dialog.count().catch(() => 0),
      menuOpen: await win.locator('.cm-effort').count().catch(() => 0),
      patches: stub.seen.configs.filter((c) => c.sessionId === 'local').length - patchesBefore,
      value: await win.locator('.cm-effort-input').first().inputValue().catch(() => null),
      // 焦点还给打开它的滑杆(键盘用户接着用方向键)
      focusBack: await win.evaluate(() => !!document.activeElement?.classList.contains('cm-effort-input')),
    }
    check('U3e 拖到 Ultra 先弹确认框(带「推荐完全放行」勾选项);Esc 取消 → 不发 PATCH、滑杆没动、模型菜单还开着',
      askShown === 1 && offer === 1 && afterEsc.dialog === 0 && afterEsc.menuOpen === 1 && afterEsc.patches === 0 && afterEsc.value !== '5' && afterEsc.focusBack,
      JSON.stringify({ askShown, offer, ...afterEsc }))
    await win.locator('.cm-effort-input').first().focus()
    await win.keyboard.press('End')
    await win.waitForTimeout(300)
    await win.locator('[data-ultra-full-access] input').check()
    await win.locator('[data-ultra-confirm] .dialog-btn[data-primary]').click()
    await win.waitForTimeout(120)
    const burstSeen = await win.locator('.cm-effort-burst').count().catch(() => 0)
    const approvalPatch = stub.seen.configs.find((c) => c.sessionId === 'local' && c.method === 'PATCH' && c.config?.approvalMode === 'full-auto')
    check('U3f 勾「同时切到完全放行」确认 → PATCH 审批档 full-auto', !!approvalPatch, JSON.stringify(approvalPatch?.config))
    await win.waitForTimeout(900)
    const ui = await win.evaluate(() => ({
      effort: document.querySelector('.cm-effort')?.className || '',
      value: document.querySelector('.cm-effort-value')?.textContent || '',
      pill: document.querySelector('.t2c-row .model-pill-btn')?.className || '',
      note: document.querySelector('.cm-effort-note')?.textContent || '',
      streaks: document.querySelectorAll('.cm-effort-streaks, .cm-effort-sparkles').length,
      rangeSheen: getComputedStyle(document.querySelector('.cm-effort-range'), '::after').animationName,
      valueClip: (() => { const v = getComputedStyle(document.querySelector('.cm-effort-value')); return `${v.backgroundClip || v.webkitBackgroundClip}/${v.color}` })(),
      valueText: (document.querySelector('.cm-effort-value')?.textContent || '') + (document.querySelector('.t2c-row .model-pill-btn')?.textContent || ''),
      burstLeft: document.querySelectorAll('.cm-effort-burst').length,
      // 胶囊:模型名照常字色,「Ultra」单独成标签(09-27 美化),名字里不再拼「· Ultra」
      pillTag: document.querySelector('.t2c-row .model-pill-btn .pill-ultra-tag')?.textContent || '',
      pillName: document.querySelector('.t2c-row .model-pill-btn .pill-marquee')?.textContent || '',
      ringAnim: (() => { const b = document.querySelector('.t2c-row .model-pill-btn'); const sh = b?.querySelector('.pill-ultra-sheen'); return b ? `${getComputedStyle(b, '::before').animationName} | ${sh ? getComputedStyle(sh).animationName : ''}` : '' })(),
      pillStreaks: document.querySelectorAll('.t2c-row .model-pill-btn .pill-ultra-streaks').length,
      describedBy: (() => { const el = document.querySelector('.cm-effort-input'); const id = el?.getAttribute('aria-describedby'); return !!id && document.getElementById(id)?.textContent || '' })(),
    }))
    const patch = lastPatch(stub, 'local')
    check('U3a PATCH 带 { thinkingLevel:max, ultra:true }', patch?.thinkingLevel === 'max' && patch?.ultra === true, JSON.stringify(patch))
    check('U3b 滑杆与药丸换 Ultra 皮(值「Ultra」、一道慢光、没有星点 / 流星、不带 ✦、说明行)',
      /is-ultra/.test(ui.effort) && ui.value.trim() === 'Ultra' && ui.streaks === 0 && /effort-sheen/.test(ui.rangeSheen) && /^text\/rgba\(0, 0, 0, 0\)$/.test(ui.valueClip) && !/✦/.test(ui.valueText) && ui.note.length > 0 && /is-ultra/.test(ui.pill), JSON.stringify(ui))
    check('U3c 切进 Ultra 的那一下放了冲击波,动画完就卸载', burstSeen === 1 && ui.burstLeft === 0, `seen=${burstSeen} left=${ui.burstLeft}`)
    check('U3g 胶囊:「Ultra」单独成标签、模型名不带「· Ultra」、底色是滑杆那条渐变在淡入、上面同一道慢光、没有流星',
      ui.pillTag === 'Ultra' && !/Ultra/.test(ui.pillName) && /ultra-pill-glow-in/.test(ui.ringAnim) && /effort-sheen/.test(ui.ringAnim) && ui.pillStreaks === 0,
      JSON.stringify({ pillTag: ui.pillTag, pillName: ui.pillName, ringAnim: ui.ringAnim, pillStreaks: ui.pillStreaks }))
    // U3h:名字被挤窄(Ultra 标签占位 / 窄栏)时跑马灯要重新量,位移 = 实际溢出量(原来只在文字变化时量、写死按 160px 框算)
    const marquee = await win.evaluate(async () => {
      const m = document.querySelector('.t2c-row .model-pill-btn .pill-marquee')
      if (!m) return null
      m.style.maxWidth = '24px'
      // ModelNameLabel measures on pointer entry, then animates the inner text via WAAPI.
      const trigger = m.closest('button')
      trigger.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))
      await new Promise((r) => setTimeout(r, 550))
      const measure = () => {
        const end = m.firstElementChild.getAnimations()[0]?.effect.getKeyframes().at(-1)?.transform
        return { over: m.classList.contains('is-scrolling'), end, overflow: m.scrollWidth - m.clientWidth }
      }
      const before = measure()
      m.style.maxWidth = '30px'
      await new Promise((r) => setTimeout(r, 150))
      const after = measure()
      m.style.maxWidth = ''
      await new Promise((r) => setTimeout(r, 250))
      trigger.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))
      return { before, after, overAfter: m.classList.contains('is-scrolling') }
    })
    const fits = (m) => m.over && m.end === `translateX(-${m.overflow}px)` && m.overflow > 0
    check('U3h 名字被挤窄时跑马灯重新量:位移等于实际溢出,放宽后复原', !!marquee && fits(marquee.before) && fits(marquee.after)
      && marquee.before.overflow > marquee.after.overflow && !marquee.overAfter, JSON.stringify(marquee))
    check('U3d 滑杆经 aria-describedby 关联说明行(读屏念得到 Ultra 的作用)', ui.describedBy.length > 0 && ui.describedBy === ui.note, JSON.stringify(ui.describedBy))
    await win.screenshot({ path: path.join(SHOTS, 'ultra-menu.png') })

    // ── U4:关了再开,不再放冲击波
    await closePill(win)
    await win.locator('.t2c-row .model-pill-btn').first().screenshot({ path: path.join(SHOTS, 'ultra-pill.png') }).catch(() => {})
    await openPill(win)
    await win.waitForTimeout(60)
    const burstAgain = await win.locator('.cm-effort-burst').count().catch(() => 0)
    check('U4 重开菜单不再放冲击波(只在刚切进来时放)', burstAgain === 0, `count=${burstAgain}`)
    // U4b:先退回 Max 再切进 Ultra,冲击波还在放(<0.7s)就关菜单 → 重开不许重播
    const input2 = win.locator('.cm-effort-input').first()
    await input2.focus()
    await win.keyboard.press('ArrowLeft')
    await win.waitForTimeout(250)
    await win.keyboard.press('End')
    await win.waitForTimeout(250)
    // 还没勾「以后不再显示」:照样先弹确认,点确认后冲击波才放
    const dialogInU4b = await dialog.count().catch(() => 0)
    if (dialogInU4b) await win.locator('[data-ultra-confirm] .dialog-btn[data-primary]').click()
    await win.waitForTimeout(60)
    const midBurst = await win.locator('.cm-effort-burst').count().catch(() => 0)
    await closePill(win)
    await openPill(win)
    await win.waitForTimeout(60)
    const replay = await win.locator('.cm-effort-burst').count().catch(() => 0)
    check('U4b 动画没放完就关菜单,重开不重播', midBurst === 1 && replay === 0, `mid=${midBurst} replay=${replay} dialog=${dialogInU4b}`)
    await closePill(win)

    // ── U5:发一句,run 带 ultra
    const ta = win.locator('.t2c-ta').first()
    for (let i = 0; i < 40; i++) { if (await ta.isEnabled().catch(() => false)) break; await win.waitForTimeout(500) }
    await ta.click()
    await ta.fill('并行查一下三个模块')
    await win.keyboard.press('Enter')
    await win.waitForTimeout(1800)
    const run = stub.seen.runs[stub.seen.runs.length - 1]
    check('U5 run 的 agent_config 带 ultra:true + thinkingLevel:max + approvalMode:full-auto',
      run?.agentConfig?.ultra === true && run?.agentConfig?.thinkingLevel === 'max' && run?.agentConfig?.approvalMode === 'full-auto',
      JSON.stringify({ ultra: run?.agentConfig?.ultra, thinkingLevel: run?.agentConfig?.thinkingLevel, approvalMode: run?.agentConfig?.approvalMode }))

    // ── U6:显式改回「深」(index 2)
    await openPill(win)
    await win.locator('.cm-effort-input').first().fill('2')
    await win.waitForTimeout(500)
    const back = lastPatch(stub, 'local')
    const offUi = await win.evaluate(() => ({
      effort: document.querySelector('.cm-effort')?.className || '',
      pill: document.querySelector('.t2c-row .model-pill-btn')?.className || '',
    }))
    check('U6 改回「深」:PATCH 把 ultra 置 null(删键),Ultra 皮退掉',
      back?.thinkingLevel === 'high' && Object.prototype.hasOwnProperty.call(back || {}, 'ultra') && back.ultra === null
      && !/is-ultra/.test(offUi.effort) && !/is-ultra/.test(offUi.pill), JSON.stringify({ back, offUi }))
    await closePill(win)

    // ── U6b:低档显示名 Light(12-18):菜单里列的是 /think light;敲 /think light、老写法 /think low 回车都存成 low
    const typeSlash = async (text) => { await ta.click(); await ta.fill(text); await win.waitForTimeout(300); await win.keyboard.press('Enter'); await win.waitForTimeout(500) }
    await ta.click(); await ta.fill('/think'); await win.waitForTimeout(400)
    const menuCmds = await win.locator('.t2c-menu-cmd').allTextContents().catch(() => [])
    await typeSlash('/think light')
    const viaLight = lastPatch(stub, 'local')
    await typeSlash('/think high')
    await typeSlash('/think low')
    const viaLow = lastPatch(stub, 'local')
    check('U6b 斜杠菜单列 /think light 不列 /think low;/think light 与 /think low 回车都存 low(不会存出 light)',
      menuCmds.includes('/think light') && !menuCmds.includes('/think low') && viaLight?.thinkingLevel === 'low' && viaLow?.thinkingLevel === 'low',
      JSON.stringify({ menuCmds, viaLight, viaLow }))
    await typeSlash('/think high')

    // ── U7:键盘路径 /think ultra —— 同样先弹确认;这次勾「以后不再显示」
    // 走斜杠**菜单项**(不是「/think ultra」连参数回车的键盘路径):选中项会在下一帧回焦输入框,正是要钉的那条
    await ta.click()
    await ta.fill('/think')
    await win.waitForTimeout(400)
    await win.locator('.t2c-menu-cmd', { hasText: /^\/think ultra$/ }).first().click()
    await win.waitForTimeout(300)
    const slashAsk = await dialog.count().catch(() => 0)
    // 斜杠菜单选中项会在下一帧回焦输入框 —— 弹了确认框时不许把焦点抢走(键盘输入会落到遮罩后的草稿)
    await win.waitForTimeout(200)
    const focusInDialog = await win.evaluate(() => !!document.activeElement?.closest('[data-ultra-confirm]'))
    const dialogSemantics = await win.evaluate(() => {
      const d = document.querySelector('[data-ultra-confirm] .dialog')
      const id = d?.getAttribute('aria-labelledby')
      return d?.getAttribute('role') === 'dialog' && d?.getAttribute('aria-modal') === 'true' && !!id && !!document.getElementById(id)?.textContent
    })
    const offerAgain = await win.locator('[data-ultra-full-access]').count().catch(() => 0)
    const preConfirm = lastPatch(stub, 'local')
    if (slashAsk) {
      await win.locator('[data-ultra-skip] input').check()
      await win.locator('[data-ultra-confirm] .dialog-btn[data-primary]').click()
      await win.waitForTimeout(500)
    }
    const viaSlash = lastPatch(stub, 'local')
    check('U7 `/think ultra` 先弹确认,确认后切回 Ultra', slashAsk === 1 && preConfirm?.ultra !== true && viaSlash?.ultra === true && viaSlash?.thinkingLevel === 'max',
      JSON.stringify({ slashAsk, preConfirm, viaSlash }))
    check('U9 审批档已是「完全放行」:确认框不再推荐、不给切换勾选项', offerAgain === 0, `offer=${offerAgain}`)
    check('U10 斜杠路径弹框后焦点留在确认框里;确认框带 role=dialog / aria-modal / 标题关联', focusInDialog && dialogSemantics,
      JSON.stringify({ focusInDialog, dialogSemantics }))

    // ── U8:勾过「以后不再显示」,再开 Ultra 不弹、直接生效
    await openPill(win)
    await win.locator('.cm-effort-input').first().fill('2')
    await win.waitForTimeout(400)
    await win.locator('.cm-effort-input').first().focus()
    await win.keyboard.press('End')
    await win.waitForTimeout(400)
    const noAsk = await dialog.count().catch(() => 0)
    const direct = lastPatch(stub, 'local')
    const stored = await win.evaluate(() => localStorage.getItem('forsion_ultra_confirm_off'))
    check('U8 勾过「以后不再显示」:再开 Ultra 不弹确认、直接生效(本机 localStorage 记着)', noAsk === 0 && direct?.ultra === true && stored === '1',
      JSON.stringify({ noAsk, direct, stored }))
    await closePill(win)

    // ── U11–U13(09-27 Ultra 拉满上下文):上一轮 context_info 是按「不开 Ultra」算的(272k 封顶),切进 Ultra 后
    //    进度环分母与模型菜单「上下文上限」行立刻按拉满后的 1M 显示,不等下一轮;切回 Max 又对得上那份 272k。
    const setMax = async () => { await openPill(win); await win.locator('.cm-effort-input').first().fill('4'); await win.waitForTimeout(400); await closePill(win) }
    const ringDenominator = async () => {
      const btn = win.locator('.t2c-ctxring-btn').first()
      await btn.click()
      await win.waitForTimeout(300)
      const txt = (await win.locator('.t2c-cu-num').first().textContent().catch(() => '')) || ''
      await btn.click() // 再点一下收起
      await win.waitForTimeout(250)
      return (txt.match(/\/\s*([\d.]+[kM]?)\s*tokens/) || [])[1] || txt
    }
    const ctxRow = async () => {
      await openPill(win)
      const v = (await win.locator('.cm-row[data-pane-trigger="context"] .cm-row-v').first().textContent().catch(() => '')) || ''
      await win.locator('.cm-row[data-pane-trigger="context"]').first().click()
      await win.waitForTimeout(300)
      const foot = (await win.locator('.cm-sub[data-pane="context"] .cm-foot').first().textContent().catch(() => '')) || ''
      await closePill(win)
      return { v, foot }
    }
    await setMax()
    stub.script([
      { type: 'status', payload: { phase: 'context_info', ctxWindow: 272_000, ctxWindowSource: 'family', ctxWindowMax: 1_000_000, ultra: false, compactAt: 255_616, modelId: 'm1', sections: [], files: [], historyCount: 1, historyTokens: 10 } },
      { type: 'done', payload: {} },
    ])
    await ta.click()
    await ta.fill('看一下上下文')
    await win.keyboard.press('Enter')
    await win.waitForTimeout(1800)
    const ringOff = await ringDenominator()
    const rowOff = await ctxRow()
    await openPill(win) // U8 勾过「以后不再显示」:直接切进 Ultra,不弹确认
    await win.locator('.cm-effort-input').first().focus()
    await win.keyboard.press('End')
    await win.waitForTimeout(400)
    await closePill(win)
    const ringOn = await ringDenominator()
    const rowOn = await ctxRow()
    check('U11 上一轮按 272k 算的:切进 Ultra 后进度环分母立刻是 1M(不等下一轮)', ringOff === '272k' && ringOn === '1M', JSON.stringify({ ringOff, ringOn }))
    check('U12 Ultra 下「上下文上限」行显示 1M,子菜单说明 Ultra 自动用满;不开时 272k、没有这句',
      rowOff.v === '272k' && rowOn.v === '1M' && /Ultra/.test(rowOn.foot) && !/Ultra/.test(rowOff.foot), JSON.stringify({ rowOff, rowOn }))
    await setMax()
    const ringBack = await ringDenominator()
    check('U13 切回 Max:上一轮那份 272k 又对得上,环回到 272k', ringBack === '272k', ringBack)
    // U14 胶囊慢光(12-18 方案 3E-1,替掉四路流星):空闲时常速在扫;开跑由慢渐快到 2.6 倍,run 结束由快渐慢回常速。一直可见、不暂停。
    await openPill(win)
    await win.locator('.cm-effort-input').first().focus()
    await win.keyboard.press('End')
    await win.waitForTimeout(400)
    await closePill(win)
    await win.waitForTimeout(1400)
    const sheenState = () => win.evaluate(() => {
      const s = document.querySelector('.t2c-row .pill-ultra-sheen')
      const a = s?.getAnimations({ subtree: true }) || []
      const rates = new Set(a.map((x) => x.playbackRate.toFixed(2)))
      const states = new Set(a.map((x) => x.playState))
      return { n: a.length, op: s ? +(+getComputedStyle(s).opacity).toFixed(2) : -1, rate: rates.size === 1 ? +[...rates][0] : -1, state: states.size === 1 ? [...states][0] : 'mixed' }
    })
    const idle = await sheenState()
    stub.script([{ type: 'done', payload: {}, delay: 3000 }])
    await ta.click()
    await ta.fill('跑一会儿')
    await win.keyboard.press('Enter')
    const series = []
    for (let i = 0; i < 36; i++) { await win.waitForTimeout(150); series.push(await sheenState()) }
    const peak = series.findIndex((x) => x.rate === 2.6)
    const rising = series.slice(0, peak).filter((x) => x.rate > 1)
    const falling = peak < 0 ? [] : series.slice(peak).filter((x) => x.rate > 1 && x.rate < 2.6)
    const end = series[series.length - 1]
    check('U14 慢光:空闲常速在跑;开跑由慢渐快到 2.6 倍;run 结束由快渐慢回常速,全程可见',
      idle.n === 1 && idle.op === 1 && idle.rate === 1 && idle.state === 'running' &&
      peak > 0 && rising.length >= 2 && rising.every((x, i) => i === 0 || x.rate >= rising[i - 1].rate) &&
      falling.length >= 2 && falling.every((x, i) => i === 0 || x.rate <= falling[i - 1].rate) &&
      end.rate === 1 && end.op === 1 && end.state === 'running',
      JSON.stringify({ idle, series: series.map((x) => `${x.rate}/${x.op}/${x.state[0]}`).join(' ') }))
  } finally {
    await app.close().catch(() => {})
    stub.close?.()
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed · 截图 ${SHOTS}`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
