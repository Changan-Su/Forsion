import { expect, it } from 'vitest'
import { parseDb, patchDbView, resolveViewSelector, selectorForView, type DbView } from './schema'
import { mapViewEmbeds } from './viewEmbeds'

it('round trips old view names and disambiguates re-used names and delimiters', () => {
  let views: DbView[] = [{ id: 'v1', name: 'First', type: 'table' }, { id: 'v2', name: 'Second', type: 'table' }]
  views = patchDbView(views, 'v2', { name: 'Review' })
  views = patchDbView(views, 'v2', { name: 'Review | urgent' })
  views = patchDbView(views, 'v1', { name: 'Second' })
  const db = parseDb(JSON.stringify({ version: 2, name: 'Test', columns: [], rows: [], views }))
  expect(db.ok && db.data.views).toEqual(views)
  expect(resolveViewSelector(views, 'Second')?.id).toBe('v2')
  for (const view of views) expect(resolveViewSelector(views, selectorForView(views, view))?.id).toBe(view.id)
})

it('preserves the old owner of a destination label, including a legacy ID-shaped label', () => {
  const before = [{ id: 'a', name: 'First', type: 'table' }, { id: 'b', name: 'Second', type: 'table' }, { id: 'c', name: '@view/a', type: 'table' }]
  const views = patchDbView(before, 'a', { name: 'Second' })
  expect(resolveViewSelector(views, 'Second')?.id).toBe('b')
  expect(resolveViewSelector(views, '@view/a')?.id).toBe('c')
  expect(resolveViewSelector(views, selectorForView(views, views[0]))?.id).toBe('a')
})

it('rewrites only live embeds of the selected table and view', () => {
  const src = '![[A.db|Old]]\n\n| ![[A.db\\|Old]] |\n\n[[A.db|Old]]\n\n`![[A.db|Old]]`\n\n![[B.db|Old]]\n\n~~~\n![[A.db|Old]]\n~~~'
  expect(mapViewEmbeds(src, 'Old', ref => ref === 'A.db' ? 'New' : undefined)).toBe(src.replace('db|Old', 'db|New').replace('db\\|Old', 'db\\|New'))
})
