// Pomodoro: 25 minutes of focus, then 5 minutes of rest. One timer view, two commands.
// When a focus period runs out: today's count goes up by one and is saved, then the `focus-done` activity is logged
// (declared in manifest `events`). When a rest runs out: `break-done`. Skipping a period logs nothing.
const zh = () => (ctx.getLocale?.() || 'zh').startsWith('zh')
const FOCUS_MIN = 25
const BREAK_MIN = 5
const dayOf = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// One timer for the whole window, kept outside the view: it keeps going while the view is closed.
const state = { phase: 'focus', running: false, endsAt: 0, left: FOCUS_MIN * 60_000, focusedToday: 0 }
const listeners = new Set()
const changed = () => { for (const fn of listeners) fn() }
let tick = null

Promise.resolve(ctx.loadData()).then((data) => {
  state.focusedToday = data?.date === dayOf() ? Number(data.focused) || 0 : 0
  changed()
}, (e) => console.warn('[pomodoro] could not read today\'s count', e))

function setPhase(phase) {
  state.phase = phase
  state.left = (phase === 'focus' ? FOCUS_MIN : BREAK_MIN) * 60_000
  changed()
}
function start() {
  if (state.running) return
  state.running = true
  state.endsAt = Date.now() + state.left
  tick = setInterval(() => {
    state.left = Math.max(0, state.endsAt - Date.now())
    if (!state.left) void finish()
    changed()
  }, 1000)
  changed()
}
function pause() {
  if (!state.running) return
  state.running = false
  clearInterval(tick)
  tick = null
  state.left = Math.max(0, state.endsAt - Date.now())
  changed()
}
function skip() {
  pause()
  setPhase(state.phase === 'focus' ? 'break' : 'focus')
}
async function finish() {
  const was = state.phase
  pause()
  if (was === 'focus') {
    const data = await ctx.loadData()
    const focused = (data?.date === dayOf() ? Number(data.focused) || 0 : 0) + 1
    await ctx.saveData({ date: dayOf(), focused })
    state.focusedToday = focused
    ctx.activity?.log?.('focus-done', { minutes: String(FOCUS_MIN) })
    ctx.notify?.(zh() ? `专注结束,今天第 ${focused} 个番茄。休息 ${BREAK_MIN} 分钟吧。` : `Focus done: pomodoro ${focused} today. Take ${BREAK_MIN} minutes off.`)
    setPhase('break')
  } else {
    ctx.activity?.log?.('break-done')
    setPhase('focus')
  }
}

ctx.registerCommand({
  id: 'pomodoro-start',
  title: () => (zh() ? '番茄钟:开始专注' : 'Pomodoro: start focusing'),
  run() {
    if (state.phase !== 'focus') { pause(); setPhase('focus') }
    start()
  },
})
ctx.registerCommand({
  id: 'pomodoro-skip',
  title: () => (zh() ? '番茄钟:跳过这一段' : 'Pomodoro: skip this period'),
  run: skip,
})

ctx.registerView({
  id: 'timer',
  title: () => (zh() ? '番茄钟' : 'Pomodoro'),
  mount(el) {
    if (!ctx.ui?.setViewHead) { el.textContent = zh() ? '请先更新 Forsion。' : 'Update Forsion to use this view.'; return }
    const head = ctx.ui.setViewHead(el, { title: { zh: '番茄钟', en: 'Pomodoro' } })
    const body = el.appendChild(document.createElement('div'))
    body.className = 'pomo-body'
    body.style.cssText = 'padding:24px;display:flex;flex-direction:column;align-items:center;gap:12px;'
    const phase = body.appendChild(document.createElement('div'))
    phase.className = 'pomo-phase'
    phase.style.cssText = 'color:var(--text-muted);'
    const clock = body.appendChild(document.createElement('div'))
    clock.className = 'pomo-clock'
    clock.style.cssText = 'font:var(--ui-font-display) var(--font-ui);font-variant-numeric:tabular-nums;color:var(--text);'
    const actions = body.appendChild(document.createElement('div'))
    actions.className = 'pomo-actions'
    actions.style.cssText = 'display:flex;gap:8px;'
    const toggle = actions.appendChild(document.createElement('button'))
    toggle.className = 'btn primary sm'
    toggle.onclick = () => (state.running ? pause() : start())
    const next = actions.appendChild(document.createElement('button'))
    next.className = 'btn ghost sm'
    next.onclick = skip
    const done = body.appendChild(document.createElement('div'))
    done.className = 'pomo-today'
    done.style.cssText = 'color:var(--text-muted);'
    const draw = () => {
      const s = Math.ceil(state.left / 1000)
      clock.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
      phase.textContent = state.phase === 'focus' ? (zh() ? '专注' : 'Focus') : (zh() ? '休息' : 'Rest')
      toggle.textContent = state.running ? (zh() ? '暂停' : 'Pause') : (zh() ? '开始' : 'Start')
      next.textContent = zh() ? '跳过' : 'Skip'
      done.textContent = zh() ? `今天做完 ${state.focusedToday} 个番茄` : `${state.focusedToday} done today`
    }
    listeners.add(draw)
    draw()
    return () => { listeners.delete(draw); head.dispose(); body.remove() }
  },
})
