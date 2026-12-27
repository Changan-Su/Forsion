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

describe('note switch timing', () => {
  it('records each phase once, in order, and reports segment milliseconds', () => {
    let now = 100
    const timing = createNoteSwitchTiming('Notes.md', () => now)
    now = 108; markNoteSwitchTiming(timing, 'routeRead')
    expect(getRecentNoteSwitchTimings()).toEqual([])
    timing.commit()
    timing.commit()
    expect(getRecentNoteSwitchTimings()).toHaveLength(1)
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

  it('keeps only the last eight committed samples', () => {
    for (let i = 0; i < 9; i++) createNoteSwitchTiming(`Notes-${i}.md`).commit()
    expect(getRecentNoteSwitchTimings()).toHaveLength(8)
    expect(getRecentNoteSwitchTimings()[0].path).toBe('Notes-1.md')
    expect(getRecentNoteSwitchTimings(1)[0].path).toBe('Notes-8.md')
  })

  it('swallows a timing failure without affecting the switch caller', () => {
    const broken = { mark: () => { throw new Error('timing failed') } }
    expect(() => markNoteSwitchTiming(broken, 'routeRead')).not.toThrow()
    expect(() => markNoteSwitchTiming(null, 'routeRead')).not.toThrow()
  })
})
