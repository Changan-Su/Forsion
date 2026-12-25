import { afterEach, expect, it, vi } from 'vitest'
import { marketPlatform } from './MarketRequirements'

afterEach(() => { vi.unstubAllGlobals() })
it.each([
  [{ mobile: true }, 'android'],
  [{ mobile: true, mobilePlatform: 'android' }, 'android'],
  [{ mobile: true, mobilePlatform: 'ios' }, 'ios'],
  [{ marketInstall: () => {}, platform: 'darwin' }, 'macos'],
  [undefined, 'web'],
])('the Store judges plugins for the system it runs on: %o → %s', (tangu, platform) => {
  vi.stubGlobal('window', { tangu })
  expect(marketPlatform()).toBe(platform)
})
