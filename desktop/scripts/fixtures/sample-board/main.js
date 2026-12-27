const formats = ctx.ext?.collection('export.formats')
const cards = [{ id: 1, title: 'Notes' }]
ctx.ext?.data('cards', () => cards)
const en = () => ctx.getLocale?.() === 'en'

ctx.registerView({
  id: 'board',
  title: { zh: '示例看板', en: 'Sample board' },
  singleton: false,
  mount(root) {
    const head = ctx.ui?.setViewHead?.(root, { title: { zh: '看板', en: 'Board' } })
    let unmount, menu
    let revision = 0
    function paint() {
      unmount?.()
      menu?.()
      root.innerHTML = '<header></header><button data-menu></button><button data-redraw></button><button data-formats></button><output></output>'
      const toolbar = root.querySelector('header')
      toolbar.className = revision++ % 2 ? 'sample-board-new' : 'sample-board-old'
      unmount = ctx.ext?.mount('toolbar', toolbar, { cardId: cards[0].id })
      const open = root.querySelector('[data-menu]')
      open.textContent = en() ? 'Card menu' : '卡片菜单'
      open.onclick = () => {
        menu = ctx.ui.contextMenu({ anchor: open }, [
          { label: { zh: '刷新', en: 'Refresh' }, run: paint },
        ], { point: 'card.menu', subject: { cardId: cards[0].id } })
      }
      const redraw = root.querySelector('[data-redraw]')
      redraw.textContent = en() ? 'Redraw' : '重画'
      redraw.onclick = paint
      const list = root.querySelector('[data-formats]')
      list.textContent = en() ? 'Show formats' : '查看格式'
      list.onclick = () => {
        const rows = formats?.items?.()
        root.querySelector('output').textContent = rows?.map(row => row.value.label).join(', ') || '—'
      }
    }
    paint()
    return () => { unmount?.(); menu?.(); head?.dispose() }
  },
})
