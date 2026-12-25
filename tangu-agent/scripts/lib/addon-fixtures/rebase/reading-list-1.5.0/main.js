// Reading list: the books you want to read, and the ones you finished. One view, four commands.
// 1.5.0: "Archive" is now "Finished" everywhere (command, button, the section at the bottom); the saved data is unchanged.
// Saved data (ctx.saveData): { books: [{ id, title, addedAt }], archived: [{ id, title, addedAt, finishedAt }] }.
const zh = () => (ctx.getLocale?.() || 'zh').startsWith('zh')
const state = { books: [], archived: [] }
const listeners = new Set()
const changed = () => { for (const fn of listeners) fn() }
const newId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

const ready = Promise.resolve(ctx.loadData()).then((data) => {
  state.books = Array.isArray(data?.books) ? data.books : []
  state.archived = Array.isArray(data?.archived) ? data.archived : []
  changed()
}, (e) => console.warn('[reading-list] could not read the list', e))
let pending = Promise.resolve()
const update = (fn) => (pending = pending.catch(() => {}).then(async () => {
  await ready
  const out = fn()
  await ctx.saveData({ books: state.books, archived: state.archived })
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
// Mark as finished: the book moves from the list to "Finished" at the bottom of the view.
const finishBook = (id) => update(() => {
  const i = id ? state.books.findIndex((b) => b.id === id) : 0
  if (i < 0 || !state.books[i]) return null
  const [book] = state.books.splice(i, 1)
  state.archived.push({ ...book, finishedAt: Date.now() })
  return { id: book.id, title: book.title, archived: state.archived.length }
})
// Remove = "I gave up on it": the book is deleted, nothing is kept.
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
  id: 'mark-finished',
  title: () => (zh() ? '阅读清单:标为读完' : 'Reading list: mark as finished'),
  run: (args) => finishBook(args?.id),
})
ctx.registerCommand({
  id: 'remove-book',
  title: () => (zh() ? '阅读清单:删掉这本' : 'Reading list: remove a book'),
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

    const finished = body.appendChild(document.createElement('section'))
    finished.className = 'rl-finished'
    const finishedHead = finished.appendChild(document.createElement('header'))
    finishedHead.className = 'rl-finished-head'
    const done = finished.appendChild(document.createElement('ul'))
    done.className = 'rl-finished-list'

    const draw = () => {
      queueHead.textContent = zh() ? '想读' : 'To read'
      finishedHead.textContent = zh() ? '读完了' : 'Finished'
      input.placeholder = zh() ? '书名' : 'Title'
      add.textContent = zh() ? '加一本' : 'Add'
      books.replaceChildren(...state.books.map((b) => {
        const row = document.createElement('li')
        row.className = 'rl-book'
        const name = row.appendChild(document.createElement('span'))
        name.className = 'rl-title'
        name.textContent = b.title
        const mark = row.appendChild(document.createElement('button'))
        mark.className = 'btn ghost sm rl-finish-btn'
        mark.textContent = zh() ? '读完了' : 'Finished'
        mark.onclick = () => void finishBook(b.id)
        const drop = row.appendChild(document.createElement('button'))
        drop.className = 'btn ghost sm rl-remove-btn'
        drop.textContent = zh() ? '删掉' : 'Remove'
        drop.onclick = () => void removeBook(b.id)
        return row
      }))
      done.replaceChildren(...state.archived.map((b) => {
        const row = document.createElement('li')
        row.className = 'rl-done'
        const name = row.appendChild(document.createElement('span'))
        name.className = 'rl-title'
        name.textContent = b.title
        return row
      }))
    }
    listeners.add(draw)
    draw()
    return () => { listeners.delete(draw); head.dispose(); body.remove() }
  },
})
