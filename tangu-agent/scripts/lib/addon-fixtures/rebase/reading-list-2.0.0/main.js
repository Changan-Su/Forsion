// Reading list: the books you want to read. One view, three commands.
// 2.0.0: only a to-read list now. Archiving and the archive section are gone; nothing records which books you finished.
// Saved data (ctx.saveData): { books: [{ id, title, addedAt }] }.
const zh = () => (ctx.getLocale?.() || 'zh').startsWith('zh')
const state = { books: [] }
const listeners = new Set()
const changed = () => { for (const fn of listeners) fn() }
const newId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

const ready = Promise.resolve(ctx.loadData()).then((data) => {
  state.books = Array.isArray(data?.books) ? data.books : []
  changed()
}, (e) => console.warn('[reading-list] could not read the list', e))
let pending = Promise.resolve()
const update = (fn) => (pending = pending.catch(() => {}).then(async () => {
  await ready
  const out = fn()
  await ctx.saveData({ books: state.books })
  changed()
  return out
}))

const addBook = (title) => update(() => {
  const t = String(title || '').trim()
  if (!t) return null
  const book = { id: newId(), title: t, addedAt: Date.now() }
  state.books.push(book)
  return { id: book.id, title: book.title }
})
// Remove ("不读了"): the book is deleted, nothing is kept.
const removeBook = (id) => update(() => {
  const i = id ? state.books.findIndex((b) => b.id === id) : -1
  if (i < 0) return null
  const [book] = state.books.splice(i, 1)
  return { id: book.id, title: book.title }
})

ctx.registerCommand({
  id: 'reading-list-open',
  title: () => (zh() ? '阅读清单:打开' : 'Reading list: open'),
  run: () => ctx.openView?.('list'),
})
ctx.registerCommand({
  id: 'add-book',
  title: () => (zh() ? '阅读清单:加一本书' : 'Reading list: add a book'),
  run: (args) => addBook(args?.title),
})
ctx.registerCommand({
  id: 'remove-book',
  title: () => (zh() ? '阅读清单:不读了' : 'Reading list: drop a book'),
  run: (args) => removeBook(args?.id),
})

ctx.registerView({
  id: 'list',
  title: () => (zh() ? '阅读清单' : 'Reading list'),
  mount(el) {
    if (!ctx.ui?.setViewHead) { el.textContent = zh() ? '请先更新 Forsion。' : 'Update Forsion to use this view.'; return }
    const head = ctx.ui.setViewHead(el, { title: { zh: '阅读清单', en: 'Reading list' } })
    const body = el.appendChild(document.createElement('div'))
    body.className = 'rl-body'
    body.style.cssText = 'padding:16px;display:flex;flex-direction:column;gap:16px;'

    const queue = body.appendChild(document.createElement('section'))
    queue.className = 'rl-queue'
    const queueHead = queue.appendChild(document.createElement('header'))
    queueHead.className = 'rl-queue-head'
    const books = queue.appendChild(document.createElement('ul'))
    books.className = 'rl-books'

    const form = body.appendChild(document.createElement('form'))
    form.className = 'rl-add'
    const input = form.appendChild(document.createElement('input'))
    input.className = 'rl-input'
    const add = form.appendChild(document.createElement('button'))
    add.className = 'btn primary sm'
    form.onsubmit = (e) => { e.preventDefault(); void addBook(input.value).then(() => { input.value = '' }) }
    input.onkeydown = (e) => { if (e.key === 'Enter') form.requestSubmit?.() }

    const draw = () => {
      queueHead.textContent = zh() ? '想读' : 'To read'
      input.placeholder = zh() ? '书名' : 'Title'
      add.textContent = zh() ? '加一本' : 'Add'
      books.replaceChildren(...state.books.map((b) => {
        const row = document.createElement('li')
        row.className = 'rl-book'
        const name = row.appendChild(document.createElement('span'))
        name.className = 'rl-title'
        name.textContent = b.title
        const drop = row.appendChild(document.createElement('button'))
        drop.className = 'btn ghost sm rl-remove-btn'
        drop.textContent = zh() ? '不读了' : 'Drop'
        drop.onclick = () => void removeBook(b.id)
        return row
      }))
    }
    listeners.add(draw)
    draw()
    return () => { listeners.delete(draw); head.dispose(); body.remove() }
  },
})
