ctx.base.commands.replace('export', () => 'sheet', { agent: true })
ctx.base.point('toolbar').add(() => {
  const label = document.createElement('span')
  label.textContent = ctx.getLocale() === 'en' ? 'Spreadsheet' : '表格'
  return label
}, { id: 'sheet' })
