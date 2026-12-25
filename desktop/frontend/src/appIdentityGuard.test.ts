// Guard: the app identities never change.
//
// The app id is what the OS, the stores and the update chain know the app by: changing it turns the next release
// into a different app (no in-place upgrade on Windows, a separate app next to the old one on macOS, a new listing
// on Android). Display names can change; these ids cannot. Comments are stripped before matching, so a commented-out
// old value cannot stand in for the live one.
import { describe, expect, it } from 'vitest'
import { codeWithoutComments, read } from './repoScan.testutil'

const RULE = 'App identities never change (desktop appId, mobile appId / Android applicationId): changing one breaks upgrades '
  + 'and turns the next release into a different app. Change the display name instead.'
const DESKTOP_APP_ID = 'com.forsion.tangu-desktop2'
const MOBILE_APP_ID = 'com.forsion.tangu'

// Gradle / NSIS sources without comments: line and block comments; NSIS also drops lines starting with ; or #.
const gradle = (rel: string): string => read(rel).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1')
const nsis = (rel: string): string => read(rel).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*[;#].*$/gm, '')
/** The `{ ... }` block that follows the first match of `head` in `text`, or '' when absent. */
function block(text: string, head: RegExp): string {
  const m = head.exec(text)
  if (!m) return ''
  const open = text.indexOf('{', m.index + m[0].length - 1)
  let depth = 1, end = open + 1
  for (; end < text.length && depth; end++) { if (text[end] === '{') depth++; else if (text[end] === '}') depth-- }
  return text.slice(open + 1, end - 1)
}

describe('app identity', () => {
  it('desktop appId (products/forsion.json)', () => {
    expect(JSON.parse(read('desktop/products/forsion.json')).appId, RULE).toBe(DESKTOP_APP_ID)
  })

  it('the Windows payload-update check names the same appId', () => {
    const nsh = /!if\s+"\$\{APP_ID\}"\s*==\s*"([^"]+)"/.exec(nsis('desktop/build/windows-payload-update.nsh'))?.[1]
    expect(nsh, 'desktop/build/windows-payload-update.nsh should compare ${APP_ID} with the stock appId').toBeTruthy()
    expect(nsh, `${RULE} The NSIS check must name the appId in desktop/products/forsion.json.`).toBe(DESKTOP_APP_ID)
  })

  it('mobile appId (capacitor.config.ts)', () => {
    const cap = codeWithoutComments('mobile/capacitor.config.ts')
    expect(/\bappId\s*:\s*['"]([^'"]+)['"]/.exec(cap)?.[1], RULE).toBe(MOBILE_APP_ID)
  })

  it('Android applicationId, and no suffix outside the debug build type', () => {
    const g = gradle('mobile/android/app/build.gradle')
    expect([...g.matchAll(/\bapplicationId\s*=?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]), RULE).toEqual([MOBILE_APP_ID])
    const debug = block(block(g, /\bbuildTypes\s*\{/), /\bdebug\s*\{/)
    const suffixes = (g.match(/\bapplicationIdSuffix\b/g) ?? []).length
    const inDebug = (debug.match(/\bapplicationIdSuffix\b/g) ?? []).length
    expect(suffixes - inDebug, `${RULE} An applicationIdSuffix is only allowed in the debug build type (side-by-side preview installs).`).toBe(0)
  })
})
