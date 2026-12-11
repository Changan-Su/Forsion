// Guard: the app identities never change.
//
// The app id is what the OS, the stores and the update chain know the app by: changing it turns the next release
// into a different app (no in-place upgrade on Windows, a separate app with a fresh data folder on macOS, a new
// listing on Android). Display names can change; these ids cannot.
import { describe, expect, it } from 'vitest'
import { read } from './repoScan.testutil'

const RULE = 'App identities never change (desktop appId, mobile appId / Android applicationId): changing one breaks upgrades '
  + 'and turns the next release into a different app. Change the display name instead.'
const DESKTOP_APP_ID = 'com.forsion.tangu-desktop2'
const MOBILE_APP_ID = 'com.forsion.tangu'

const capture = (rel: string, re: RegExp): string | undefined => re.exec(read(rel))?.[1]

describe('app identity', () => {
  it('desktop appId (products/forsion.json)', () => {
    expect(JSON.parse(read('desktop/products/forsion.json')).appId, RULE).toBe(DESKTOP_APP_ID)
  })

  it('the Windows payload-update check names the same appId', () => {
    const nsh = capture('desktop/build/windows-payload-update.nsh', /!if\s+"\$\{APP_ID\}"\s*==\s*"([^"]+)"/)
    expect(nsh, 'desktop/build/windows-payload-update.nsh should compare ${APP_ID} with the stock appId').toBeTruthy()
    expect(nsh, `${RULE} The NSIS check must name the appId in desktop/products/forsion.json.`).toBe(DESKTOP_APP_ID)
  })

  it('mobile appId (capacitor.config.ts) and Android applicationId (build.gradle)', () => {
    expect(capture('mobile/capacitor.config.ts', /\bappId\s*:\s*['"]([^'"]+)['"]/), RULE).toBe(MOBILE_APP_ID)
    expect(capture('mobile/android/app/build.gradle', /\bapplicationId\s+['"]([^'"]+)['"]/), RULE).toBe(MOBILE_APP_ID)
  })
})
