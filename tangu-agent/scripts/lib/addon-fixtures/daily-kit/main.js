// Daily kit: daily / weekly counters (main view + compact view), a tip of the day, a reset in the ⋯ menu.
// "加一" sits in the view body under the number. Every click reads the stored counts, adds one and saves them at once,
// one change at a time.
const zh = () => (ctx.getLocale?.() || 'zh').startsWith('zh')
const TIPS = [
  { zh: '先做最小的那一步。', en: 'Start with the smallest step.' },
  { zh: '把明天要做的第一件事写下来。', en: 'Write down the first thing for tomorrow.' },
  { zh: '喝口水，站起来走两步。', en: 'Drink some water and stretch.' },
]

ctx.registerCommand({
  id: 'daily-kit-tip',
  title: () => (zh() ? '日常小工具:今日提示' : 'Daily kit: tip of the day'),
  run() {
    const tip = TIPS[new Date().getDate() % TIPS.length]
    ctx.notify?.(zh() ? tip.zh : tip.en, { title: zh() ? '今日提示' : 'Tip of the day' })
  },
})
ctx.registerCommand({
  id: 'daily-kit-open-counter',
  title: () => (zh() ? '日常小工具:打开计数器' : 'Daily kit: open the counter'),
  run: () => ctx.openView?.('counter'),
})

let pending = Promise.resolve()
const stored = (data) => ({ daily: 0, weekly: 0, ...(data?.counts || {}) })
const update = (fn) => (pending = pending.catch(() => {}).then(async () => {
  const counts = stored(await ctx.loadData())
  fn(counts)
  await ctx.saveData({ counts })
  return counts
}))
const KINDS = [{ value: 'daily', label: { zh: '每天', en: 'Daily' } }, { value: 'weekly', label: { zh: '每周', en: 'Weekly' } }]

for (const id of ['counter', 'mini-counter']) {
  ctx.registerView({
    id,
    title: () => (zh() ? '计数器' : 'Counter'),
    mount(el, view) {
      if (!ctx.ui?.setViewHead) { el.textContent = zh() ? '请先更新 Forsion。' : 'Update Forsion to use this view.'; return }
      let gone = false
      let counts = { daily: 0, weekly: 0 }
      let blank = null
      const kind = () => String(view?.getParams?.().kind || 'daily')
      const head = ctx.ui.setViewHead(el, { title: { zh: '计数器', en: 'Counter' } })
      const slot = document.createElement('span')
      const select = ctx.ui.mountControl(slot, {
        type: 'select', size: 'toolbar', value: kind(), label: { zh: '计数器', en: 'Counter' }, options: KINDS,
        onChange: (value) => { view?.setParams?.({ kind: value }); draw() },
      })
      const plus = document.createElement('button')
      plus.className = 'btn primary sm'
      plus.textContent = zh() ? '加一' : 'Add one'
      const menu = document.createElement('button')
      menu.className = 'btn ghost sm'
      menu.setAttribute('aria-label', zh() ? '更多' : 'More')
      menu.append(ctx.ui.icon('more', { size: 16 }))
      head.actions.append(slot, menu)
      const body = el.appendChild(document.createElement('div'))
      body.className = 'dk-body'
      body.style.cssText = 'padding:16px;display:flex;flex-direction:column;align-items:flex-start;gap:12px;'
      const box = body.appendChild(document.createElement('div'))
      box.className = 'dk-count'
      box.style.cssText = 'font:var(--ui-font-display) var(--font-ui);color:var(--text);'
      body.appendChild(plus)
      const apply = async (fn) => { const next = await update(fn); if (!gone) { counts = next; draw() } }
      const addOne = async () => {
        const k = kind()
        plus.disabled = true
        try { await apply((all) => { all[k] = (all[k] || 0) + 1 }) } finally { if (!gone) plus.disabled = false }
      }
      plus.onclick = addOne
      menu.onclick = () => ctx.ui.contextMenu({ anchor: menu, align: 'end' }, [
        {
          label: { zh: '清零', en: 'Reset' }, icon: 'trash-2', danger: true,
          run: async () => {
            const k = kind()
            if (await ctx.ui.confirm({ title: { zh: '把这个计数器清零?', en: 'Reset this counter?' }, ok: { zh: '清零', en: 'Reset' }, danger: true })) await apply((all) => { all[k] = 0 })
          },
        },
      ])
      function draw() {
        const n = counts[kind()] || 0
        blank?.dispose(); blank = null
        box.textContent = n ? String(n) : ''
        if (!n) blank = ctx.ui.mountEmptyState(box, { icon: 'plus', title: { zh: '还没开始计数', en: 'Nothing counted yet' }, action: { label: { zh: '加一', en: 'Add one' }, run: addOne } })
      }
      const off = view?.onParamsChanged?.((p) => { select.update({ value: String(p.kind || 'daily') }); draw() })
      Promise.resolve(ctx.loadData()).then((data) => { if (!gone) { counts = stored(data); draw() } }, (e) => console.warn('[daily-kit] counts could not be read', e))
      draw()
      return () => { gone = true; off?.(); blank?.dispose(); select.dispose(); head.dispose(); body.remove() }
    },
  })
}
