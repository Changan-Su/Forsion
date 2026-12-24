ctx.addStyle(`
.pk-bar { height: 6px; border-radius: var(--radius-pill); background: var(--overlay-medium); overflow: hidden; }
.pk-bar i { display: block; height: 100%; background: var(--accent); transform-origin: 0 0; transition: scale var(--duration-slow) var(--ease-surface); }
@keyframes pk-in { from { opacity: 0; translate: 0 8px; } }
.pk-row[data-in] { animation: pk-in var(--duration-fast) var(--ease-surface) calc(var(--i) * 25ms) backwards; }
`)
ctx.registerView({ id: 'packing', title: { zh: '行李清单', en: 'Packing list' }, mount(el) {
  const items = Array.from({ length: 12 }, (_, i) => ({ name: `Item ${i + 1}`, done: false }))
  const root = el.appendChild(document.createElement('div'))
  root.innerHTML = '<div class="pk-bar"><i></i></div><div class="pk-list"></div><button class="btn sm pk-next">Next page</button>'
  const bar = root.querySelector('i'), list = root.querySelector('.pk-list')
  let page = 0, just = null                       // just: what has just happened; the next redraw uses it up
  const calm = () => ctx.app.motion?.().reduce ?? matchMedia('(prefers-reduced-motion: reduce)').matches

  function draw() {
    const now = calm() ? null : just; just = null // cleared at once: drawing the same page again replays nothing
    bar.style.scale = `${items.filter((x) => x.done).length / items.length} 1` // the bar is always the same node, so a transition is enough
    list.innerHTML = items.slice(page * 5, page * 5 + 5)
      .map((x) => `<div class="pk-row"><button class="btn ghost sm">${x.done ? '✓' : '○'}</button> ${x.name}</div>`).join('')
    list.querySelectorAll('.pk-row').forEach((row, i) => {
      if (now === 'page') { row.style.setProperty('--i', Math.min(i, 4)); row.dataset.in = '' } // new page: one row after another
      if (now === i) row.firstChild.dataset.motion = 'enter' // ticked: only this mark moves, with the host's own motion
      row.onclick = () => { const x = items[page * 5 + i]; x.done = !x.done; just = i; draw() }
    })
  }
  root.querySelector('.pk-next').onclick = () => { page = (page + 1) % 3; just = 'page'; draw() }
  draw()
  return () => root.remove()
} })
