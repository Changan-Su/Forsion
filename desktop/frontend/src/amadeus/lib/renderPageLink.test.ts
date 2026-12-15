import { describe, expect, it } from 'vitest'
import { resolvePageName } from '@amadeus-shared/links'
import { resolveRenderPage } from './renderPageLink'

describe('page resolution while rendering', () => {
  it('matches the shared resolver for bare names, folder context, paths and collisions', () => {
    const pages = ['a/Index.md', 'Index.fd/nested/Note.md', 'Note.md', 'A/Note.md', 'a/Note.md', 'b\\Note.md', ' notes .md', 'a.md.md']
    for (const source of [undefined, 'Index.md', 'a/Index.md', 'A/Index.md', 'b\\Index.md']) {
      for (const name of ['Note', 'note.MD', 'notes', './Note', 'a/Note', 'b\\Note.md', '/Note', '/a/INDEX', 'a.md.md', '', '.md', 'absent']) {
        expect(resolveRenderPage(name, pages, source)).toBe(resolvePageName(name, pages, source))
      }
    }
  })
  it('picks up additions, removals and collection reordering on the new vault snapshot', () => {
    const before = ['a/Note.md', 'b/Note.md']
    expect(resolveRenderPage('/c/Note', before)).toBeNull()
    expect(resolveRenderPage('Note', before)).toBe(before[0])
    const after = ['c/Note.md', before[1]]
    expect(resolveRenderPage('a/Note', after)).toBeNull()
    expect(resolveRenderPage('/c/Note', after)).toBe(after[0])
    expect(resolveRenderPage('Note', after)).toBe(after[0])
  })
})
