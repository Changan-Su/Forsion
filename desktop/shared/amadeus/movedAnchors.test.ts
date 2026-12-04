import { describe, expect, it } from 'vitest'
import { restoreReplacedTokens, retargetMovedAnchors, type MovedAnchors } from './movedAnchors'

const parent = 'Work/Weekly.md'
const child = 'Work/Weekly.fd/Research.md'
const pages = ['Notes/Other.md', 'Work/Weekly.fd/Research.md', 'Work/Weekly.md'].sort()
const moved: MovedAnchors = {
  headings: new Map([['research', false], ['competitors', true]]),
  ids: new Map([['abc123', true], ['top', false]]),
}

describe('retargetMovedAnchors', () => {
  it('points the title heading at the new page and keeps the other anchors', () => {
    const src = [
      'See [[Weekly#Research]] and [[Weekly#Competitors|rivals]].',
      'Block ![[Weekly#^abc123]] and [[Weekly#^top]].',
      'Untouched: [[Weekly]] [[Weekly#Agenda]] [[#Research]] [[Other#Research]]',
    ].join('\n')
    expect(retargetMovedAnchors(src, 'Notes/Other.md', parent, child, pages, moved)).toBe([
      'See [[Research]] and [[Research#Competitors|rivals]].',
      'Block ![[Research#^abc123]] and [[Research]].',
      'Untouched: [[Weekly]] [[Weekly#Agenda]] [[#Research]] [[Other#Research]]',
    ].join('\n'))
  })

  it('matches heading anchors loosely (case, spacing, nested path) and keeps table pipes', () => {
    const src = '| a | [[Work/Weekly#Agenda#competitors\\|x]] |'
    expect(retargetMovedAnchors(src, 'Notes/Other.md', parent, child, pages, moved)).toBe('| a | [[Research#Agenda#competitors\\|x]] |')
  })

  it('leaves fenced and inline code alone', () => {
    const src = '```\n[[Weekly#Research]]\n```\n[[Weekly#Research]] `[[Weekly#Research]]` and ``x [[Weekly#Research]]``'
    expect(retargetMovedAnchors(src, 'Notes/Other.md', parent, child, pages, moved)).toBe('```\n[[Weekly#Research]]\n```\n[[Research]] `[[Weekly#Research]]` and ``x [[Weekly#Research]]``')
  })

  it('uses a path when the bare name would resolve elsewhere', () => {
    const clash = [...pages, 'Notes/Research.md'].sort()
    expect(retargetMovedAnchors('[[Weekly#Competitors]]', 'Notes/Other.md', parent, child, clash, moved)).toBe('[[Work/Weekly.fd/Research#Competitors]]')
  })
})

describe('restoreReplacedTokens', () => {
  const src = 'See [[Weekly#Research]] and [[Weekly#Competitors|rivals]] and [[Weekly#^top]].'
  const record = (): { text: string; pairs: Array<[string, string]> } => {
    const pairs: Array<[string, string]> = []
    const text = retargetMovedAnchors(src, 'Notes/Other.md', parent, child, pages, moved, (a, b) => pairs.push([a, b]))
    return { text, pairs }
  }

  it('puts back exactly what was replaced, even when two originals collapsed to the same link', () => {
    const { text, pairs } = record()
    expect(text).toBe('See [[Research]] and [[Research#Competitors|rivals]] and [[Research]].')
    expect(restoreReplacedTokens(text, pairs)).toEqual({ text: src, missed: 0 })
  })

  it('does not touch links to the new page that were written later', () => {
    const { text, pairs } = record()
    const later = `${text}\nNew: [[Research#Later]] [[Research]]`
    expect(restoreReplacedTokens(later, pairs)).toEqual({ text: `${src}\nNew: [[Research#Later]] [[Research]]`, missed: 0 })
  })

  it('reports replacements that are gone', () => {
    const { pairs } = record()
    expect(restoreReplacedTokens('See [[Research]] only.', pairs)).toEqual({ text: 'See [[Weekly#Research]] only.', missed: 2 })
  })
})
