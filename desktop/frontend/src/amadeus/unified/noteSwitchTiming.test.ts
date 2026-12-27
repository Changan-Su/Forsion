// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearRecentNoteSwitchTimings,
  createNoteSwitchTiming,
  getRecentNoteSwitchTimings,
  markNoteSwitchTiming,
  NOTE_SWITCH_STAGES,
} from './noteSwitchTiming'

afterEach(() => clearRecentNoteSwitchTimings())

function markAll(timing: ReturnType<typeof createNoteSwitchTiming>): void {
  for (const stage of NOTE_SWITCH_STAGES.slice(1)) markNoteSwitchTiming(timing, stage)
}

describe('note switch timing', () => {
  it('records each phase once, in order, and reports segment milliseconds', () => {
    let now = 100
    const timing = createNoteSwitchTiming('Notes.md', () => now)
    now = 108; markNoteSwitchTiming(timing, 'routeRead')
    now = 116; markNoteSwitchTiming(timing, 'editorConstructed')
    now = 141; markNoteSwitchTiming(timing, 'bodyParsed')
    now = 158; markNoteSwitchTiming(timing, 'firstPaint')
    now = 171; markNoteSwitchTiming(timing, 'secondRead')
    markNoteSwitchTiming(timing, 'secondRead')

    const [sample] = getRecentNoteSwitchTimings()
    expect(sample.order).toEqual([...NOTE_SWITCH_STAGES])
    expect(sample.stages).toEqual({ switchStart: 0, routeRead: 8, editorConstructed: 16, bodyParsed: 41, firstPaint: 58, secondRead: 71 })
    expect(sample.segments).toEqual({ routeRead: 8, editorConstructed: 8, bodyParsed: 25, firstPaint: 17, secondRead: 13 })
  })

  it('keeps one group for each of three switches and exposes it to developer tools', () => {
    for (const path of ['Notes.md', 'Work.md', 'Notes.md']) {
      const timing = createNoteSwitchTiming(path, (() => {
        let n = 0
        return () => ++n
      })())
      markAll(timing)
    }

    const samples = getRecentNoteSwitchTimings(3)
    expect(samples).toHaveLength(3)
    expect(samples.map((sample) => sample.path)).toEqual(['Notes.md', 'Work.md', 'Notes.md'])
    expect((window as unknown as { __amadeusNoteSwitchTimings: () => unknown }).__amadeusNoteSwitchTimings()).toEqual(samples)
  })

  it('swallows a timing failure without affecting the switch caller', () => {
    const broken = { mark: () => { throw new Error('timing failed') } }
    expect(() => markNoteSwitchTiming(broken, 'routeRead')).not.toThrow()
    expect(() => markNoteSwitchTiming(null, 'routeRead')).not.toThrow()
  })
})
