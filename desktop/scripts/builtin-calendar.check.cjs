/**
 * 「日历 = 可拆卸的内置插件」的端到端契约(真 Electron)。
 *
 * 2026-08-27 起 Calendar Space 与它的三个视图(calendar / todo-list / calendar-config)
 * 归内置插件 builtins/calendar,设置 → Forsion 插件 里可关。关掉必须**整条不见**:
 * ribbon 图标、Space、三个视图、启动器里的入口;开回来必须原样回来;关着重启不能把用户
 * 卡在一个不存在的 Space 上(registerSpaces 的 fallback 会改写活动 Space 并落盘)。
 *
 * 开关走 storage 事件(= 设置页勾选框与跨窗同步走的同一条 applyBuiltin 路径)。
 *
 * 判据:
 *   1 默认开:ribbon 有日历图标,点进去主区是日历视图
 *   2 关掉:图标没了、日历视图不再可见、活动 Space 已切走、启动器里没有「日历/待办」卡
 *   3 开回来:图标回来,还能再进去
 *   4 关着重启:启动即不注册(ribbon 无日历),应用照常起来
 *   5 ⚠️别的 Space 的**命名布局**里留着日历面板时关插件 —— 切回去不许炸(Codex 评审 high:
 *     applyNamed 原本不做「视图均已注册」校验,fromJSON 会异步挂载已反注册的组件)
 *   6 ⚠️同上,但面板在**侧栏**:侧栏 panel 的 contentComponent 就是视图名(主区一律 '__frame'),
 *     反注册后 Dockview 的 components 表里根本没有它 —— 这条才是真会炸的那半。夹具用引擎自己
 *     产出的日历布局(含 todo-list/calendar-config 侧栏面板)搬进 space:tangu 的槽,不手搓 JSON。
 *     10-23 起(Tangu 界面热更新计划 3a)components 表有兜底:applyNamed 不再抛、不再回退默认布局,
 *     而是整份应用,日历那几个位置画「此视图暂不可用」占位,插件开回来就地复活。设了 CAL_SHOT=<png 路径>
 *     就在这一刻截一张图(观感自查用,不入库)。
 *   7 ⚠️**折叠侧栏的 stash**:6 那条靠「fromJSON 抛 → 回退 resetLayout」兜住,但 stash 不在
 *     dockview blob 里 —— 活体面板全已注册时 applyNamed 成功,未注册的 stash 项原样进 store,
 *     一展开侧栏就 openView 一个死视图。tryRestoreLayout 早有 .filter(known),applyNamed 没有。
 *     夹具:日历 Space 收起两侧的布局搬进 space:tangu,**进 Tangu 再关**主区那张日历 —— 日历 Space 里它是
 *     固定 View(SpaceDefinition.pinned,10-04 起),没有关闭钮;到了 Tangu 它只是普通标签。
 *
 * ⚠️ 量的是 out/ 里的产物,源码改了没 `npm run build` 就是白测。
 * 跑:npm run check:calendarplugin
 * 报「启动失败」= 有 dev 版 Electron 占着单实例锁,先把它关掉(同 check:spacerestart)。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')

const ROOT = path.join(__dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-calplugin-'))
const UD = path.join(home, 'userdata') // 同一份 user-data-dir = 同一份 localStorage,重启那程才谈得上「关着」

const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

/** ribbon 上的 Space 名(折叠态在 title,展开态在 .rb-label)+ 日历视图可见性 + 活动 Space。 */
const SNAP = `(() => {
  const names = [...document.querySelectorAll('.rb-space:not(.rb-recent .rb-space)')] // 中间的最近使用是同一个图标的第二份,不算
    .map((b) => b.getAttribute('aria-label') || b.getAttribute('title') || b.querySelector('.rb-label')?.textContent || '')
  const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0).length
  const builtinCalendarButtons = [...document.querySelectorAll('.rb-space[data-space-id="calendar"]')]
    .filter((e) => !e.closest('.rb-recent'))
  return {
    spaces: names,
    calIcon: builtinCalendarButtons.length,
    calView: vis('.amx-cal'),
    active: localStorage.getItem('forsion_tangu_active_space'),
    launcher: (() => {
      const section = [...document.querySelectorAll('.newtab-sec')]
        .find((e) => ['打开', 'Open'].includes((e.querySelector('.newtab-sec-title')?.textContent || '').trim()))
      return section
        ? [...section.querySelectorAll('.newtab-card-label')]
          .filter((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' })
          .map((e) => e.textContent)
        : []
    })(),
  }
})()`

/** 开/关内置插件:与设置页勾选框、跨窗同步同一条路径(builtins/index 的 storage 监听 → applyBuiltin)。 */
const toggle = (on) => `(() => {
  localStorage.setItem('builtin.calendar.enabled', ${on ? "'1'" : "'0'"})
  window.dispatchEvent(new StorageEvent('storage', { key: 'builtin.calendar.enabled' }))
})()`

async function boot() {
  const app = await electron.launch({
    args: [`--user-data-dir=${UD}`, '--lang=zh-CN', ROOT],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: 'http://127.0.0.1:1' },
  })
  const win = await app.firstWindow()
  await win.waitForSelector('#root', { timeout: 30_000 })
  await win.waitForTimeout(2500)
  for (const label of ['跳过引导', 'Skip']) {
    const b = win.locator(`text=${label}`).first()
    if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
  }
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  await win.waitForTimeout(1500)
  return { app, win }
}

/** 点 ribbon 上某个 Space,等 lazy 分块到位。
 *  ① 先按 Space id 找(条上每格 .rb-slot 带 data-id="space:<id>"):显示名会随文案口径变 —— Tangu Space
 *     曾叫「Agent」,U-27 后叫回「Tangu」,旧写法 enterSpace(['Agent']) 一个都点不中,第 5/6 条就停在
 *     Note 里「切回去不炸」地假绿。② 条上没有 → 可能被收进「…」溢出浮层:插件关了再开,addRibbonIcon
 *     是**追加**,日历排到上区末尾;Space 一多(Image Studio / 自动化 / Muse / 发布)就落进「…」,
 *     第 3/7 条因此恒红(与 check:homepage 的 ribbonSpaces 同一个坑)。
 *  点不中就抛:夹具半成品不许混进断言。 */
async function enterSpace(win, names, id) {
  // Runtime builtin toggles update the Space store first and register the
  // ribbon contribution on the following React commit. Wait for that commit
  // (and open the overflow once if necessary) instead of assuming 1200 ms is
  // enough on every Windows load.
  await win.waitForFunction(({ target, labels }) => {
    const labelOf = (b) => b.getAttribute('aria-label') || b.getAttribute('title') || b.querySelector('.rb-label')?.textContent || b.textContent?.trim() || ''
    const hit = [...document.querySelectorAll('.rb-space')].some((b) => {
      if (b.closest('.rb-recent')) return false
      const slotId = b.closest('.rb-slot')?.getAttribute('data-id') || b.closest('[data-space-id]')?.getAttribute('data-space-id')
      return (target && (slotId === `space:${target}` || slotId === target)) || labels.includes(labelOf(b))
    })
    if (hit) return true
    const more = document.querySelector('.rb-top .rb-more:not(.is-open)')
    if (more) more.click()
    return false
  }, { target: id || '', labels: names }, { timeout: 30_000, polling: 250 }).catch(() => {})
  const byId = id ? await win.evaluate((target) => {
    const roots = ['.rb-top', '.rb-home', '.rb-open-top', '.rb-open-home', 'body']
    const selectors = [
      `.rb-slot[data-id="space:${target}"] .rb-space`,
      `.rb-slot[data-space-id="${target}"] .rb-space`,
      `.rb-space[data-space-id="${target}"]`,
    ]
    for (const root of roots) for (const selector of selectors) {
      const b = document.querySelector(`${root} ${selector}`)
      if (b && !b.closest('.rb-recent')) { b.click(); return true }
    }
    return false
  }, id) : false
  const byName = (root) => `(() => {
    const b = [...document.querySelectorAll('${root} .rb-space')].find((x) =>
      ${JSON.stringify(names)}.includes(x.getAttribute('aria-label') || x.getAttribute('title') || x.querySelector('.rb-label')?.textContent || ''))
    if (b) { b.click(); return true }
    return false
  })()`
  let hit = byId || await win.evaluate(byName('.rb-top')) || await win.evaluate(byName('.rb-home')) || await win.evaluate(byName('.rb-open-top')) || await win.evaluate(byName('.rb-open-home'))
  if (!hit) {
    const more = win.locator('.rb-top .rb-more, .rb-open-top .rb-more').first()
    if (await more.count().catch(() => 0)) {
      await more.click() // 「…」= 展开:藏着的就在条上;点中后收起
      await win.waitForTimeout(300)
      hit = await win.evaluate(byName('.rb-top')) || await win.evaluate(byName('.rb-open-top'))
      if (hit) await win.evaluate(() => document.querySelector('.rb-open-top .rb-more')?.click())
    }
  }
  if (id) {
    let activeReached = false
    for (let attempt = 0; attempt < 4; attempt++) {
      const active = await win.evaluate((target) => localStorage.getItem('forsion_tangu_active_space') === target, id)
      if (active) { activeReached = true; break }
      if (attempt > 0 || !hit) {
        const clicked = await win.evaluate(({ target, labels }) => {
          const labelOf = (b) => b.getAttribute('aria-label') || b.getAttribute('title') || b.querySelector('.rb-label')?.textContent || b.textContent?.trim() || ''
          const visible = (b) => {
            const rect = b.getBoundingClientRect()
            const style = getComputedStyle(b)
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && !b.closest('.rb-recent')
          }
          const button = [...document.querySelectorAll('.rb-space')].filter(visible).find((b) => {
            const slotId = b.closest('.rb-slot')?.getAttribute('data-id') || b.closest('[data-space-id]')?.getAttribute('data-space-id') || b.getAttribute('data-space-id')
            return slotId === `space:${target}` || slotId === target || labels.includes(labelOf(b))
          })
          if (!button) return false
          button.click()
          return true
        }, { target: id, labels: names })
        if (!clicked) {
          const more = win.locator('[data-rb-more="top"]:visible, .rb-top .rb-more:visible, .rb-open-top .rb-more:visible').first()
          if (await more.count().catch(() => 0)) await more.click().catch(() => {})
        }
      }
      const reached = await win.waitForFunction((target) => localStorage.getItem('forsion_tangu_active_space') === target, id, { timeout: 3000, polling: 100 })
        .then(() => true, () => false)
      if (reached) { activeReached = true; hit = true; break }
    }
    if (!activeReached) hit = false
  }
  if (!hit) {
    const diag = await win.evaluate(() => ({
      spaces: [...document.querySelectorAll('.rb-space')].map((b) => ({
        label: b.getAttribute('aria-label') || b.getAttribute('title') || b.querySelector('.rb-label')?.textContent || b.textContent?.trim() || '',
        id: b.closest('.rb-slot')?.getAttribute('data-id') || b.getAttribute('data-space-id') || b.closest('[data-space-id]')?.getAttribute('data-space-id') || null,
        recent: !!b.closest('.rb-recent'),
      })),
      active: localStorage.getItem('forsion_tangu_active_space'),
      pluginStyle: !!document.querySelector('style[data-plugin="forsion-calendar"]'),
      openTop: !!document.querySelector('.rb-open-top'),
    }))
    await win.screenshot({ path: path.join(home, `ribbon-missing-${id || names.join('-')}.png`) }).catch(() => {})
    throw new Error(`enterSpace: ribbon 上找不到 ${id || ''} ${JSON.stringify(names)} | ${JSON.stringify(diag)}`)
  }
  await win.waitForTimeout(1800)
  return hit
}
const enterCalendar = (win) => enterSpace(win, ['日历', 'Calendar'], 'calendar')
async function setSidebar(win, side, visible) {
  const selector = side === 'left' ? '.dv-edge-left' : '.dv-edge-right'
  const want = String(visible)
  const visibleStates = () => win.evaluate((sel) => [...document.querySelectorAll(sel)]
    .filter((element) => {
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
    })
    .map((element) => ({ pressed: element.getAttribute('aria-pressed'), disabled: element.hasAttribute('disabled') })), selector)
  for (let attempt = 0; attempt < 4; attempt++) {
    const states = await visibleStates()
    if (states.some((state) => state.pressed === want)) return
    await win.evaluate(({ sel, expected }) => {
      const buttons = [...document.querySelectorAll(sel)].filter((element) => {
        const rect = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
      })
      const button = buttons.find((element) => element.getAttribute('aria-pressed') !== expected) || buttons[0]
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
    }, { sel: selector, expected: want })
    const changed = await win.waitForFunction(({ sel, expected }) => [...document.querySelectorAll(sel)]
      .filter((element) => {
        const rect = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
      })
      .some((element) => element.getAttribute('aria-pressed') === expected), { sel: selector, expected: want }, { timeout: 1500 })
      .then(() => true, () => false)
    if (changed) return
    await win.waitForTimeout(120)
  }
  throw new Error(`sidebar ${side} did not reach ${want} | ${JSON.stringify(await visibleStates())}`)
}
/** ribbon 上**全部** Space 名 = 条上 + 主位槽 + 「…」溢出浮层(只数条上会把落进「…」的日历算成「没回来」)。 */
async function ribbonSpaceNames(win) {
  // The tail is rendered only while the +N flyout is open. Read it through the
  // same stable DOM path as the real user action, then close the flyout again.
  const more = win.locator('[data-rb-more="top"]').first()
  if (await more.count().catch(() => 0)) {
    const open = await more.getAttribute('aria-expanded').catch(() => null)
    if (open !== 'true') {
      await more.click()
      await win.waitForSelector('.rb-more-fly[data-rb-more-fly="top"]', { state: 'attached', timeout: 5000 }).catch(() => {})
    }
  }
  const names = await win.evaluate(() => [...new Set([...document.querySelectorAll('.rb-space')]
    .filter((b) => !b.closest('.rb-recent'))
    .map((b) => b.getAttribute('aria-label') || b.getAttribute('title') || b.querySelector('.rb-label')?.textContent || b.textContent?.trim() || '')
    .filter(Boolean))])
  if (await more.count().catch(() => 0) && await more.getAttribute('aria-expanded').catch(() => null) === 'true') {
    await more.click().catch(() => {})
  }
  return names
}
const calIcons = (names) => names.filter((n) => n === '日历' || n === 'Calendar').length
const ribbonDebug = (win) => win.evaluate(() => [...document.querySelectorAll('.rb-space')].map((b) => {
  const r = b.getBoundingClientRect()
  return {
    label: b.getAttribute('aria-label') || b.getAttribute('title') || b.querySelector('.rb-label')?.textContent || b.textContent?.trim() || '',
    slot: b.closest('.rb-slot')?.getAttribute('data-id') || b.closest('[data-space-id]')?.getAttribute('data-space-id') || null,
    recent: !!b.closest('.rb-recent'), open: !!b.closest('.rb-open-top'),
    display: getComputedStyle(b).display, width: Math.round(r.width), height: Math.round(r.height),
  }
}))

/** 开启动器并**确认它真的开出来了**:点击失败或没挂载就直接判失败 ——
 *  否则 launcher=[] 会让「入口没了」的断言空跑通过(Codex 评审 medium 抓的假绿)。 */
async function openLauncher(win) {
  await win.click('.dv-new-tab')
  // Dockview keeps a hidden New tab view mounted. Waiting on the first
  // `.newtab` therefore times out even though the visible launcher is ready.
  await win.locator('.newtab:visible').first().waitFor({ state: 'visible', timeout: 10_000 })
  await win.waitForTimeout(600)
}

/** 点启动器里某张卡(按标签文字)。 */
async function clickCard(win, names) {
  const hit = await win.evaluate(`(() => {
    const c = [...document.querySelectorAll('.newtab-card')].find((x) =>
      ${JSON.stringify(names)}.includes((x.querySelector('.newtab-card-label')?.textContent || '').trim()))
    if (c) { c.click(); return true }
    return false
  })()`)
  await win.waitForTimeout(1800)
  return hit
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) {
    console.error('缺 out/main/main.js —— 先跑 npm run build')
    process.exit(1)
  }
  let { app, win } = await boot()
  const errs = []
  win.on('pageerror', (e) => errs.push(String(e && e.message ? e.message : e)))
  try {
    await enterCalendar(win)
    const s0 = await win.evaluate(SNAP)
    check('1 默认开:ribbon 有日历图标 + 点进去是日历视图', s0.calIcon === 1 && s0.calView === 1, JSON.stringify(s0))

    // 关掉(此刻正停在日历里 —— 顺带验「停在里面被关」不会把人卡住)
    await win.evaluate(toggle(false))
    await win.waitForTimeout(1500)
    await openLauncher(win) // 开启动器,看入口有没有一起消失(开不出来 = 直接抛,不许空跑)
    const off = await win.evaluate(SNAP)
    off.calIcon = calIcons(await ribbonSpaceNames(win))
    const noEntry = !off.launcher.some((n) => ['日历', 'Calendar', '待办清单', 'To-do list'].includes(n))
    check(
      '2 关掉:图标/视图/Space 全撤,启动器入口也没了',
      off.calIcon === 0 && off.calView === 0 && off.active !== 'calendar' && noEntry,
      JSON.stringify(off),
    )

    await win.evaluate(toggle(true))
    await win.waitForTimeout(1200)
    const onIcons = calIcons(await ribbonSpaceNames(win))
    await enterCalendar(win)
    const on = await win.evaluate(SNAP)
    check('3 开回来:图标回来且还能进去', onIcons === 1 && on.calView === 1 && on.active === 'calendar', JSON.stringify({ ...on, calIcon: onIcons, ribbon: onIcons === 1 ? undefined : await ribbonDebug(win) }))

    // 5 别的 Space 的**命名布局**里留着日历面板:关插件后切回去不许炸。
    //   造夹具全靠点击(不合成拖拽):Tangu Space → 启动器 → 「日历」卡 = 在主区开一张日历,
    //   再切走(切走即 saveNamed('space:tangu'),那份布局里就带着 calendar 面板了)。
    await enterSpace(win, ['Tangu'], 'tangu')
    await openLauncher(win)
    const carded = await clickCard(win, ['日历', 'Calendar'])
    const planted = await win.evaluate(SNAP)
    await enterSpace(win, ['笔记', 'Notes'], 'amadeus')
    await win.evaluate(toggle(false))
    await win.waitForTimeout(1500)
    errs.length = 0
    await enterSpace(win, ['Tangu'], 'tangu') // ← applyNamed 吃到含 calendar 的命名布局
    await win.waitForTimeout(1200)
    const back = await win.evaluate(SNAP)
    const aliveNow = await win.evaluate(`(() => ({
      groups: document.querySelectorAll('.dv-groupview').length,
      spaces: document.querySelectorAll('.rb-space').length,
    }))()`)
    check(
      '5 别的 Space 命名布局里留着日历面板:关插件后切回去不炸',
      carded && planted.calView === 1 && back.active === 'tangu' && back.calView === 0 && aliveNow.groups > 0 && aliveNow.spaces > 0 && errs.length === 0,
      JSON.stringify({ carded, planted: planted.calView, back: back.calView, ...aliveNow, errs: errs.slice(0, 2) }),
    )
    await win.evaluate(toggle(true))
    await win.waitForTimeout(1000)

    // 6 侧栏面板那半:把引擎刚存下的 space:calendar 布局(10-16 起左 calendar-config / 右 calendar-side)
    //   搬进 space:tangu 的命名槽 —— 真实 blob,不手搓;再关插件、切回 Tangu 让 applyNamed 吃它。
    await enterCalendar(win)
    await enterSpace(win, ['笔记', 'Notes'], 'amadeus') // 切走 = saveNamed('space:calendar')
    const cloned = await win.evaluate(`(() => {
      const KEY = 'tangu2_named_layouts'
      const m = JSON.parse(localStorage.getItem(KEY) || '{}')
      const cal = m['space:calendar']
      if (!cal) return { ok: false, keys: Object.keys(m) }
      const sideTypes = ['left', 'right'].flatMap((s) => (cal.sidebars?.[s]?.stash || []).map((v) => v.type))
      const panelTypes = Object.values(cal.dockview?.panels || {})
        .filter((p) => !p.params?.__loc || p.params.__loc === 'main')
        .map((p) => (p.params || {}).__type)
      m['space:tangu'] = cal
      localStorage.setItem(KEY, JSON.stringify(m))
      return { ok: true, panelTypes, sideTypes }
    })()`)
    await win.evaluate(toggle(false))
    await win.waitForTimeout(1500)
    errs.length = 0
    await enterSpace(win, ['Tangu'], 'tangu')
    await win.waitForTimeout(1500)
    const side = await win.evaluate(SNAP)
    const aliveSide = await win.evaluate(`(() => ({
      groups: document.querySelectorAll('.dv-groupview').length,
      spaces: document.querySelectorAll('.rb-space').length,
      panels: document.querySelectorAll('.dv-tab').length,
      placeholders: document.querySelectorAll('[data-view-placeholder]').length,
    }))()`)
    if (process.env.CAL_SHOT) await win.screenshot({ path: process.env.CAL_SHOT })
    check(
      '6 侧栏面板版:同上,切回去不炸,日历的位置是占位(布局整份留着)',
      cloned.ok && (cloned.panelTypes || []).includes('calendar')
        && side.active === 'tangu' && side.calView === 0 && aliveSide.groups > 0 && aliveSide.spaces > 0 && aliveSide.placeholders > 0 && errs.length === 0,
      JSON.stringify({ cloned, calView: side.calView, ...aliveSide, errs: errs.slice(0, 2) }),
    )
    await win.evaluate(toggle(true))
    await win.waitForTimeout(1000)

    // 7 stash 那半:造一份「活体面板全已注册、但 stash 里是日历视图」的布局 ——
    //   进日历 → 收起两侧(calendar-config / calendar-side 入 stash)→ 切走存档 → 搬进 space:tangu 的槽
    //   → 进 Tangu 关掉主区那张日历 tab → 再切走存档。
    await enterCalendar(win)
    // 两侧按钮都带明确的边缘类名,优先用它避免误点标签栏里的其他 toggle。
    // 不吞错:选择器变了要当场红,不能悄悄跳过让夹具半成品混过断言。
    await setSidebar(win, 'left', true)
    await setSidebar(win, 'right', true)
    await setSidebar(win, 'left', false) // 收左栏 → calendar-config 入 stash
    await setSidebar(win, 'right', false) // 收右栏 → calendar-side 入 stash
    await enterSpace(win, ['笔记', 'Notes'], 'amadeus') // 切走 = saveNamed('space:calendar')
    await win.evaluate(`(() => {
      const KEY = 'tangu2_named_layouts'
      const m = JSON.parse(localStorage.getItem(KEY) || '{}')
      if (m['space:calendar']) { m['space:tangu'] = m['space:calendar']; localStorage.setItem(KEY, JSON.stringify(m)) }
    })()`)
    // 主区那张日历**关掉**(不是收起):活体面板里不能再留日历视图,否则验到的是主区那张、不是 stash。
    // ⚠️必须进了 Tangu 再关:日历 Space 把它声明成固定 View,在那里没有关闭钮,下面这记点击是空转
    // (10-04 固定 View 合入后本条就是这样红的 —— 存下来的活体面板里一直留着 calendar)。
    await enterSpace(win, ['Tangu'], 'tangu')
    await win.evaluate(`(() => {
      for (const t of document.querySelectorAll('.wb-tab')) {
        if (['日历', 'Calendar'].includes((t.querySelector('.wb-tab-name')?.textContent || '').trim())) t.querySelector('.wb-tab-close')?.click()
      }
    })()`)
    await win.waitForTimeout(1500)
    await enterSpace(win, ['笔记', 'Notes'], 'amadeus')
    const stashFix = await win.evaluate(`(() => {
      const KEY = 'tangu2_named_layouts'
      const m = JSON.parse(localStorage.getItem(KEY) || '{}')
      const cal = m['space:tangu'] // 引擎刚存的:上面那份日历布局、关掉了主区日历之后的样子
      if (!cal) return { ok: false }
      const panelTypes = Object.values(cal.dockview?.panels || {})
        .filter((p) => !p.params?.__loc || p.params.__loc === 'main')
        .map((p) => (p.params || {}).__type)
      const sideTypes = ['left', 'right'].flatMap((s) => (cal.sidebars?.[s]?.stash || []).map((v) => v.type))
      return { ok: true, panelTypes, sideTypes }
    })()`)
    const CAL_TYPES = ['calendar', 'todo-list', 'calendar-config', 'calendar-side']
    const fixtureOk = stashFix.ok
      && !(stashFix.panelTypes || []).some((t) => CAL_TYPES.includes(t)) // 活体全已注册
      && (stashFix.sideTypes || []).some((t) => CAL_TYPES.includes(t))   // stash 里有日历视图
    await win.evaluate(toggle(false))
    await win.waitForTimeout(1500)
    errs.length = 0
    await enterSpace(win, ['Tangu'], 'tangu')   // applyNamed 成功(活体都在),stash 悄悄带着死视图
    await win.waitForTimeout(1200)
    await setSidebar(win, 'right', true) // ← 展开:stash 里的死视图会被 openView
    await win.waitForTimeout(1500)
    const afterExpand = await win.evaluate(`(() => ({
      groups: document.querySelectorAll('.dv-groupview').length,
      spaces: document.querySelectorAll('.rb-space').length,
      // 读 title 而不是 .wb-tab-name:侧栏 tab 只有图标、不渲染名字(死视图正是开在侧栏);未注册视图的标题回落成类型名。
      deadTabs: [...document.querySelectorAll('.wb-tab')].filter((e) => {
        const r = e.getBoundingClientRect(), style = getComputedStyle(e)
        return r.width > 0 && r.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
          && ['日历', 'Calendar', '待办清单', 'To-do list', '日历设置', 'Calendar settings', ...${JSON.stringify(CAL_TYPES)}].includes((e.getAttribute('title') || '').trim())
      }).length,
    }))()`)
    check(
      '7 折叠侧栏 stash 里的日历视图:关插件后展开侧栏不许开出死视图',
      fixtureOk && afterExpand.deadTabs === 0 && afterExpand.groups > 0 && afterExpand.spaces > 0 && errs.length === 0,
      JSON.stringify({ fixtureOk, stashFix, ...afterExpand, errs: errs.slice(0, 2) }),
    )
    await win.evaluate(toggle(true))
    await win.waitForTimeout(1000)

    // 关着退出 → 重启:启动那条声明式闸(spaces.tsx)也得不注册
    await win.evaluate(toggle(false))
    await win.waitForTimeout(800)
    await app.close()
    ;({ app, win } = await boot())
    const restarted = await win.evaluate(SNAP)
    check(
      '4 关着重启:启动即不注册,应用照常起来',
      restarted.calIcon === 0 && restarted.spaces.length > 0 && restarted.active !== 'calendar',
      JSON.stringify(restarted),
    )
  } finally {
    await app.close().catch(() => {})
  }

  const bad = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - bad}/${results.length} 通过`)
  process.exit(bad ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
