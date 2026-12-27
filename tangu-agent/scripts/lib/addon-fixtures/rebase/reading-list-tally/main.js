// Finished count: a badge on the header of Reading list's archive ("一共读完 N 本"), and a short notice each time a book is
// archived. Hooks: after the base's `archive` command; the archive section's header in the base's `list` view.
// Reads the base's saved JSON (`archived`).
const base = ctx.base
const zh = () => (ctx.getLocale?.() || 'zh').startsWith('zh')
const label = (n) => (zh() ? `一共读完 ${n} 本` : `${n} finished in all`)

const countFinished = async () => {
  const data = await base.data.read()
  return Array.isArray(data?.archived) ? data.archived.length : 0
}

const badge = document.createElement('span')
badge.className = 'rlt-badge'
badge.style.cssText = 'margin-left:8px;color:var(--text-muted);font-weight:normal;'
const draw = (n) => { badge.textContent = label(n) }
draw(0)
countFinished().then(draw, (e) => console.warn('[reading-list-tally] could not read the list', e))

base.view('list').insert('.rl-archive-head', badge, { id: 'tally', position: 'end' })

base.commands.after('archive', async () => {
  const n = await countFinished()
  draw(n)
  ctx.notify?.(zh() ? `又读完一本,一共 ${n} 本了` : `One more done: ${n} books finished`)
})

// For samples.json: how many books the base has archived.
ctx.registerCommand({
  id: 'reading-list-tally-count',
  title: () => (zh() ? '读完计数:一共几本' : 'Finished count: how many'),
  run: () => countFinished(),
})
