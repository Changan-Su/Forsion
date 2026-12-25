// @vitest-environment happy-dom
import { adoptDraftHandoff, clearSavedProfileDraft, handoffInlineProfileDraft, inlineProfileDraftKey, DRAFT_HANDOFF_EVENT, profileDrafts, stashDraftHandoff } from './agentProfileNav'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalAgentDef } from '../../../../tangu-agent/src/contracts/clientTypes'

const def = (description: string) => ({ slug: 'writer', name: 'Writer', description } as unknown as NormalAgentDef)
const entry = (description: string) => ({ draft: def(description), base: def('old'), fields: ['description'] as Array<keyof NormalAgentDef> })

describe('agent profile draft handoff (floating panel → main window)', () => {
  beforeEach(() => { profileDrafts.clear(); localStorage.clear(); vi.useRealTimers() })

  it('carries the panel draft into an agent the main window has no draft for, once', () => {
    profileDrafts.set('space:writer', entry('panel edit'))
    stashDraftHandoff('writer')
    profileDrafts.clear() // main window = another renderer, empty map
    const fired = vi.fn(); window.addEventListener(DRAFT_HANDOFF_EVENT, fired)
    expect(adoptDraftHandoff('writer')).toBe(true)
    expect(profileDrafts.get('space:writer')?.draft.description).toBe('panel edit')
    expect(fired).toHaveBeenCalledTimes(1)
    expect(adoptDraftHandoff('writer')).toBe(false)
    window.removeEventListener(DRAFT_HANDOFF_EVENT, fired)
  })

  it('never overwrites a draft the main window already holds for that agent', () => {
    profileDrafts.set('space:writer', entry('panel edit'))
    stashDraftHandoff('writer')
    profileDrafts.set('space:writer', entry('main edit'))
    expect(adoptDraftHandoff('writer')).toBe(false)
    expect(profileDrafts.get('space:writer')?.draft.description).toBe('main edit')
  })

  it('moves an inline draft into the full page and notifies any mounted profile', () => {
    profileDrafts.set(inlineProfileDraftKey('account-a', 'writer'), entry('panel edit'))
    const fired = vi.fn(); window.addEventListener(DRAFT_HANDOFF_EVENT, fired)
    handoffInlineProfileDraft('account-a', 'writer')
    expect(profileDrafts.get('space:writer')?.draft.description).toBe('panel edit')
    expect(profileDrafts.has(inlineProfileDraftKey('account-a', 'writer'))).toBe(false)
    expect(fired).toHaveBeenCalledOnce()
    window.removeEventListener(DRAFT_HANDOFF_EVENT, fired)
  })

  it('preserves both inline and full-page drafts when they conflict', () => {
    profileDrafts.set(inlineProfileDraftKey('account-a', 'writer'), entry('panel edit'))
    profileDrafts.set('space:writer', entry('page edit'))
    handoffInlineProfileDraft('account-a', 'writer')
    expect(profileDrafts.get('space:writer')?.draft.description).toBe('page edit')
    expect(profileDrafts.get(inlineProfileDraftKey('account-a', 'writer'))?.draft.description).toBe('panel edit')
  })

  it('never clears a replacement inline draft when an earlier save completes', () => {
    const key = inlineProfileDraftKey('account-a', 'writer')
    const first = entry('saving')
    profileDrafts.set(key, first)
    profileDrafts.set(key, entry('new edit'))
    expect(clearSavedProfileDraft(key, first)).toBe(false)
    expect(profileDrafts.get(key)?.draft.description).toBe('new edit')
    expect(clearSavedProfileDraft(key, profileDrafts.get(key))).toBe(true)
    expect(profileDrafts.has(key)).toBe(false)
  })

  it('keeps a split tab save separate from subsequent edits in the preview', () => {
    const key = inlineProfileDraftKey('account-a', 'writer')
    const tab = 'tab:split:account-a:writer'
    const original = entry('first edit')
    profileDrafts.set(key, original)
    handoffInlineProfileDraft('account-a', 'writer', tab)
    profileDrafts.set(key, entry('later preview edit'))
    expect(clearSavedProfileDraft(tab, original)).toBe(true)
    expect(profileDrafts.get(key)?.draft.description).toBe('later preview edit')
  })

  it('isolates inline drafts by account and connection', () => {
    profileDrafts.set(inlineProfileDraftKey('account-a', 'writer'), entry('private edit'))
    handoffInlineProfileDraft('account-b', 'writer')
    expect(profileDrafts.has('space:writer')).toBe(false)
    expect(profileDrafts.has(inlineProfileDraftKey('account-b', 'writer'))).toBe(false)
  })

  it('ignores a handoff for another agent or a stale one, and clears it either way', () => {
    profileDrafts.set('space:writer', entry('panel edit'))
    stashDraftHandoff('writer')
    profileDrafts.clear()
    expect(adoptDraftHandoff('coder')).toBe(false)
    expect(adoptDraftHandoff('writer')).toBe(false) // consumed by the mismatched read
    profileDrafts.set('space:writer', entry('panel edit'))
    vi.useFakeTimers(); vi.setSystemTime(1_000_000)
    stashDraftHandoff('writer')
    profileDrafts.clear()
    vi.setSystemTime(1_000_000 + 31_000)
    expect(adoptDraftHandoff('writer')).toBe(false)
  })

  it('stashing with no draft clears any earlier handoff', () => {
    profileDrafts.set('space:writer', entry('panel edit'))
    stashDraftHandoff('writer')
    profileDrafts.clear()
    stashDraftHandoff('writer')
    expect(adoptDraftHandoff('writer')).toBe(false)
  })
})
