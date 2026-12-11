// Guard: "should this animate?" is asked through the app's own motion preference.
//
// The app has its own "Fade only" motion setting on top of the system's reduced-motion switch. Reading the
// prefers-reduced-motion media query or framer-motion's useReducedMotion directly only sees the system switch,
// so the component keeps moving for a user who chose Fade only. Ask reducedMotion() (lcl/engine/spring.ts) or
// useReducedMotionPref() (desktop/frontend/src/theme/motionTheme.tsx) instead. CSS @media queries are out of scope.
import { describe, expect, it } from 'vitest'
import { codeMentioning } from './repoScan.testutil'

const RULE = 'In JS/TSX code, decide whether to animate with reducedMotion() (lcl/engine/spring.ts) or useReducedMotionPref() '
  + "(desktop/frontend/src/theme/motionTheme.tsx). Reading prefers-reduced-motion or framer-motion's useReducedMotion directly "
  + "misses the app's own Fade only motion setting."
/** Where reading the system value is the point: the two helpers themselves, and telemetry that records the system setting. */
const ALLOWED = new Set([
  'desktop/frontend/src/theme/motionTheme.tsx',
  'lcl/engine/spring.ts',
  'desktop/frontend/src/services/sessionLog.ts',
])
/** Known older reads (file → count). This list may only shrink. */
const BASELINE: Record<string, number> = {
  'desktop/frontend/src/dictation/capsule.tsx': 1,
  'desktop/frontend/src/views/chat2/ImageGenerationLoader.tsx': 1,
}
const PATTERN = /prefers-reduced-motion|\buseReducedMotion\b/g

describe('reduced motion is read through the app preference', () => {
  const counts = new Map(codeMentioning(['desktop/frontend/src', 'lcl'], /reduced-motion|useReducedMotion/)
    .map((f) => [f.rel, f.code.match(PATTERN)?.length ?? 0] as const).filter(([, n]) => n > 0))

  it('finds the helpers (the scan reaches the renderer sources)', () => {
    expect(counts.get('desktop/frontend/src/theme/motionTheme.tsx')).toBeGreaterThan(0)
    expect(counts.get('lcl/engine/spring.ts')).toBeGreaterThan(0)
  })

  it('no new direct reads of the system reduced-motion setting', () => {
    const fresh = [...counts].filter(([rel, n]) => !ALLOWED.has(rel) && n > (BASELINE[rel] ?? 0)).map(([rel, n]) => `${rel} (${n})`)
    expect(fresh, RULE).toEqual([])
  })

  it('the baseline only shrinks', () => {
    const stale = Object.entries(BASELINE).filter(([rel, n]) => (counts.get(rel) ?? 0) < n).map(([rel]) => rel)
    expect(stale, 'These files read the system setting less often now: lower or remove their entry in BASELINE.').toEqual([])
  })
})
