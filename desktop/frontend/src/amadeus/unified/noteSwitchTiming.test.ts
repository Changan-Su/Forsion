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
    now = 190; markNoteSwitchTiming(timing, 'secondRead')

    expect(getRecentNoteSwitchTimings()).toStrictEqual([{
      order: [...NOTE_SWITCH_STAGES],
      stages: { switchStart: 0, routeRead: 8, editorConstructed: 16, bodyParsed: 41, firstPaint: 58, secondRead: 71 },
      segments: { routeRead: 8, editorConstructed: 8, bodyParsed: 25, firstPaint: 17, secondRead: 13 },
    }])
  })

  it('keeps the last eight switches in commit order even for the same note', () => {
    for (let i = 1; i <= 9; i++) {
      const timing = createNoteSwitchTiming('Notes.md', () => 0)
      timing.mark('routeRead', i)
      timing.commit()
    }
    expect(getRecentNoteSwitchTimings().map(s => s.stages.routeRead)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
    expect(getRecentNoteSwitchTimings(1).map(s => s.stages.routeRead)).toEqual([9])
  })

  it('swallows a timing failure without affecting the switch caller', () => {
    const broken = { mark: () => { throw new Error('timing failed') } }
    expect(() => markNoteSwitchTiming(broken, 'routeRead')).not.toThrow()
    expect(() => markNoteSwitchTiming(null, 'routeRead')).not.toThrow()
  })
})
