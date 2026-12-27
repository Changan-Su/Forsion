function interval(days) { return Math.max(1, Math.round(days)) }

ctx.registerCommand({ id: 'export', title: { zh: '导出', en: 'Export' }, run: () => 'original' })
ctx.registerCommand({ id: 'interval', title: { zh: '计算间隔', en: 'Calculate interval' }, run: () => interval(14) })
ctx.registerCommand({ id: 'open-review', title: { zh: '打开复习台', en: 'Open review desk' }, run: () => ctx.openView('review') })
ctx.registerView({
  id: 'review',
  title: { zh: '复习台', en: 'Review desk' },
  mount(root) {
    const toolbar = document.createElement('header')
    const output = document.createElement('output')
    output.textContent = ctx.getLocale() === 'en' ? interval(14) + ' days' : interval(14) + ' 天'
    root.append(toolbar, output)
    return ctx.ext?.mount('toolbar', toolbar)
  },
})
