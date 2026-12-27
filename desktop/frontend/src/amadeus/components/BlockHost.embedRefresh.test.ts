import { describe, expect, it } from 'vitest'
import type { EmbedResolved } from '@amadeus-shared/ipc'
import { embedIdentityChanged, updateEmbedDisplayState, type EmbedDisplayState } from './BlockHost'

const resolved = (content: string): EmbedResolved => ({
  owner: 'Notes/Source.md',
  type: 'markdown',
  content,
})

describe('block embed refresh', () => {
  it('keeps three mounted editors across five unchanged link versions', () => {
    let states: EmbedDisplayState[] = ['loading', 'loading', 'loading']
    let editorMounts = 0
    let placeholderTransitions = 0

    states = states.map((state) => {
      const next = updateEmbedDisplayState(state, resolved('same'))
      if (state === 'loading' && next !== 'loading') editorMounts += 1
      return next
    })

    for (let version = 0; version < 5; version += 1) {
      states = states.map((state) => {
        const next = updateEmbedDisplayState(state, resolved('same'))
        if (state !== 'loading' && next === 'loading') placeholderTransitions += 1
        if (state === 'loading' && next !== 'loading') editorMounts += 1
        return next
      })
    }

    expect(editorMounts).toBe(3)
    expect(placeholderTransitions).toBe(0)
    const identity = { target: 'Embedded', pagePath: 'Notes/Host.md' }
    expect(embedIdentityChanged(identity, identity)).toBe(false)
    expect(embedIdentityChanged(identity, { target: 'Other', pagePath: identity.pagePath })).toBe(true)
    expect(embedIdentityChanged(identity, { target: identity.target, pagePath: 'Other/Host.md' })).toBe(true)
  })

  it('replaces changed content and clears missing embeds', () => {
    const current = resolved('old')
    expect(updateEmbedDisplayState(current, resolved('old'))).toBe(current)
    expect(updateEmbedDisplayState(current, resolved('new'))).toEqual(resolved('new'))
    expect(updateEmbedDisplayState(current, { ...current, owner: 'Notes/Other.md' })).not.toBe(current)
    expect(updateEmbedDisplayState(current, { ...current, type: 'code' })).not.toBe(current)
    expect(updateEmbedDisplayState(current, null)).toBeNull()
  })
})
