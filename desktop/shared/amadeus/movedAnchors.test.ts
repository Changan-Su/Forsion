import { describe, expect, it } from 'vitest'
import { restoreMovedAnchors, retargetMovedAnchors, type MovedAnchors } from './movedAnchors'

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

  it('leaves fenced code alone', () => {
    const src = '```\n[[Weekly#Research]]\n```\n[[Weekly#Research]]'
    expect(retargetMovedAnchors(src, 'Notes/Other.md', parent, child, pages, moved)).toBe('```\n[[Weekly#Research]]\n```\n[[Research]]')
  })

  it('uses a path when the bare name would resolve elsewhere', () => {
    const clash = [...pages, 'Notes/Research.md'].sort()
    expect(retargetMovedAnchors('[[Weekly#Competitors]]', 'Notes/Other.md', parent, child, clash, moved)).toBe('[[Work/Weekly.fd/Research#Competitors]]')
  })
})

describe('restoreMovedAnchors', () => {
  it('sends links to the new page back to the original anchors', () => {
    const src = 'See [[Research]] and [[Research#Competitors|rivals]] and ![[Research#^abc123]].'
    expect(restoreMovedAnchors(src, 'Notes/Other.md', parent, child, pages, 'Research')).toBe(
      'See [[Weekly#Research]] and [[Weekly#Competitors|rivals]] and ![[Weekly#^abc123]].',
    )
  })

  it('round-trips with an empty title anchor', () => {
    expect(restoreMovedAnchors('[[Research]]', 'Notes/Other.md', parent, child, pages, '')).toBe('[[Weekly]]')
  })
})
