const en = () => ctx.getLocale?.() === 'en'
const cards = ctx.base.point('cards')
ctx.base.point('toolbar').add(({ cardId }) => {
  const button = document.createElement('button')
  button.dataset.sampleRead = ''
  button.textContent = en() ? 'Read card' : '读取卡片'
  button.onclick = async () => {
    try {
      const { version, data } = await cards.read()
      button.textContent = 'v' + version + ' · ' + data.find(card => card.id === cardId).title
    } catch {
      button.textContent = en() ? 'Cannot read card' : '无法读取卡片'
    }
  }
  return button
}, { id: 'read' })
ctx.base.point('card.menu').add({
  id: 'show-id',
  label: { zh: '显示卡片编号', en: 'Show card ID' },
  run: ({ cardId }) => ctx.notify?.((en() ? 'Card ' : '卡片 ') + cardId),
})
ctx.base.point('export.formats').add({ id: 'csv', value: { label: 'CSV' } })
