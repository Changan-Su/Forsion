// Guard: a full-window reload goes through reloadWindow().
//
// The packaged app loads its pages from file:, and the main process blocks every file: navigation a page starts
// itself, a reload included. So a renderer-side location.reload() works in dev (http://localhost) and silently
// does nothing in the installed app. reloadWindow() asks the main process to reload the window instead.
import { describe, expect, it } from 'vitest'
import { codeMentioning } from './repoScan.testutil'

const RULE = 'Direct location.reload() is blocked in packaged builds (the main process drops file: navigations started by the page); '
  + 'call reloadWindow() from desktop/frontend/src/reloadWindow.ts instead.'
const ALLOWED = new Set([
  'desktop/frontend/src/reloadWindow.ts', // the helper itself (fallback when there is no host bridge)
  'desktop/frontend/src/staleBuild.ts', // installed only by the web entry (web/src/main.tsx)
])
/** `location.reload`, `location?.reload`, `window['location'].reload`, `location['reload']` (code only: comments are stripped). */
const RELOAD = /\blocation\b['"`]?\s*\]?\s*(?:\?\.|\.)\s*reload\b|\blocation\b['"`]?\s*\]?\s*(?:\?\.)?\s*\[\s*['"`]reload['"`]\s*\]/

describe('full-window reload goes through reloadWindow()', () => {
  const hits = codeMentioning(['desktop/frontend/src', 'lcl'], 'reload').filter((f) => RELOAD.test(f.code)).map((f) => f.rel)

  it('finds the helper (the scan reaches the renderer sources)', () => {
    expect(hits).toContain('desktop/frontend/src/reloadWindow.ts')
  })

  it('no other renderer or LCL code calls location.reload()', () => {
    expect(hits.filter((rel) => !ALLOWED.has(rel)), RULE).toEqual([])
  })
})
