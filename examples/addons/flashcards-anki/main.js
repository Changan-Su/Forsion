// The base exposes vault files, not parsed cards. Match the Flashcards 1.3.1
// deck grammar and reject incomplete cards instead of silently losing fields.
const t = (zh, en) => ctx.getLocale?.() === 'en' ? en : zh
const warn = (zh, en) => ctx.notify(t(zh, en), { level: 'warning' })
function field(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '<br>')
}
function convert(raw) {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
  let start = lines.findIndex(line => line.trim() !== '')
  if (start < 0) return null
  if (lines[start].trim() === '---') {
    const close = lines.findIndex((s, i) => i > start && ['---', '...'].includes(s.trim()))
    if (close < 0) return null
    start = close + 1
  }
  const blocks = []
  for (const line of lines.slice(start)) {
    if (/^<!--\s*card\s*:\s*[\w-]+\s*-->\s*$/i.test(line)) blocks.push([])
    else if (blocks.length) blocks.at(-1).push(line.replace(/^(<!--\s*card\s*\\*)\\(\s*:)/i, '$1$2'))
  }
  if (!blocks.length) return null
  const output = ['#separator:tab', '#html:true']
  for (const block of blocks) {
    const q = block.findIndex(s => s.startsWith('Q:'))
    const a = block.findIndex((s, i) => i > q && s.startsWith('A:'))
    if (q < 0 || a < 0) return null
    const front = block.slice(q, a).join('\n').slice(2).trim()
    const back = block.slice(a).join('\n').slice(2).trim()
    if (!front || !back) return null
    // A leading hash can be read as an Anki comment or file directive.
    output.push(field(front).replace(/^#/, '&#35;') + '\t' + field(back))
  }
  return output.join('\n') + '\n'
}

let busy = false
let disposed = false
async function run() {
  if (busy || disposed) return
  const app = ctx.app
  const root = app.vaultRoot()
  if (!root) return warn('请先打开智库。', 'Open a vault first.')
  if (!app.writeFileScoped) return warn('请更新桌面版后再导出。', 'Update Forsion Desktop before exporting.')
  busy = true
  let saved = 0
  let skipped = 0
  const current = () => !disposed && app.vaultRoot() === root
  try {
    const folder = app.workFolder()
    const paths = await ctx.base.files('**/*.deck.md')
    for (const path of new Set(paths)) {
      if (!current()) break
      try {
        const source = await app.readFile(path)
        if (!current()) break
        const output = typeof source === 'string' && convert(source)
        if (!output) { skipped++; continue }
        const stem = path.split('/').pop().replace(/\.deck\.md$/i, '') || 'Deck'
        let written = false
        for (let index = 1; index <= 100 && current(); index++) {
          const suffix = index === 1 ? '' : ' (' + index + ')'
          const file = folder + '/' + stem + suffix + '.anki.txt'
          if (await app.writeFileScoped(file, output, root, { create: true })) {
            written = true
            saved++
            break
          }
        }
        if (!written) skipped++
      } catch { skipped++ }
    }
    if (disposed) return
    if (!current()) return warn('智库已切换，导出已停止。', 'The vault changed. Export stopped.')
    if (!saved && !skipped) return warn('没有找到可读卡组。', 'No readable decks found.')
    ctx.notify(t('已导出 ' + saved + ' 个卡组至 ' + folder + '，跳过 ' + skipped + ' 个。',
      'Exported ' + saved + ' deck(s) to ' + folder + '. Skipped ' + skipped + '.'),
      { level: skipped ? 'warning' : 'info' })
  } catch {
    if (!disposed) warn('无法列出卡组，请检查智库。', 'Could not list decks. Check the vault.')
  } finally { busy = false }
}
ctx.registerCommand({ id: 'anki-export', title: () => t('导出卡组到 Anki', 'Export decks to Anki'), run })
return () => { disposed = true }
