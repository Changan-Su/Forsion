const formatter = new Intl.DateTimeFormat(ctx.getLocale?.() === 'en' ? 'en' : 'zh', {
  hour: '2-digit', minute: '2-digit',
})

function clock(_target, signal) {
  const el = document.createElement('time')
  el.style.color = 'var(--text-muted)'
  el.style.whiteSpace = 'nowrap'
  const update = () => {
    const now = new Date()
    el.dateTime = now.toISOString()
    el.textContent = formatter.format(now)
  }
  update()
  const timer = setInterval(update, 10000)
  signal.addEventListener('abort', () => clearInterval(timer), { once: true })
  return el
}

ctx.base.ui.mount({
  id: 'chat-clock',
  selector: '[data-guide-anchor="chat-composer"]',
  guard: 'div[data-ui-component="chat-box"]',
  position: 'after',
  each: true,
  render: clock,
})

ctx.base.ui.mount({
  id: 'status-clock',
  selector: '[data-sb-id="core.space"]',
  guard: 'div.sb-item',
  position: 'after',
  render: clock,
})
