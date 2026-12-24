ctx.addStyle(`
.pk-bar { height: 6px; border-radius: var(--radius-pill); background: var(--overlay-medium); overflow: hidden; }
.pk-bar i { display: block; height: 100%; background: var(--accent); transform-origin: 0 0; transition: scale var(--duration-slow) var(--ease-surface); }
@keyframes pk-in { from { opacity: 0; translate: 0 8px; } }
.pk-row[data-in] { animation: pk-in var(--duration-fast) var(--ease-surface) calc(var(--i) * 25ms) backwards; }
`)
ctx.registerView({ id: 'packing', title: { zh: '行李清单', en: 'Packing list' }, mount(el) {
  const items = Array.from({ length: 12 }, (_, i) => ({ name: `物品 ${i + 1}`, done: false }))
  const root = el.appendChild(document.createElement('div'))
  root.innerHTML = '<div class="pk-bar"><i></i></div><div class="pk-list"></div><button class="btn sm pk-next">下一页</button>'
  const bar = root.querySelector('i'), list = root.querySelector('.pk-list')
  let page = 0, just = null                       // just：刚刚发生了什么，下一次重画用掉
  const calm = () => ctx.app.motion?.().reduce ?? matchMedia('(prefers-reduced-motion: reduce)').matches

  function draw() {
    const now = calm() ? null : just; just = null // 用完就清：同一页再画一遍不会重放
    bar.style.scale = `${items.filter((x) => x.done).length / items.length} 1` // 进度条一直是同一个节点，transition 就够
    list.innerHTML = items.slice(page * 5, page * 5 + 5)
      .map((x) => `<div class="pk-row"><button class="btn ghost sm">${x.done ? '✓' : '○'}</button> ${x.name}</div>`).join('')
    list.querySelectorAll('.pk-row').forEach((row, i) => {
      if (now === 'page') { row.style.setProperty('--i', Math.min(i, 4)); row.dataset.in = '' } // 换页：一行接一行进来
      if (now === i) row.firstChild.dataset.motion = 'enter' // 打勾：只有这一格动，用宿主现成的
      row.onclick = () => { const x = items[page * 5 + i]; x.done = !x.done; just = i; draw() }
    })
  }
  root.querySelector('.pk-next').onclick = () => { page = (page + 1) % 3; just = 'page'; draw() }
  draw()
  return () => root.remove()
} })
